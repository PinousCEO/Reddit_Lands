import { serve } from '@hono/node-server';
import { context, createServer, getServerPort, payments, realtime, reddit, scheduler, settings, type PaymentHandlerResponse, type TaskRequest } from '@devvit/web/server';
import type { MenuItemRequest, OnAppInstallRequest, TriggerResponse, UiResponse } from '@devvit/web/shared';
import { Hono } from 'hono';
import devvitConfig from '../../devvit.json';
import { islandChannel, type IslandSignal } from '../shared/api/realtime';
import type { RequestContext } from './ports/kv';
import { GAME_CONFIG } from '../shared/config/gameConfig';
import { GOLD_PACKS, goldPack } from '../shared/economy/goldPacks';
import { mockInterpreter } from '../shared/validation/business';
import { createDevvitKv } from './adapters/devvitKv';
import { createOpenAiInterpreter, lazyGenerator, lazyInterpreter } from './adapters/openAiInterpreter';
import { createMockGenerator, createOpenAiGenerator, createStoredGold } from './adapters/providers';
import { createApi } from './app';
import { islandNameFor } from '../shared/world/islandNames';
import { cleanIslandName, islandKey, islandNameKey, loadIsland, renameIsland } from './services/islandService';
import { islandLock, withLock } from './services/lock';
import { bulletinText } from './services/bulletin';
import { islandDayOf, type DayCrier } from './services/dayNote';
import { noteGrowth } from './services/boardService';
import { levelFor } from '../shared/economy/progress';
import { settleIsland } from './services/ecoService';
import { hiddenAmong, maskEconomy } from './services/moderationService';
import { checkPlay } from './services/playCheck';
import { checkStorage } from './services/storageCheck';
import { createStudioJobs } from './services/studioJobs';
import { checkStudioReviewControl, inspectStudioDeliveries, reportStudioCheck, startStudioCheck, studioCheckKey } from './services/studioReleaseCheck';

declare const __LANDS_STUDIO_CHECK__: string;
declare const __LANDS_FRESH_ISLAND__: string;

/** Devvit entry point: wires the platform-independent API to Reddit. */

/** A post is an island, and the post's title is the island's name. The name is kept for when the island is first opened. */
const createPost = async (name: string) => {
  const post = await reddit.submitCustomPost({ title: name });
  await kv.set(islandNameKey(post.id), name);
  return post;
};

const nameForm = (title: string, acceptLabel: string): NonNullable<UiResponse['showForm']> => ({
  name: 'islandName',
  form: {
    title,
    description: 'The name is the title of the island\'s post and is shown to everyone who visits it.',
    acceptLabel,
    fields: [{ type: 'string', name: 'islandName', label: 'Island name', helpText: '2 to 32 characters', required: true }],
  },
});
/** Which island a moderator is naming, between pressing the menu item and sending the form. */
const namingKey = (userId: string): string => `island:naming:${userId}`;

/** Model used on Reddit; change with `npx devvit settings set openaiModel`. */
const DEFAULT_MODEL = 'gpt-6-luna';

/** Reads the OpenAI key from app secrets. Without one the mocks stay in place. */
const openAi = async (): Promise<{ key: string; model: string } | null> => {
  const key = await settings.get('openaiApiKey');
  if (typeof key !== 'string' || key.length < 10) return null;
  const model = await settings.get('openaiModel');
  return { key, model: typeof model === 'string' && model ? model : DEFAULT_MODEL };
};

const kv = createDevvitKv();
/** Free starting Gold plus whatever was bought with Reddit Gold (see the payment endpoints below). */
const gold = createStoredGold(kv, { name: 'reddit-gold', sandbox: false, packs: GOLD_PACKS });

const stipendCache = new Map<string, { at: number; eligible: boolean }>();
const eligibleForStipend = async (userId: string, username: string, subredditName: string): Promise<boolean> => {
  if (subredditName.toLowerCase() !== devvitConfig.dev.subreddit.toLowerCase()) return false;
  const known = stipendCache.get(userId);
  if (known && Date.now() - known.at < 60_000) return known.eligible;
  try {
    const [moderators, subreddit] = await Promise.all([reddit.getModerators({ subredditName, username }).all(), reddit.getCurrentSubreddit()]);
    const eligible = subreddit.type === 'private' && subreddit.numberOfSubscribers < 200 &&
      moderators.some(m => m.username.toLowerCase() === username.toLowerCase());
    stipendCache.set(userId, { at: Date.now(), eligible });
    return eligible;
  } catch (error) {
    console.error('Stipend eligibility check failed', error);
    return false;
  }
};

const whoIs = async (): Promise<RequestContext> => {
  const real: RequestContext = {
    postId: context.postId ?? null,
    userId: context.userId ?? null,
    username: (await reddit.getCurrentUsername()) ?? null,
    subredditName: context.subredditName ?? null,
  };
  if (!real.userId || !real.username || !real.subredditName) return real;
  return { ...real, playtestFunds: await eligibleForStipend(real.userId, real.username, real.subredditName) };
};

const studioGenerator = lazyGenerator(async () => {
  const c = await openAi();
  return c ? createOpenAiGenerator(c.key, c.model, fetch as never) : null;
}, createMockGenerator());

const studioJobs = createStudioJobs({
  kv, generator: studioGenerator, payment: gold, now: Date.now, requireVisualReview: true,
  schedule: async (key, delayMs = 0) => {
    await scheduler.runJob({ name: 'studio-design', data: { key }, runAt: new Date(Date.now() + Math.max(1000, delayMs)) });
  },
});
/**
 * A player's day goes under the island's bulletin, as a reply written by the app: the bulletin stays the one pinned
 * comment and the days gather beneath it. With no bulletin to reply to, the note is a comment on the post itself.
 */
const crier: DayCrier = {
  isMock: false,
  post: async (postId, text) => {
    let parent = await kv.get(bulletinKey(postId));
    if (!parent || !/^t1_/.test(parent)) {
      await postBulletin(postId).catch(error => console.error('bulletin for a day note failed', error));
      parent = await kv.get(bulletinKey(postId));
    }
    const under = async (id: string) => reddit.submitComment({ id: id as `t1_${string}` | `t3_${string}`, text });
    const comment = parent && /^t1_/.test(parent)
      ? await under(parent).catch(async error => { console.error('day note could not reply to the bulletin', error); return under(postId); })
      : await under(postId);
    return { id: comment.id, url: `https://www.reddit.com${comment.permalink}` };
  },
};

const api = createApi({
  crier,
  studioJobs,
  requireVisualReview: true,
  kv,
  payment: gold,
  generator: studioGenerator,
  interpreter: lazyInterpreter(async () => {
    const c = await openAi();
    return c ? createOpenAiInterpreter(c.key, c.model, fetch as never) : null;
  }, mockInterpreter),
  getContext: whoIs,
});

const internal = new Hono();

internal.post('/scheduler/studio-design', async c => {
  const task = await c.req.json<TaskRequest<{ key: string }>>();
  const key = task.data?.key;
  // A design job, or the waiting line handed to the server once the player's game has gone quiet.
  if (typeof key === 'string' && (key.startsWith('studio:job:') || key.startsWith('studio:next:'))) await studioJobs.run(key);
  if (__LANDS_STUDIO_CHECK__ && key === studioCheckKey(__LANDS_STUDIO_CHECK__)) {
    await reportStudioCheck(studioJobs, kv, __LANDS_STUDIO_CHECK__);
  }
  if (__LANDS_STUDIO_CHECK__.startsWith('qa_ornament_review_') && key === 'qa-review-control:' + __LANDS_STUDIO_CHECK__
    && context.subredditName?.toLowerCase() === devvitConfig.dev.subreddit.toLowerCase()) {
    await checkStudioReviewControl(kv, await studioGenerator.resolve(), __LANDS_STUDIO_CHECK__);
  }
  return c.json({});
});
internal.post('/scheduler/studio-recover', async c => {
  await studioJobs.recover();
  return c.json({});
});

internal.post('/menu/post-create', async (c) => {
  // The moderator names the island first: that name becomes the post.
  if (context.userId) await kv.set(namingKey(context.userId), 'new');
  return c.json<UiResponse>({ showForm: nameForm('Discover a new island', 'Create the island') }, 200);
});

/** Where an island's bulletin comment is, so the same comment is rewritten instead of a new one being posted every day. */
const bulletinKey = (postId: string): string => `island:${postId}:bulletin`;

/** Writes or rewrites the island's one bulletin comment from its settled books. Returns what was done. */
const postBulletin = async (postId: string): Promise<'posted' | 'updated' | 'no island'> => {
  const read = await withLock(kv, islandLock(postId), async () => {
    const current = await loadIsland(kv, postId);
    if (!current) return null;
    const settled = await settleIsland(kv, current, Date.now());
    return { island: current, economy: settled, level: levelFor((await noteGrowth(kv, postId, settled)).peak) };
  });
  if (!read) return 'no island';
  const { island, economy, level } = read;
  // Designs covered up by moderation are not named in public.
  const hidden = await hiddenAmong(kv, island.objects.map(o => o.assetId), null);
  const text = bulletinText(island.name, maskEconomy(economy, island, hidden), level, islandDayOf(economy.day, island.createdAt));
  const existing = await kv.get(bulletinKey(postId));
  if (existing && /^t1_/.test(existing)) {
    try {
      const comment = await reddit.getCommentById(existing as `t1_${string}`);
      await comment.edit({ text });
      return 'updated';
    } catch (error) {
      // The comment was removed: a new one takes its place.
      console.error('bulletin edit failed', error);
    }
  }
  const comment = await reddit.submitComment({ id: postId as `t3_${string}`, text });
  await kv.set(bulletinKey(postId), comment.id);
  await comment.distinguish(true).catch(error => console.error('bulletin could not be pinned', error));
  return 'posted';
};

/** Once an island day, just after the books close: every island post with a name on record gets its bulletin. */
internal.post('/scheduler/island-bulletin', async c => {
  try {
    const posts = await reddit.getNewPosts({ subredditName: context.subredditName, limit: 25 }).all();
    // A post is an island once somebody has opened it.
    const opened = await kv.getMany(posts.map(post => islandKey(post.id)));
    let done = 0;
    for (const [i, post] of posts.entries()) {
      if (!opened[i] || done >= 12) continue;
      await postBulletin(post.id).catch(error => console.error('bulletin failed', post.id, error));
      done++;
    }
    console.log(`island bulletins: ${done} of ${posts.length} posts`);
  } catch (error) {
    console.error('island bulletins failed', error);
  }
  return c.json({});
});

internal.post('/menu/island-bulletin', async (c) => {
  const { targetId } = await c.req.json<MenuItemRequest>();
  if (!/^t3_/.test(targetId)) return c.json<UiResponse>({ showToast: 'Open this from an island post' }, 200);
  try {
    const result = await postBulletin(targetId);
    return c.json<UiResponse>({ showToast: result === 'no island' ? 'This post has no island yet. Open it once first.' : { text: `Island bulletin ${result}`, appearance: 'success' } }, 200);
  } catch (error) {
    console.error('bulletin failed', error);
    return c.json<UiResponse>({ showToast: 'The bulletin could not be posted. See the app logs.' }, 200);
  }
});

internal.post('/menu/island-rename', async (c) => {
  const { targetId } = await c.req.json<MenuItemRequest>();
  if (!context.userId || !/^t3_/.test(targetId)) return c.json<UiResponse>({ showToast: 'Open this from an island post' }, 200);
  await kv.set(namingKey(context.userId), targetId);
  const island = await loadIsland(kv, targetId);
  return c.json<UiResponse>({ showForm: { ...nameForm('Rename this island', 'Rename'), data: { islandName: island?.name ?? '' } } }, 200);
});

internal.post('/form/island-name', async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>();
    const values = body.values && typeof body.values === 'object' ? body.values as Record<string, unknown> : body;
    const name = cleanIslandName(values.islandName);
    if (!name) return c.json<UiResponse>({ showToast: 'Use 2 to 32 characters for the island name' }, 200);
    const pending = context.userId ? await kv.get(namingKey(context.userId)) : undefined;
    if (context.userId) await kv.del(namingKey(context.userId));
    if (pending && pending !== 'new') {
      const renamed = await withLock(kv, islandLock(pending), () => renameIsland(kv, pending, name));
      await realtime.send<IslandSignal>(islandChannel(pending), { changed: true, by: null, at: Date.now() }).catch(() => undefined);
      return c.json<UiResponse>({ showToast: renamed ? { text: `This island is now ${name}`, appearance: 'success' } : `The island will be named ${name} when it is first opened` }, 200);
    }
    if (pending !== 'new') return c.json<UiResponse>({ showToast: 'Open the menu again to name an island' }, 200);
    const post = await createPost(name);
    return c.json<UiResponse>({ navigateTo: `https://reddit.com/r/${context.subredditName}/comments/${post.id}` }, 200);
  } catch (error) {
    console.error('island naming failed', error);
    return c.json<UiResponse>({ showToast: 'The island could not be named. Try again.' }, 200);
  }
});

internal.post('/triggers/on-app-install', async (c) => {
  try {
    // Nobody is there to ask at installation: the first island gets a storybook name, which a moderator can change.
    const post = await createPost(islandNameFor(Math.floor(Math.random() * 0x7fffffff)));
    const input = await c.req.json<OnAppInstallRequest>();
    return c.json<TriggerResponse>({ status: 'success', message: `Created ${post.id} (${input.type})` }, 200);
  } catch (error) {
    console.error('on-app-install failed', error);
    return c.json<TriggerResponse>({ status: 'error', message: 'Failed to create the first island post' }, 400);
  }
});

/** Delivers Gold for a paid order. Reddit may call this more than once for the same order. */
internal.post('/payments/fulfill', async (c) => {
  try {
    const order = await c.req.json<{ id?: unknown; products?: { sku?: unknown }[] }>();
    const userId = context.userId;
    if (typeof order.id !== 'string' || !order.id || !userId) return c.json<PaymentHandlerResponse>({ success: false, reason: 'Unknown buyer or order.' }, 200);
    let amount = 0;
    for (const product of order.products ?? []) {
      const pack = typeof product.sku === 'string' ? goldPack(product.sku) : undefined;
      if (!pack) return c.json<PaymentHandlerResponse>({ success: false, reason: 'Unknown product.' }, 200);
      amount += pack.gold;
    }
    const result = await gold.credit(userId, order.id, amount);
    if (!result.ok) return c.json<PaymentHandlerResponse>({ success: false, reason: result.reason }, 200);
    console.log(`gold order ${order.id}: +${amount} for ${userId}${result.already ? ' (already delivered)' : ''}`);
    return c.json<PaymentHandlerResponse>({ success: true }, 200);
  } catch (error) {
    console.error('payments/fulfill failed', error);
    return c.json<PaymentHandlerResponse>({ success: false, reason: 'Could not deliver the Gold.' }, 200);
  }
});

internal.post('/payments/refund', async (c) => {
  try {
    const order = await c.req.json<{ id?: unknown }>();
    if (typeof order.id === 'string') {
      const result = await gold.revoke(order.id);
      console.log(`gold order ${order.id} refunded:`, JSON.stringify(result));
    }
  } catch (error) {
    console.error('payments/refund failed', error);
  }
  return c.json({}, 200);
});

/** One probe of the platform around the game: it never throws, it reports. */
const probe = async (name: string, run: () => Promise<string>): Promise<string> => {
  try {
    return `${name}: ${await run()}`;
  } catch (error) {
    return `${name}: FAILED ${error instanceof Error ? error.message : String(error)}`;
  }
};

/**
 * Checks, on Reddit itself, what cannot be checked anywhere else: the real Devvit Redis (transactions and locks),
 * a short two-player session through the real API, and the platform services the game calls. Everything is logged,
 * so `devvit logs` shows the outcome after each upgrade.
 */
const runChecks = async (why: string): Promise<{ ok: boolean; summary: string }> => {
  const storage = await checkStorage(kv);
  const storageLine = `storage check (${why}): ${storage.ok ? 'PASS' : 'FAIL'} ${storage.checks.filter((x) => x.ok).length}/${storage.checks.length} in ${storage.ms}ms`;
  if (storage.ok) console.log(storageLine);
  else console.error(storageLine, JSON.stringify(storage.checks.filter((x) => !x.ok)));

  const play = await checkPlay(kv, { payment: gold });
  const playLine = `play check (${why}): ${play.ok ? 'PASS' : 'FAIL'} ${play.steps.filter((x) => x.ok).length}/${play.steps.length} in ${play.ms}ms`;
  if (play.ok) console.log(playLine);
  else console.error(playLine);
  for (const step of play.steps) console.log(`  ${step.ok ? 'ok ' : 'FAIL'} ${step.ms}ms ${step.name}${step.detail ? ` — ${step.detail}` : ''}`);

  const probes = await Promise.all([
    probe('subreddit', async () => {
      const sub = await reddit.getCurrentSubreddit();
      return `r/${sub.name} is ${sub.type} with ${sub.numberOfSubscribers} members`;
    }),
    probe('island posts', async () => {
      const posts = await reddit.getNewPosts({ subredditName: context.subredditName, limit: 25 }).all();
      // An island's post is titled with the island's name, so islands are told apart by having a name on record.
      const named = await kv.getMany(posts.map(post => islandNameKey(post.id)));
      const mine = posts.filter((post, i) => !!named[i] || post.title.includes(GAME_CONFIG.displayName) || post.title.includes('island'));
      if (why === 'upgrade' && mine[0] && context.subredditName?.toLowerCase() === devvitConfig.dev.subreddit.toLowerCase()
          && (await reddit.getCurrentSubreddit()).type === 'private') {
        await inspectStudioDeliveries(kv, mine[0].id);
        console.log('island bulletin (upgrade):', await postBulletin(mine[0].id).catch(error => 'FAILED ' + String(error)));
        // A day note is a reply under that bulletin. Post one and take it away again, so the thread stays clean.
        console.log('day note (upgrade):', await (async () => {
          const posted = await crier.post(mine[0].id, '*Checking that players can share their day here. This note removes itself.*');
          if (!posted.id) return 'FAILED no comment id';
          const comment = await reddit.getCommentById(posted.id as `t1_${string}`);
          const reply = comment.parentId.startsWith('t1_');
          await comment.delete();
          return `posted ${reply ? 'as a reply under the bulletin' : 'on the post'} and removed (${posted.url})`;
        })().catch(error => 'FAILED ' + String(error)));
      }
      return `${mine.length} of the ${posts.length} newest posts${mine.length ? `: ${mine.slice(0, 5).map((post) => post.id).join(', ')}` : ''}`;
    }),
    probe('realtime', async () => {
      await realtime.send<IslandSignal>(islandChannel('selftest_play'), { changed: true, by: null, at: Date.now() });
      return 'send accepted';
    }),
    probe('ai', async () => {
      const config = await openAi();
      if (!config) return 'no OpenAI key: the keyword mock answers';
      // Verify the outbound Reddit connection without creating a paid design.
      const response = await fetch(`https://api.openai.com/v1/models/${encodeURIComponent(config.model)}`, {
        headers: { Authorization: `Bearer ${config.key}` },
      });
      if (!response.ok) throw new Error(`OpenAI model lookup returned HTTP ${response.status}`);
      return `Studio configured for openai:${config.model}; model reachable from Reddit`;
    }),
    probe('payments', async () => {
      const { products } = await payments.getProducts();
      return `${products.length} products: ${products.map((product) => `${product.sku}=${product.price}`).join(', ')}`;
    }),
  ]);
  for (const line of probes) (line.includes('FAILED') ? console.error : console.log)(`platform (${why}) ${line}`);
  return { ok: storage.ok && play.ok && !probes.some((line) => line.includes('FAILED')), summary: `${storageLine}; ${playLine}` };
};

/**
 * Starts the private test community over, once per token: a new island post is discovered and the island posts
 * before it are taken down by a moderator removal (they can be approved back; nothing in storage is deleted).
 * Only a build made with LANDS_FRESH_ISLAND does this, and only in the designated private test community.
 */
const freshIsland = async (): Promise<string> => {
  const [token, rawName] = __LANDS_FRESH_ISLAND__.split('|');
  const name = cleanIslandName(rawName);
  if (!token || !name) return 'skipped: no token or name';
  const subreddit = await reddit.getCurrentSubreddit();
  if (subreddit.name.toLowerCase() !== devvitConfig.dev.subreddit.toLowerCase() || subreddit.type !== 'private') return 'skipped: not the private test community';
  const key = 'ops:fresh-island';
  if (await kv.get(key) === token) return 'already done for ' + token;
  await kv.set(key, token);
  const before = await reddit.getNewPosts({ subredditName: subreddit.name, limit: 25 }).all();
  const named = await kv.getMany(before.map(post => islandNameKey(post.id)));
  const old = before.filter((post, i) => !!named[i] || post.title.includes(GAME_CONFIG.displayName) || post.title.includes('island'));
  const post = await createPost(name);
  const removed: string[] = [];
  for (const island of old) await reddit.remove(island.id, false).then(() => removed.push(island.id)).catch(error => console.error('could not take down', island.id, error));
  return `new island "${name}" at https://www.reddit.com/r/${subreddit.name}/comments/${post.id.replace(/^t3_/, '')}/ ; taken down: ${removed.join(', ') || 'none'}`;
};

internal.post('/triggers/on-app-upgrade', async (c) => {
  try {
    if (__LANDS_FRESH_ISLAND__) console.log('fresh island (upgrade):', await freshIsland().catch(error => 'FAILED ' + String(error)));
    const { summary } = await runChecks('upgrade');
    if (__LANDS_STUDIO_CHECK__) {
      const subreddit = await reddit.getCurrentSubreddit();
      if (subreddit.name.toLowerCase() === devvitConfig.dev.subreddit.toLowerCase() && subreddit.type === 'private' && !(await studioGenerator.resolve!()).isMock) {
        await startStudioCheck(studioJobs, __LANDS_STUDIO_CHECK__);
        if (__LANDS_STUDIO_CHECK__.startsWith('qa_ornament_review_')) {
          await scheduler.runJob({ name: 'studio-design', data: { key: 'qa-review-control:' + __LANDS_STUDIO_CHECK__ }, runAt: new Date(Date.now() + 3000) });
        }
      }
    }
    return c.json<TriggerResponse>({ status: 'success', message: summary }, 200);
  } catch (error) {
    console.error('on-app-upgrade failed', error);
    return c.json<TriggerResponse>({ status: 'error', message: 'Checks could not run' }, 400);
  }
});

internal.post('/menu/storage-check', async (c) => {
  try {
    const { ok } = await runChecks('menu');
    return c.json<UiResponse>({ showToast: ok ? 'All checks passed. Details are in the app logs.' : 'A check FAILED. See the app logs.' }, 200);
  } catch (error) {
    console.error('checks failed', error);
    return c.json<UiResponse>({ showToast: 'Checks could not run' }, 200);
  }
});

const app = new Hono();
/**
 * Everyone looking at an island hears when it changes, so they see what a neighbour built or bought
 * within a moment instead of at the next poll. The message carries no state: clients re-read the server.
 */
app.use('/api/*', async (c, next) => {
  await next();
  const postId = context.postId;
  if (c.req.method !== 'POST' || !c.res.ok || !postId) return;
  try {
    await realtime.send<IslandSignal>(islandChannel(postId), { changed: true, by: context.userId ?? null, at: Date.now() });
  } catch (error) {
    console.error('realtime send failed', error);
  }
});
app.route('/api', api);
app.route('/internal', internal);

serve({ fetch: app.fetch, createServer, port: getServerPort() });
