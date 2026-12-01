import type { BoardClaimResponse, BuildingTradeResponse, BusinessResponse, BuyLandResponse, EconomyResponse, FitAssetResponse, InitResponse, ListAssetResponse, MarketResponse, SaveIslandResponse, StudioJobDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { mockMarine } from '../../shared/assets/marine';
import { GAME_CONFIG } from '../../shared/config/gameConfig';
import { placeObject } from '../../shared/world/editor';
import { canClaim } from '../../shared/world/land';
import { decodeGrid } from '../../shared/world/terrain';
import { createApi, type AppDeps } from '../app';
import { createMockGenerator, createSandboxGold } from '../adapters/providers';
import type { KeyValueStore } from '../ports/kv';
import { businessRecordKey } from './businessService';
import { boardKeys } from './boardService';
import { gradeKey } from './gradeService';
import { tipsKey } from './tipsService';
import type { GuestbookResponse } from '../../shared/api/parcelSocial';
import { islandKey } from './islandService';
import { walletKey } from './walletService';
import { createStudioJobs } from './studioJobs';

export type PlayStep = { name: string; ok: boolean; ms: number; detail?: string };
export type PlayReport = { ok: boolean; ms: number; steps: PlayStep[] };

const POST = 'selftest_play';
const CAFE = 'selftest-cafe';
const PLAYERS = ['t2_selftest_a', 't2_selftest_b', 't2_selftest_c'] as const;

/**
 * Plays a short two-player session through the real API on the store it is given: a new island,
 * land, a building, opening it, a design made in the Studio, and two neighbours racing to buy the building.
 * On Reddit this runs against Devvit Redis (app upgrade, moderator menu) to catch what only shows up there:
 * value sizes, transaction limits, request time. It uses its own island and its own three made-up players,
 * and starts each run by clearing them, so real islands and wallets are never touched.
 */
export const checkPlay = async (kv: KeyValueStore, deps: Pick<AppDeps, 'payment' | 'generator' | 'interpreter'> = {}): Promise<PlayReport> => {
  const started = Date.now();
  const steps: PlayStep[] = [];
  const delivery: string[] = [];
  const payment = deps.payment ?? createSandboxGold(kv);
  // Send a recognizable wrong boat on the first order. The explicit retry exercises
  // Redis job recovery with a correct ferry, without calling a paid model.
  let supplyFerry = false;
  const studioJobs = createStudioJobs({
    kv, payment, now: Date.now, pendingIndex: 'selftest:studio:pending',
    generator: {
      ...createMockGenerator(), name: 'mock-release-review', isMock: false,
      generate: async (_prompt, _category, footprint, correction, previous) => {
        if (footprint?.[0] !== 4 || footprint[1] !== 3) throw new Error('The worker lost the requested 4×3 size');
        if (supplyFerry && (!correction || previous?.marine?.kind !== 'sailboat')) {
          throw new Error('Revision lost the rejected model or its review');
        }
        return { ...mockMarine('boat', supplyFerry ? 'passenger ferry' : 'sailboat'), footprint: [5, 3] };
      },
      review: async (_brief, model) => model.marine?.kind === 'ferry' ? { matches: true }
        : { matches: false, category: 'decor', correction: 'Replace the sail and mast with a passenger cabin.' },
    },
    schedule: async key => { delivery.push(key); },
  });
  const api = createApi({
    kv,
    ...deps,
    studioJobs, payment,
    getContext: (req) => {
      const user = req.headers.get('x-check-user');
      return { postId: POST, userId: user, username: user ? user.replace('t2_', '') : null, subredditName: 'selftest' };
    },
  });
  const call = async <T>(user: string, path: string, input?: unknown, headers?: Record<string, string>): Promise<{ code: number; data: T; bytes: number }> => {
    const res = await api.request(path, { method: input === undefined ? 'GET' : 'POST', headers: { 'x-check-user': user, 'content-type': 'application/json', ...headers }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
    const text = await res.text();
    return { code: res.status, data: JSON.parse(text) as T, bytes: text.length };
  };
  let failed = false;
  const step = async (name: string, run: () => Promise<string | void>): Promise<void> => {
    if (failed) return;
    const at = Date.now();
    try {
      const detail = await run();
      steps.push({ name, ok: true, ms: Date.now() - at, ...(detail ? { detail } : {}) });
    } catch (error) {
      failed = true;
      steps.push({ name, ok: false, ms: Date.now() - at, detail: error instanceof Error ? error.message : String(error) });
    }
  };
  const must = (condition: unknown, message: string): void => {
    if (!condition) throw new Error(message);
  };
  const [a, b, c] = PLAYERS;
  const start = GAME_CONFIG.wallet.startingCoins;
  const studioLatest = `studio:latest:${a}`;

  await step('clear the previous run', async () => {
    const previousJob = await kv.get(studioLatest);
    if (previousJob?.startsWith(`studio:job:${a}:check_`)) await kv.del(previousJob);
    await kv.del(studioLatest);
    await kv.del('selftest:studio:pending');
    for (const key of [...boardKeys(POST, PLAYERS), gradeKey(POST, CAFE), gradeKey(POST, 'selftest-museum'), tipsKey(POST, CAFE), tipsKey(POST, 'selftest-museum'), islandKey(POST), `eco:${POST}`, `eco-payout:${POST}`, businessRecordKey(POST, CAFE), ...PLAYERS.flatMap((p) => [walletKey(p), `daily:${p}`, `gold:${p}`, `owned:${p}`, `created:${p}`, `studio:daily:${p}`])]) await kv.del(key);
  });

  let island!: InitResponse['island'];
  await step('the first game visit gets the tutorial, island and starting funds', async () => {
    const init = await call<InitResponse>(a, '/init', undefined, { 'x-lands-visit-session': 'first-game' });
    must(init.code === 200, `init ${init.code}`);
    must(init.data.firstVisit, 'missing tutorial on first game visit');
    const returning = await call<InitResponse>(a, '/init', undefined, { 'x-lands-visit-session': 'second-game' });
    must(returning.code === 200 && !returning.data.firstVisit, 'tutorial repeated on the next game visit');
    island = init.data.island;
    must(init.data.wallet?.balance === start, `wallet ${init.data.wallet?.balance}`);
    must(init.data.gold?.balance === 100, `gold ${init.data.gold?.balance}`);
    must(island.objects.length > 10, `objects ${island.objects.length}`);
    return `${init.bytes} bytes, ${island.objects.length} objects, ${init.data.economy?.places.length ?? 0} places`;
  });

  let revision = 0;
  let plotId = '';
  await step('they take land and build a cafe on it', async () => {
    const cafe = getBuiltinAsset('builtin:cafe');
    must(cafe, 'no cafe design');
    const [w, d] = cafe!.footprint;
    const state = { grid: decodeGrid(island.grid), objects: island.objects };
    let plan: { rect: { x0: number; y0: number; w: number; d: number }; objects: typeof island.objects } | null = null;
    for (let y0 = 3; y0 < island.grid.h - d && !plan; y0++)
      for (let x0 = 3; x0 < island.grid.w - w && !plan; x0++) {
        const rect = { x0, y0, w, d };
        if (!canClaim(island.grid.w, island.objects, island.claims ?? [], rect, a).ok) continue;
        const placed = placeObject(state, { id: CAFE, assetId: cafe!.id, x0, y0, quarterTurns: 0 });
        if (placed) plan = { rect, objects: placed.objects };
      }
    must(plan, 'no buildable plot');
    const lot = await call<BuyLandResponse>(a, '/land/buy', { revision: island.revision, ...plan!.rect });
    must(lot.code === 200, `land ${lot.code} ${JSON.stringify(lot.data).slice(0, 160)}`);
    const saved = await call<SaveIslandResponse>(a, '/island/save', { revision: lot.data.island.revision, grid: island.grid, objects: plan!.objects });
    must(saved.code === 200, `save ${saved.code} ${JSON.stringify(saved.data).slice(0, 160)}`);
    const built = saved.data.island.objects.find((o) => o.id === CAFE);
    must(built?.owner === a, `owner ${built?.owner}`);
    revision = saved.data.island.revision;
    plotId = lot.data.island.claims![0].id;
    return `land paid ${lot.data.paid}, wallet ${saved.data.wallet.balance}`;
  });

  await step('a visitor signs the unopened cafe and its owner reads the note from the plot', async () => {
    const note = 'Stopped by before opening.';
    const requestId = 'check-cafe-entry';
    const key = 'social:book:' + POST + ':' + encodeURIComponent(plotId) + ':';
    try {
      const signed = await call<GuestbookResponse>(b, '/business/guestbook/sign', { objectId: CAFE, text: note, requestId });
      must(signed.code === 200 && signed.data.ownerId === a, 'visitor could not sign the building');
      const read = await call<GuestbookResponse>(a, '/land/guestbook/' + plotId);
      must(read.code === 200 && read.data.entries.some(m => m.senderId === b && m.text === note), 'note did not reach the owner');
    } finally {
      await Promise.all([key + '1', key + 'count', 'social:guestReceipt:' + b + ':' + requestId].map(k => kv.del(k)));
    }
  });

  await step('one sentence opens it for business', async () => {
    const opened = await call<BusinessResponse>(a, '/business/validate', { objectId: CAFE, description: 'A cafe. We serve coffee and cake.' });
    must(opened.code === 200, `validate ${opened.code} ${JSON.stringify(opened.data).slice(0, 160)}`);
    must(opened.data.business.report.approved.length > 0, 'nothing approved');
    // A new shop has one star and an empty gauge: it cannot be moved up yet.
    const books = await call<EconomyResponse>(a, '/economy');
    const mine = books.data.economy.places.find((p) => p.objectId === CAFE);
    must(mine?.grade === 1 && mine.gradeProgress === 0 && mine.gradeNeed !== null, `grade ${mine?.grade}, gauge ${mine?.gradeProgress}/${mine?.gradeNeed}`);
    must((await call(a, '/business/grade', { objectId: CAFE })).code === 403, 'a shop moved up a grade with an empty gauge');
    return `${opened.data.business.report.approved.map((o) => o.name).join(', ')} via ${opened.data.interpreter.name}`;
  });

  await step('a neighbour sees the building, its owner and the books', async () => {
    const [init, eco] = [await call<InitResponse>(b, '/init?preview=1'), await call<EconomyResponse>(b, '/economy')];
    must(init.code === 200 && eco.code === 200, `init ${init.code}, economy ${eco.code}`);
    must(!init.data.firstVisit, 'feed preview should not start the tutorial');
    const entered = await call<InitResponse>(b, '/init', undefined, { 'x-lands-visit-session': 'from-feed' });
    must(entered.code === 200 && entered.data.firstVisit, 'feed preview consumed the first game visit');
    must(init.data.island.revision >= revision, `stale revision ${init.data.island.revision} < ${revision}`);
    must(init.data.island.objects.find((o) => o.id === CAFE)?.ownerName === a.replace('t2_', ''), 'owner name missing');
    must(eco.data.economy.places.some((p) => p.objectId === CAFE && p.licensed), 'cafe not in the books');
    must((await call(b, '/business/price', { objectId: CAFE, offerId: 'drink', price: 1 })).code === 403, 'a visitor could change prices');
    return `economy ${eco.bytes} bytes`;
  });

  await step('a queued Studio design reaches its owner, charges once and can be listed', async () => {
    type Receipt = { job: StudioJobDTO };
    const before = await payment.balance(a);
    const site = { islandId: POST, x0: 2, y0: 2, w: 4, d: 3 };
    const order = { requestId: `check_${started}`, prompt: 'a 4×3 passenger ferry', footprint: [site.w, site.d], site };
    const status = '/assets/jobs/' + order.requestId;
    // Drain only deliveries actually scheduled by this test's private dispatcher.
    let dispatched = 0;
    const finishWork = async () => {
      while (dispatched < delivery.length && dispatched < 20) await studioJobs.run(delivery[dispatched++]);
      must(dispatched === delivery.length, 'Studio worker kept scheduling the same order');
    };
    const accepted = await call<Receipt>(a, '/assets/jobs', order);
    must(accepted.code === 202 && accepted.data.job?.status === 'queued' && delivery.length === 1, 'job was not queued');
    await studioJobs.run(delivery[dispatched++]);
    const working = await call<Receipt>(a, status);
    must(working.code === 200 && working.data.job?.status === 'generating' && delivery.length === 2, 'no construction task');
    await finishWork();
    const rejected = (await call<Receipt>(a, status)).data.job;
    must(rejected?.status === 'failed' && rejected.error?.code === 'generation_failed', 'the wrong boat was issued');
    must(await payment.balance(a) === before, 'a rejected design was charged');
    const retry = { requestId: order.requestId, retryOf: order.requestId, retryFailedAt: rejected.createdAt };
    supplyFerry = true;
    const retried = await call<Receipt>(a, '/assets/jobs', retry);
    must(retried.code === 202 && retried.data.job?.status === 'queued', 'the failed receipt could not be retried');
    await finishWork();
    const ready = await call<Receipt>(a, status);
    const result = ready.data.job?.result;
    if (ready.code !== 200 || ready.data.job?.status !== 'ready' || !result) throw new Error('no completed design');
    const restored = (await call<Receipt>(a, '/assets/jobs')).data.job?.site;
    must(restored?.islandId === POST && restored.x0 === site.x0 && restored.y0 === site.y0 &&
      restored.w === site.w && restored.d === site.d, 'reopening the workshop lost its marked lot');
    must((await call(b, status)).code === 404, 'a neighbour received the workshop receipt');
    const assetId = result.asset.id;
    must(result.asset.marine?.kind === 'ferry', 'the delivered model is not a ferry');
    must(result.asset.footprint[0] === 4 && result.asset.footprint[1] === 3, 'ready ferry exceeds the 4×3 order');
    const replay = await call<Receipt>(a, '/assets/jobs', order);
    must(replay.code === 200 && replay.data.job?.result?.asset.id === assetId, 'duplicate receipt issued another design');
    must(result.charged > 0 && (await payment.balance(a)) === before - result.charged, 'Gold debit did not match the receipt');
    const init = await call<InitResponse>(a, '/init');
    must(init.data.owned.includes(assetId) && init.data.assets.some(asset => asset.id === assetId), 'design missing from collection');
    const listed = await call<ListAssetResponse>(a, '/market/list', { assetId, price: 40 });
    must(listed.code === 200, `list ${listed.code}`);
    const listingId = listed.data.listing.id;
    try {
      const market = await call<MarketResponse>(b, '/market');
      must(market.code === 200 && market.data.listings.some(l => l.id === listingId), 'listing not on the market');
      return `same receipt retried, 4×3 ferry and original lot restored after 5×3 model output, charged ${result.charged} Gold once`;
    } finally {
      const closed = await call(a, '/market/unlist', { listingId });
      must(closed.code === 200, 'could not take the check listing off the market');
      const index = 'market:index';
      let removed = false;
      for (let attempt = 0; attempt < 12 && !removed; attempt++) {
        const previous = await kv.get(index);
        const remaining = (JSON.parse(previous ?? '[]') as string[]).filter(id => id !== listingId);
        removed = await kv.compareAndSet({ [index]: previous }, { [index]: JSON.stringify(remaining) }, [`listing:${listingId}`, `listingFor:${assetId}`]);
      }
      must(removed, 'could not clean the check listing index');
      await kv.compareAndSet({ [studioLatest]: delivery[0] }, {}, [studioLatest, delivery[0]]);
    }
  });

  await step('a creator can fit an older 4×5 café to 4×3 for free', async () => {
    const model = getBuiltinAsset('builtin:cafe')!;
    const source = 'gen:' + (await kv.incrBy('asset:seq', 1)).toString(36);
    const original = JSON.stringify({ ...model, id: source, creatorId: c, creatorName: 'selftest_c',
      footprint: [4, 5], blueprint: { ...model.blueprint, footprint: [4, 5] }, prompt: 'Harbor cafe' });
    const key = 'asset:' + source;
    const ownedKey = 'owned:' + c, createdKey = 'created:' + c;
    let editionId: string | undefined;
    try {
      await kv.set(key, original);
      await kv.set(ownedKey, JSON.stringify([source]));
      await kv.set(createdKey, JSON.stringify([source]));
      const before = await payment.balance(c);
      const input = { assetId: source, footprint: [4, 3] };
      const fitted = await call<FitAssetResponse>(c, '/assets/fit', input);
      must(fitted.code === 200, 'legacy fit returned ' + fitted.code);
      editionId = fitted.data.asset.id;
      must(fitted.data.asset.fittedFrom === source && fitted.data.asset.footprint.join('x') === '4x3', 'missing fitted edition');
      const again = await call<FitAssetResponse>(c, '/assets/fit', input);
      must(again.code === 200 && again.data.asset.id === editionId && await payment.balance(c) === before, 'duplicate issuance or charge');
      must(JSON.parse((await kv.get(key))!).footprint.join('x') === '4x5', 'original was resized');
      return 'one fitted design in collection, original 4×5 preserved, zero Gold spent';
    } finally {
      const keys = [key, ownedKey, createdKey];
      if (editionId) keys.push('asset:' + editionId);
      await Promise.all(keys.map(k => kv.del(k)));
    }
  });

  await step('two neighbours race to buy the listed building: one gets it, both wallets add up', async () => {
    const listed = await call<BuildingTradeResponse>(a, '/building/list', { objectId: CAFE, price: 300 });
    must(listed.code === 200, `list ${listed.code} ${JSON.stringify(listed.data).slice(0, 160)}`);
    const sale = listed.data.island.objects.find((o) => o.id === CAFE)?.sale;
    must(sale, 'no sale on the building');
    const sellerBefore = (await call<EconomyResponse>(a, '/economy')).data.wallet!.balance;
    const offer = { objectId: CAFE, price: sale!.price, listedRevision: sale!.listedRevision };
    const results = await Promise.all([b, c].map((u) => call<BuildingTradeResponse>(u, '/building/purchase', offer)));
    const codes = results.map((r) => r.code).sort();
    must(codes[0] === 200 && codes[1] === 409, `purchase codes ${codes.join(',')} ${JSON.stringify(results.map((r) => r.data)).slice(0, 200)}`);
    const winner = results[0].code === 200 ? b : c;
    const loser = winner === b ? c : b;
    const after = await call<InitResponse>(winner, '/init?preview=1');
    must(after.data.island.objects.find((o) => o.id === CAFE)?.owner === winner, 'building did not change hands');
    must(after.data.wallet?.balance === start - 300, `buyer wallet ${after.data.wallet?.balance}`);
    must((await call<InitResponse>(loser, '/init?preview=1')).data.wallet?.balance === start, 'the loser was charged');
    const sellerAfter = (await call<EconomyResponse>(a, '/economy')).data.wallet!.balance;
    must(sellerAfter >= sellerBefore + 300, `seller ${sellerBefore} -> ${sellerAfter}`);
    must((await call<BusinessResponse>(winner, `/business/${CAFE}`)).data.business.canOperate === true, 'new owner cannot operate');
    return `winner ${winner.replace('t2_', '')}`;
  });

  await step('an existing nature museum can set admission and hire staff', async () => {
    // Recreate an old civic-tagged Studio museum on the isolated check island.
    const stateKey = islandKey(POST);
    const saved = (await kv.get(stateKey))!;
    const state: InitResponse['island'] = JSON.parse(saved);
    const assetId = 'gen:' + (await kv.incrBy('asset:seq', 1)).toString(36);
    const objectId = 'selftest-museum';
    const exhibit = { ...state.objects.find(o => o.id === CAFE)!, id: objectId, assetId, owner: a, ownerName: 'selftest_a' };
    const oldDesign = { ...getBuiltinAsset('builtin:cafe')!, id: assetId, name: 'Nature Museum', prompt: '자연 박물관', creatorId: a, community: 'civic' };
    const recordKey = businessRecordKey(POST, objectId);
    const designKey = 'asset:' + assetId;
    try {
      await kv.set(designKey, JSON.stringify(oldDesign));
      await kv.set(stateKey, JSON.stringify({ ...state, objects: state.objects.map(o => o.id === CAFE ? exhibit : o) }));
      must((await call<InitResponse>(a, '/init')).code === 200, 'could not revisit the island');
      const read = await call<BusinessResponse>(a, '/business/' + objectId);
      const ticket = read.data.business?.report.approved.find(o => o.mode === 'admission');
      if (read.code !== 200 || !ticket || ticket.priceRange[0] !== 0 || ticket.priceRange[1] < 1) throw new Error('no editable museum admission');
      const price = { objectId, offerId: ticket.id, price: 0 };
      must((await call(b, '/business/price', price)).code === 403, 'a visitor changed the ticket');
      must((await call(b, '/business/staff', { objectId, delta: 1 })).code === 403, 'a visitor hired staff');
      must((await call(a, '/business/price', price)).code === 200, 'free admission was rejected');
      const hired = await call<BusinessResponse>(a, '/business/staff', { objectId, delta: 1 });
      must(hired.code === 200 && hired.data.business.staff === 1, 'owner could not hire');
      const publicPlace = (await call<EconomyResponse>(b, '/economy')).data.economy.places.find(p => p.objectId === objectId);
      must(publicPlace?.offers.find(o => o.id === ticket.id)?.price === 0 && publicPlace.staff === 1, 'visitor did not see free entry and one staff');
      price.price = Math.min(5, ticket.priceRange[1]);
      must((await call(a, '/business/price', price)).code === 200, 'paid admission was rejected');
      must((await call(a, '/business/staff', { objectId, delta: -1 })).code === 200, 'could not release staff');
      const reopened = (await call<BusinessResponse>(a, '/business/' + objectId)).data.business;
      must(reopened.report.approved.find(o => o.id === ticket.id)?.price === price.price && reopened.staff === 0, 'ticket or staff count lost on reopen');
      return `free and ${price.price} Coins accepted, hire and release persisted, visitor edits refused`;
    } finally {
      await kv.set(stateKey, saved);
      await Promise.all([kv.del(recordKey), kv.del(designKey)]);
    }
  });

  // Last, so that the Coins it pays do not enter the sums the steps above check.
  await step('the island board pays the day’s building request once', async () => {
    const before = await call<EconomyResponse>(a, '/economy');
    const board = before.data.board;
    must(before.code === 200 && board, `economy ${before.code}, no board`);
    must(board!.requests.length === 3 && board!.requests[0].id === 'build', `requests ${board!.requests.map(r => r.id).join()}`);
    must(board!.requests[0].progress >= 1 && !board!.requests[0].claimed, 'the cafe built in this run did not count');
    const unmet = board!.requests.find(r => r.progress < r.target);
    if (unmet) must((await call(a, '/board/claim', { what: 'request', id: unmet.id })).code === 403, 'an unmet request was paid');
    must((await call(b, '/board/claim', { what: 'request', id: 'build' })).code === 403, 'a player who built nothing was paid');
    const paid = await call<BoardClaimResponse>(a, '/board/claim', { what: 'request', id: 'build' });
    must(paid.code === 200, `claim ${paid.code} ${JSON.stringify(paid.data).slice(0, 160)}`);
    must(paid.data.paid === board!.requests[0].reward && paid.data.wallet.balance === before.data.wallet!.balance + paid.data.paid, `paid ${paid.data.paid}, wallet ${paid.data.wallet.balance}`);
    must((await call(a, '/board/claim', { what: 'request', id: 'build' })).code === 403, 'the same request was paid twice');
    const after = await call<EconomyResponse>(a, '/economy');
    must(after.data.wallet!.balance === paid.data.wallet.balance && after.data.board!.requests[0].claimed, 'the payment or its receipt did not persist');
    return `level ${board!.level}, ${board!.population} residents, +${paid.data.paid} Coins once`;
  });

  return { ok: steps.every((s) => s.ok), ms: Date.now() - started, steps };
};
