import type { ApiError, StudioBacklogDTO, StudioJobDTO, StudioQueuedOrderDTO, StudioSite } from '../../shared/api/contracts';
import { cleanLot, fitDesignToLot } from '../../shared/assets/custom';
import { pricedDesignFootprint } from '../../shared/economy/benchmarks';
import { EDIT_MARGIN } from '../../shared/world/editor';
import type { AssetDef } from '../../shared/assets/catalog';
import type { Purpose } from '../../shared/assets/purpose';
import { ornamentRemakeId } from '../../shared/assets/ornamentCorrection';
import type { KeyValueStore } from '../ports/kv';
import { DesignProviderError, type AssetGenerator, type DesignReview, type PaymentProvider } from '../ports/providers';
import { canReview, checkDesignFunds, designCharge, designPurpose, freeDesignAt, generateDesign, issueDesign, loadAssets, quoteDesign, quoteOrnamentCorrection, recoverFittedDesign, reviewDesign, reviewMismatch, reviewUnavailable, revisedPurpose, type Designer, type DesignOrder } from './marketService';
import { hiddenAmong, maskAssets } from './moderationService';
import { getOrCreateIsland } from './islandService';

type Job = {
  id: string; user: Designer; order: DesignOrder; createdAt: number; status: StudioJobDTO['status'];
  purpose?: Purpose; attempt: number; leaseUntil: number; assetId?: string; error?: ApiError;
  requiresReview?: boolean; candidate?: AssetDef; correction?: string;
  /** Only the last visually rejected candidate, available to the next revision of this private order. */
  revisionBase?: AssetDef;
  /** Geometry guidance carried across a player-initiated retry. */
  lastFeedback?: string;
  site?: StudioSite;
  /** When the design was issued: the waiting line is handed to the server only after the bench has been idle a while. */
  readyAt?: number;
};
type Options = {
  kv: KeyValueStore; generator: AssetGenerator; payment: PaymentProvider; now: () => number;
  schedule?: (key: string, delayMs?: number) => Promise<void>;
  /** A check with its own dispatcher must not be picked up by the live scheduler. */
  pendingIndex?: string;
  requireVisualReview?: boolean;
};
const latestKey = (userId: string) => 'studio:latest:' + userId;
const jobKey = (userId: string, id: string) => 'studio:job:' + encodeURIComponent(userId) + ':' + id;
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(id);
const readJob = (raw?: string): Job | undefined => {
  if (!raw) return undefined;
  const job = JSON.parse(raw) as Job;
  // Older receipts may have used the provider's default size. Recover the order
  // from its own description and marker; retry input cannot change it or its price.
  job.order.lot = pricedDesignFootprint(job.order.prompt, cleanLot(job.order.lot), job.site && cleanLot([job.site.w, job.site.d]));
  return job;
};
const readPending = (raw?: string): string[] => raw ? JSON.parse(raw) as string[] : [];

/**
 * Orders waiting behind the one on the bench. They live on the server, so the line keeps moving with the
 * game closed and shows up on any device: when a design is issued, the next waiting order starts by itself.
 * Each one keeps the request ID the player's browser chose, so a browser that sends it too gets the same job.
 */
export const STUDIO_BACKLOG_MAX = 5;
type BacklogOrder = StudioQueuedOrderDTO & { user: Designer; postId: string | null };
const backlogKey = (userId: string) => 'studio:backlog:' + userId;
/**
 * While the player's game is open it sends the next order itself within a couple of seconds of a design being
 * issued, and a cancelled order never leaves it. The server steps in only when nothing came for this long:
 * the game is closed. So a cancel made in the game always holds.
 */
export const STUDIO_HANDOVER_MS = 20_000;
const nextPrefix = 'studio:next:';
export const studioNextKey = (userId: string) => nextPrefix + encodeURIComponent(userId);
/** Orders the server started on its own, until the player's game has heard about them. */
const startedKey = (userId: string) => 'studio:autostarted:' + userId;
const readList = <T>(raw?: string): T[] => {
  try { const value = raw ? JSON.parse(raw) as unknown : []; return Array.isArray(value) ? value as T[] : []; } catch { return []; }
};
const queuedOrder = (o: BacklogOrder): StudioQueuedOrderDTO => ({
  id: o.id, prompt: o.prompt, createdAt: o.createdAt, body: o.body,
  ...(o.daily !== undefined && { daily: o.daily }), ...(o.price !== undefined && { price: o.price }), ...(o.site && { site: o.site }),
});
const active = (job: Job) => job.status === 'queued' || job.status === 'generating';
const retryable = (job: Job) => job.status === 'failed' && job.error?.code === 'generation_failed';
const orderInput = (order: DesignOrder) => JSON.stringify([order.prompt, order.category, order.name, order.lot, order.daily, order.correctedFrom]);
const problem = (code: ApiError['code'], message: string): ApiError => ({ status: 'error', code, message });

/** Each job belongs to one player. The durable receipt is also the worker's fencing token. */
export const createStudioJobs = ({ kv, generator, payment, now, schedule, pendingIndex = 'studio:jobs:pending', requireVisualReview = false }: Options) => {
  const present = async (job: Job): Promise<StudioJobDTO> => {
    const visible: StudioJobDTO = { id: job.id, createdAt: job.createdAt, status: job.status, prompt: job.order.prompt, error: job.error, site: job.site };
    if (retryable(job) && await kv.get(latestKey(job.user.id)) === jobKey(job.user.id, job.id)) visible.canRetry = true;
    if (job.status === 'generating') visible.phase = job.candidate ? 'reviewing' : job.correction ? 'revising' : undefined;
    if (job.status === 'ready' && job.assetId) {
      const [designs, hidden, balance, freeAt] = await Promise.all([
        loadAssets(kv, [job.assetId]), hiddenAmong(kv, [job.assetId], job.user.id),
        payment.balance(job.user.id), freeDesignAt(kv, job.user.id, now()),
      ]);
      const [original] = designs;
      if (!original) throw new Error('Stored Studio design missing');
      const edition = await recoverFittedDesign(kv, job.user.id, original, job.order.lot);
      if (edition.id !== original.id) {
        const key = jobKey(job.user.id, job.id);
        const raw = await kv.get(key);
        const current = readJob(raw);
        if (current?.status === 'ready' && current.assetId === original.id) {
          await kv.compareAndSet({ [key]: raw }, { [key]: JSON.stringify({ ...current, assetId: edition.id }) });
        }
        if (hidden.has(original.id)) hidden.add(edition.id);
      }
      const [asset] = maskAssets([edition], hidden, job.user.id);
      visible.result = { asset, charged: job.order.price, gold: { balance, sandbox: payment.sandbox, freeDesignAt: freeAt, ...(payment.packs && { packs: payment.packs }) } };
    }
    return visible;
  };

  const dispatch = async (key: string, delayMs = 0): Promise<void> => {
    if (schedule) {
      try {
        await schedule(key, delayMs);
      } catch (error) {
        // The pending index was already committed. The timer on Reddit redelivers it.
        console.error('Could not schedule Studio job', error);
      }
    } else {
      // Standalone runs in a long-lived Node process, independently of the initiating browser.
      setTimeout(() => { void run(key).catch(error => console.error('Local Studio worker failed', error)); }, delayMs);
    }
  };

  const forget = async (key: string): Promise<void> => {
    for (let attempt = 0; attempt < 12; attempt++) {
      const [pending, receipt] = await kv.getMany([pendingIndex, key]);
      const keys = readPending(pending);
      const job = readJob(receipt);
      if (!keys.includes(key) || (job && active(job))) return;
      // A player may requeue this same receipt while the previous worker is cleaning up.
      if (await kv.compareAndSet({ [pendingIndex]: pending, [key]: receipt }, { [pendingIndex]: JSON.stringify(keys.filter(k => k !== key)) })) return;
    }
    // A later sweep removes a terminal job whose index entry was busy.
  };

  const get = async (userId: string, id?: string): Promise<StudioJobDTO | null> => {
    const key = id === undefined ? await kv.get(latestKey(userId)) : validId(id) ? jobKey(userId, id) : undefined;
    const job = key && readJob(await kv.get(key));
    return job && job.user.id === userId ? present(job) : null;
  };

  const enqueue = async (user: Designer, input: Record<string, unknown>, postId?: string | null): Promise<StudioJobDTO | ApiError> => {
    const id = input.requestId;
    if (!validId(id)) return problem('bad_request', 'Supply a unique design request ID.');
    const key = jobKey(user.id, id), latest = latestKey(user.id);
    let retry: Job | undefined;
    if (input.retryOf !== undefined) {
      const token = input.retryFailedAt;
      if (input.retryOf !== id || typeof token !== 'number' || !Number.isSafeInteger(token) || token < 0) {
        return problem('bad_request', 'Use the receipt for the failed design.');
      }
      retry = readJob(await kv.get(key));
      if (!retry || retry.user.id !== user.id) return problem('not_found', 'Design receipt not found.');
      if (retry.site && retry.site.islandId !== postId) return problem('conflict', 'Open the island where you started this design.');
      if (retry.createdAt > token) return present(retry);
      if (retry.createdAt !== token || !retryable(retry)) return problem('conflict', 'Only a failed design can be retried.');
    }
    // On retry all creation and billing fields come from the private receipt, including an old quoted price.
    const source = retry ? retry.order.correctedFrom : input.remakeOrnament;
    if (source !== undefined && (typeof source !== 'string' || !/^gen:[a-z0-9]{1,22}$/.test(source) || id !== ornamentRemakeId(source))) {
      return problem('bad_request', 'Invalid design correction.');
    }
    if (source === undefined && id.startsWith('ornament_')) return problem('bad_request', 'Reserved design correction ID.');
    let site: StudioSite | undefined = retry?.site;
    if (!retry && input.site !== undefined) {
      const mark = input.site as Partial<StudioSite> | null;
      const size = mark?.w === undefined && mark?.d === undefined ? cleanLot(input.footprint) : cleanLot([mark?.w, mark?.d]);
      if (!postId || !mark || mark.islandId !== postId || !size || source !== undefined ||
          typeof mark.x0 !== 'number' || typeof mark.y0 !== 'number' || !Number.isSafeInteger(mark.x0) || !Number.isSafeInteger(mark.y0)) {
        return problem('bad_request', 'Choose a lot on this island.');
      }
      const [w, d] = size;
      const { grid } = await getOrCreateIsland(kv, postId, now());
      if (mark.x0 < EDIT_MARGIN || mark.y0 < EDIT_MARGIN || mark.x0 + w > grid.w - EDIT_MARGIN || mark.y0 + d > grid.h - EDIT_MARGIN) {
        return problem('bad_request', 'Choose a lot inside this island.');
      }
      // A private construction marker grants no land rights. Placement is checked against the current island on save.
      site = { islandId: postId, x0: mark.x0, y0: mark.y0, w, d };
    }
    const order = typeof source === 'string' ? await quoteOrnamentCorrection(kv, user.id, source) :
      retry?.order ?? await quoteDesign(kv, input, site && [site.w, site.d]);
    if ('ok' in order) return problem(order.code, order.message);
    for (let attempt = 0; attempt < 12; attempt++) {
      const [raw, previousKey, pending] = await kv.getMany([key, latest, pendingIndex]);
      const existing = readJob(raw);
      if (retry) {
        if (!existing || previousKey !== key) return problem('conflict', 'Open your latest design to continue.');
        if (!retryable(existing) || existing.createdAt !== retry.createdAt) return present(existing);
      } else if (existing) {
        if (orderInput(existing.order) !== orderInput(order) || JSON.stringify(existing.site) !== JSON.stringify(site)) return problem('conflict', 'This request ID was used for a different design.');
        if (!order.correctedFrom || existing.status !== 'failed') return present(existing);
      }
      const previous = previousKey && readJob(await kv.get(previousKey));
      if (previous && active(previous)) return problem('conflict', 'A design is already in progress.');
      const createdAt = existing ? Math.max(now(), existing.createdAt + 1) : now();
      const unavailable = await checkDesignFunds(kv, payment, user.id, order, createdAt);
      if (unavailable) return problem(unavailable.code, unavailable.message);
      if (requireVisualReview) {
        const configured = generator.resolve ? await generator.resolve().catch(() => null) : generator;
        if (!configured || !canReview(configured)) return problem('generation_failed', reviewUnavailable);
      }
      const job: Job = {
        id, user, order, site, status: 'queued', createdAt, attempt: 0, leaseUntil: 0,
        requiresReview: existing?.requiresReview, lastFeedback: existing?.lastFeedback,
        ...(existing?.revisionBase && { purpose: existing.purpose, revisionBase: existing.revisionBase }),
      };
      if (!await kv.compareAndSet({ [key]: raw, [latest]: previousKey, [pendingIndex]: pending },
        { [key]: JSON.stringify(job), [latest]: key, [pendingIndex]: JSON.stringify([...new Set([...readPending(pending), key])]) })) continue;
      await dispatch(key);
      return present(job);
    }
    return problem('conflict', 'The Studio is busy. Try submitting again.');
  };

  const run = async (key: string): Promise<void> => {
    if (key.startsWith(nextPrefix)) { await startNext(decodeURIComponent(key.slice(nextPrefix.length))); return; }
    const raw = await kv.get(key);
    const job = readJob(raw);
    if (!job || !active(job)) { await forget(key); return; }
    const started = now();
    if (job.leaseUntil > started) return;
    if (job.candidate) job.candidate = fitDesignToLot(job.candidate, job.order.lot);
    if (job.revisionBase) job.revisionBase = fitDesignToLot(job.revisionBase, job.order.lot);
    const fail = async (expected: string, code: ApiError['code'], message: string, rejection?: Extract<DesignReview, { matches: false }>) => {
      const failed: Job = {
        ...job, candidate: undefined, correction: undefined, revisionBase: rejection ? job.candidate : undefined,
        lastFeedback: rejection?.correction ?? job.correction ?? job.lastFeedback,
        purpose: rejection && job.purpose ? revisedPurpose(job.order, job.purpose, rejection.category) : job.purpose,
        status: 'failed', leaseUntil: 0, error: problem(code, message),
      };
      if (await kv.compareAndSet({ [key]: expected }, { [key]: JSON.stringify(failed) })) await forget(key);
    };
    if (job.attempt >= 2) {
      await fail(raw!, 'generation_failed', 'The design service timed out. Your Gold and daily design are still available.');
      return;
    }
    const leased = { ...job, status: 'generating' as const, leaseUntil: started + 90_000, attempt: job.attempt + 1 };
    const running = JSON.stringify(leased);
    if (!await kv.compareAndSet({ [key]: raw }, { [key]: running })) return;
    const advance = async (fields: Partial<Job>) => {
      const next: Job = { ...leased, ...fields, leaseUntil: 0, attempt: 0 };
      if (await kv.compareAndSet({ [key]: running }, { [key]: JSON.stringify(next) })) await dispatch(key);
    };
    if (!schedule) {
      // Local Node workers have no Devvit cron. Recover a stalled invocation even with the tab closed.
      const watchdog = setTimeout(() => { void run(key).catch(error => console.error('Local Studio recovery failed', error)); }, 90_100);
      watchdog.unref();
    }
    try {
      const model = generator.resolve ? await generator.resolve() : generator;
      const needsReview = requireVisualReview || job.requiresReview || !!job.candidate || !model.isMock;
      if (needsReview && !canReview(model)) throw new DesignProviderError(503, false, reviewUnavailable);
      if (!job.purpose) {
        const purpose = await designPurpose(model, job.order);
        await advance({ purpose, requiresReview: needsReview });
        return;
      }
      let asset = job.candidate;
      if (asset) {
        const verdict = await reviewDesign(model, job.order, asset);
        if (!verdict.matches) {
          if (job.correction) await fail(running, 'generation_failed', reviewMismatch(verdict.correction), verdict);
          else await advance({
            purpose: revisedPurpose(job.order, job.purpose, verdict.category),
            correction: verdict.correction, candidate: undefined, revisionBase: asset,
          });
          return;
        }
      } else {
        asset = await generateDesign(kv, model, job.user, job.order, job.purpose, job.correction ?? job.lastFeedback, job.revisionBase);
        if (needsReview) {
          // Persist the unissued geometry so each model call gets a full scheduler invocation.
          await advance({ candidate: asset, revisionBase: undefined, requiresReview: true });
          return;
        }
      }
      if (job.order.correctedFrom) asset.correctedFrom = job.order.correctedFrom;
      // The receipt keeps what was really charged: a piece made smaller than its lot costs what its own size costs.
      const order = { ...job.order, price: await designCharge(kv, job.order, asset) };
      const ready: Job = {
        ...leased, order, candidate: undefined, revisionBase: undefined, correction: undefined, lastFeedback: undefined,
        status: 'ready', assetId: asset.id, leaseUntil: 0, readyAt: now(),
      };
      const result = await issueDesign(kv, payment, job.user.id, order, asset, now(), { key, running, completed: JSON.stringify(ready) });
      if (!result.ok) await fail(running, result.code, result.message);
      else {
        await forget(key);
        // The bench is free. If the player's game does not send the next waiting order itself, the server will.
        if (await kv.get(backlogKey(job.user.id))) await dispatch(studioNextKey(job.user.id), STUDIO_HANDOVER_MS);
      }
    } catch (error) {
      console.error('Studio design worker failed', error);
      if (error instanceof DesignProviderError && error.retryable && leased.attempt < 2) {
        const delayMs = 10_000;
        const pending = JSON.stringify({ ...leased, leaseUntil: now() + delayMs });
        if (await kv.compareAndSet({ [key]: running }, { [key]: pending })) await dispatch(key, delayMs);
        return;
      }
      await fail(running, 'generation_failed', error instanceof DesignProviderError
        ? error.playerMessage : 'The Studio could not finish that model. No Gold or daily design was spent. You can retry.');
    }
  };

  const recover = async (): Promise<void> => {
    const keys = readPending(await kv.get(pendingIndex));
    const jobs = await kv.getMany(keys);
    let dispatched = 0;
    for (const [i, key] of keys.entries()) {
      const job = readJob(jobs[i]);
      if (!job || !active(job)) await forget(key);
      else if (job.leaseUntil <= now() && dispatched < 12) {
        await dispatch(key);
        dispatched++;
      }
    }
  };
  /** Replaces the player's waiting line with what their game shows; orders that already became jobs drop out. */
  const saveBacklog = async (user: Designer, input: Record<string, unknown>, postId: string | null): Promise<StudioBacklogDTO | ApiError> => {
    const list = input.orders;
    if (!Array.isArray(list) || list.length > STUDIO_BACKLOG_MAX) return problem('bad_request', 'Send up to ' + STUDIO_BACKLOG_MAX + ' waiting designs.');
    const orders: BacklogOrder[] = [];
    for (const raw of list as Partial<StudioQueuedOrderDTO>[]) {
      if (!raw || !validId(raw.id) || typeof raw.body !== 'string' || raw.body.length > 4000) return problem('bad_request', 'Invalid waiting design.');
      let body: Record<string, unknown>;
      try { body = JSON.parse(raw.body) as Record<string, unknown>; } catch { return problem('bad_request', 'Invalid waiting design.'); }
      if (!body || typeof body !== 'object' || body.requestId !== raw.id || typeof body.prompt !== 'string' ||
          body.retryOf !== undefined || body.remakeOrnament !== undefined) return problem('bad_request', 'Invalid waiting design.');
      if (orders.some(o => o.id === raw.id)) continue;
      const site = body.site && typeof body.site === 'object' ? body.site as StudioSite : undefined;
      orders.push({
        id: raw.id, prompt: body.prompt.slice(0, 400), body: raw.body, user, postId,
        createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now(),
        ...(typeof raw.daily === 'boolean' && { daily: raw.daily }),
        ...(typeof raw.price === 'number' && Number.isFinite(raw.price) && raw.price >= 0 && { price: Math.round(raw.price) }),
        ...(site && { site }),
      });
    }
    const made = orders.length ? await kv.getMany(orders.map(o => jobKey(user.id, o.id))) : [];
    const waiting = orders.filter((_, i) => !made[i]);
    if (waiting.length) await kv.set(backlogKey(user.id), JSON.stringify(waiting));
    else await kv.del(backlogKey(user.id));
    // Saving never starts anything: the player's game sends the next order itself while it is open, and the
    // server takes over only when a design is issued (see run), so the two can never start different orders.
    return backlog(user.id);
  };

  const backlog = async (userId: string): Promise<StudioBacklogDTO> => {
    const [rawOrders, rawStarted] = await kv.getMany([backlogKey(userId), startedKey(userId)]);
    const started = (await Promise.all(readList<string>(rawStarted).map(id => get(userId, id)))).filter((j): j is StudioJobDTO => !!j);
    return { orders: readList<BacklogOrder>(rawOrders).map(queuedOrder), started };
  };

  /** The player's game has taken in these server-started orders. */
  const acknowledge = async (userId: string, ids: unknown): Promise<void> => {
    if (!Array.isArray(ids)) return;
    for (let attempt = 0; attempt < 6; attempt++) {
      const raw = await kv.get(startedKey(userId));
      const rest = readList<string>(raw).filter(id => !ids.includes(id));
      if (await kv.compareAndSet({ [startedKey(userId)]: raw }, rest.length ? { [startedKey(userId)]: JSON.stringify(rest) } : {}, rest.length ? [] : [startedKey(userId)])) return;
    }
  };

  /**
   * Starts the first waiting order if nothing is being made. A failed design holds the line until the player
   * retries it or puts it away, exactly as in their game; an order that cannot start (Gold, daily pass) waits
   * at the front for the player to see why.
   */
  const startNext = async (userId: string): Promise<void> => {
    for (let attempt = 0; attempt < 6; attempt++) {
      const [raw, latest] = await kv.getMany([backlogKey(userId), latestKey(userId)]);
      const waiting = readList<BacklogOrder>(raw);
      if (!waiting.length) return;
      const current = latest ? readJob(await kv.get(latest)) : undefined;
      if (current && current.status !== 'ready') return;
      const idle = current?.readyAt === undefined ? STUDIO_HANDOVER_MS : now() - current.readyAt;
      if (idle < STUDIO_HANDOVER_MS) { await dispatch(studioNextKey(userId), STUDIO_HANDOVER_MS - idle + 50); return; }
      const [next, ...rest] = waiting;
      if (!await kv.compareAndSet({ [backlogKey(userId)]: raw }, rest.length ? { [backlogKey(userId)]: JSON.stringify(rest) } : {}, rest.length ? [] : [backlogKey(userId)])) continue;
      // The player's own game may have sent it already: then it is that job, and the next one waits for it.
      if (await kv.get(jobKey(userId, next.id))) continue;
      let input: Record<string, unknown>;
      try { input = JSON.parse(next.body) as Record<string, unknown>; } catch { continue; }
      const job = await enqueue(next.user, input, next.postId);
      if (job.status === 'error') {
        for (let back = 0; back < 6; back++) {
          const current = await kv.get(backlogKey(userId));
          const line = readList<BacklogOrder>(current).filter(o => o.id !== next.id);
          if (await kv.compareAndSet({ [backlogKey(userId)]: current }, { [backlogKey(userId)]: JSON.stringify([next, ...line].slice(0, STUDIO_BACKLOG_MAX)) })) break;
        }
        return;
      }
      for (let note = 0; note < 6; note++) {
        const rawStarted = await kv.get(startedKey(userId));
        const ids = [...readList<string>(rawStarted).filter(id => id !== next.id), next.id].slice(-10);
        if (await kv.compareAndSet({ [startedKey(userId)]: rawStarted }, { [startedKey(userId)]: JSON.stringify(ids) })) break;
      }
      return;
    }
  };
  return { enqueue, get, run, recover, saveBacklog, backlog, acknowledge };
};
export type StudioJobs = ReturnType<typeof createStudioJobs>;
