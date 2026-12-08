import { Hono } from 'hono';
import type { IslandDTO, ApiError, GoldDTO, BoardClaimRequest, BoardClaimResponse, DayNoteResponse, TipsCollectResponse, GradeResponse, BusinessResponse, BuyResponse, EconomyResponse, CreateAssetResponse, FitAssetResponse, InitResponse, ListAssetResponse, ReportResponse, LoanResponse, MarketResponse, SaveIslandResponse } from '../shared/api/contracts';
import { mockInterpreter, type Interpreter } from '../shared/validation/business';
import { recordDailyVisit, streakOf } from './services/dailyService';
import { announceSale, buildingSaleText, landSaleText, createMockCrier, dayNoteFacts, dayNoteFor, dayNoteLines, dayNoteLock, dayNoteText, saveDayNote, type DayCrier } from './services/dayNote';
import { applyPlan, businessRecordKey, changeFacility, getBusiness, openingDescription, setOfferPrice, validateBusiness, type BusinessResult, buyStock, changeStaff, upgradeBusiness } from './services/businessService';
import type { PlacedObject } from '../shared/world/islandGenerator';
import { regularsFor } from '../shared/economy/residentProfile';
import type { EcoState } from '../shared/economy/sim';
import { settleIsland } from './services/ecoService';
import { readCoast } from './services/freightService';
import { boardFor, claimBoard, noteBuilt, noteGrowth } from './services/boardService';
import { collectTips, tipsFor, tipsKey } from './services/tipsService';
import { gradeKey, noteShopSales, raiseGrade } from './services/gradeService';
import { dayOf, sliceOf } from '../shared/economy/sim';
import { getBuiltinAsset, isBuiltinAsset } from '../shared/assets/catalog';
import { createMockGenerator, createSandboxGold } from './adapters/providers';
import type { AssetGenerator, PaymentProvider } from './ports/providers';
import { buyListing, designOffer, canReview, createAsset, fitOwnedDesign, getMarket, listAsset, freeDesignAt, loadAssets, ownedAssetIds, recoverOwnedSizes, unlistAsset, type ServiceError } from './services/marketService';
import type { KeyValueStore, RequestContext } from './ports/kv';
import { getOrCreateIsland, planIslandEdit, islandKey } from './services/islandService';
import { getOrCreateWallet, grantPlaytestFunds, walletKey } from './services/walletService';
import { islandLock, walletLock, withLock } from './services/lock';
import { getLoan, repayLoan, takeLoan } from './services/loanService';
import { hiddenAmong, maskAssets, maskBusiness, maskEconomy, reportAsset } from './services/moderationService';

import { landAction, landMarket, landValueMap } from './services/landMarketService';
import { buildingAction } from './services/buildingMarketService';
import { PropertyTradeError, type PropertyPlayer } from './services/propertyTrade';
import { parcelSocialRoutes } from './routes/parcelSocial';
import { harborGamesRoutes } from './routes/harborGames';
import { fishingRoutes } from './routes/fishing';
import { createStudioJobs, type StudioJobs } from './services/studioJobs';

export type AppDeps = {
  kv: KeyValueStore;
  /** Resolves the caller. On Devvit this comes from the platform, never from the client. */
  getContext: (req: Request) => Promise<RequestContext> | RequestContext;
  now?: () => number;
  /** Defaults to the keyword-based mock. */
  generator?: AssetGenerator;
  requireVisualReview?: boolean;
  /** Defaults to sandbox gold kept in storage. */
  payment?: PaymentProvider;
  studioJobs?: StudioJobs;
  /**
   * Returns true to let a request build anywhere, ignoring land ownership.
   * Only the standalone dev server and legacy tests use this; Reddit never does.
   */
  openBuild?: (req: Request) => boolean;
  /** Translates a business description into a proposal. Defaults to the keyword mock. */
  interpreter?: Interpreter;
  /** Posts a player's day where the community reads it (the post's comments on Reddit). Defaults to a mock that posts nowhere. */
  crier?: DayCrier;
};

const STATUS: Record<ServiceError['code'], 400 | 402 | 403 | 404 | 409 | 502> = {
  conflict: 409,
  bad_request: 400,
  not_found: 404,
  insufficient_funds: 402,
  insufficient_gold: 402,
  daily_used: 403,
  forbidden: 403,
  generation_failed: 502,
};

/**
 * Platform-independent API. `/api/*` is callable by any client, so every
 * handler must treat its input as hostile and derive identity from getContext.
 */
export const createApi = (deps: AppDeps): Hono => {
  const api = new Hono();
  api.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    await next();
  });
  api.route('/', parcelSocialRoutes(deps));
  api.route('/', fishingRoutes(deps));
  api.route('/', harborGamesRoutes(deps));
  const now = deps.now ?? Date.now;
  const generator = deps.generator ?? createMockGenerator();
  const payment = deps.payment ?? createSandboxGold(deps.kv);
  const jobs = deps.studioJobs ?? createStudioJobs({ kv: deps.kv, generator, payment, now, requireVisualReview: deps.requireVisualReview });
  const interpreter = deps.interpreter ?? mockInterpreter;
  const crier = deps.crier ?? createMockCrier();
  const settledView = (postId: string) => withLock(deps.kv, islandLock(postId), async () => {
    const at = now();
    const island = await getOrCreateIsland(deps.kv, postId, at);
    // Every guest served since the last look fills the shops' grade gauges.
    const economy = await noteShopSales(deps.kv, postId, await settleIsland(deps.kv, island, at));
    // A new peak in the head count is recorded while the books are held, so a level is reached exactly once.
    await noteGrowth(deps.kv, postId, economy);
    return { island, economy };
  });
  const serviceError = (e: ServiceError): ApiError => ({
    status: 'error',
    code: e.code,
    message: e.message,
  });

  api.get('/regulars', async c => {
    const { postId } = await deps.getContext(c.req.raw);
    const shop = c.req.query('shop');
    if (!postId || !shop) return c.json({ message: 'Choose a shop.' }, 400);
    // The normal economy poll settles visits. Read one committed snapshot for this shop.
    const raw = await deps.kv.get(`eco:${postId}`);
    const state: EcoState | null = raw ? JSON.parse(raw) : null;
    return c.json({ regulars: regularsFor(state?.patronage ?? {}, shop) });
  });

  api.get('/coast', async c => {
    const { postId } = await deps.getContext(c.req.raw);
    if (!postId) return c.notFound();
    return withLock(deps.kv, islandLock(postId), async () => {
      const island = await getOrCreateIsland(deps.kv, postId, now());
      if (!island.coastalTrade) return c.notFound();
      await loadAssets(deps.kv, island.objects.map(o => o.assetId));
      return c.json(await readCoast(deps.kv, island, now()));
    });
  });

  api.get('/init', async (c) => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.postId) {
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'no_post',
          message: 'This view must be opened from a post.',
        },
        400
      );
    }
    try {
      const { island, economy } = await settledView(ctx.postId);
      // Once a real day, a returning player gets a gift (more for days in a row).
      const visiting = c.req.query('preview') !== '1';
      if (ctx.userId && ctx.playtestFunds && visiting) await grantPlaytestFunds(deps.kv, ctx.userId);
      const visit = ctx.userId && visiting
        ? await recordDailyVisit(deps.kv, ctx.userId, now(), c.req.header('x-lands-visit-session')) : null;
      const wallet = ctx.userId ? await getOrCreateWallet(deps.kv, ctx.userId) : null;
      const owned = ctx.userId ? await ownedAssetIds(deps.kv, ctx.userId) : [];
      const assets = await loadAssets(deps.kv, [...island.objects.map((o) => o.assetId), ...owned]);
      if (ctx.userId && visiting) await recoverOwnedSizes(deps.kv, ctx.userId, owned, assets);
      // Reported designs are covered up for this viewer (see moderationService).
      const hidden = await hiddenAmong(deps.kv, assets.map((a) => a.id), ctx.userId);
      return c.json<InitResponse>({
        island,
        viewer: { userId: ctx.userId, username: ctx.username },
        wallet,
        gold: ctx.userId
          ? {
              balance: await payment.balance(ctx.userId),
              freeDesignAt: await freeDesignAt(deps.kv, ctx.userId, now()),
              sandbox: payment.sandbox,
              ...(payment.packs ? { packs: payment.packs } : {}),
            }
          : null,
        owned,
        assets: maskAssets(assets, hidden, ctx.userId),
        economy: maskEconomy(economy, island, hidden),
        board: await boardFor(deps.kv, island, economy, ctx.userId, now()),
        ...(ctx.userId ? { note: await dayNoteFor(deps.kv, crier, ctx.postId, ctx.userId, economy.day, economy.places.some(p => p.operatorId === ctx.userId && p.licensed)) } : {}),
        tips: await tipsFor(deps.kv, island, economy, ctx.userId),
        landRules: !(deps.openBuild?.(c.req.raw) ?? false),
        loan: ctx.userId ? await getLoan(deps.kv, ctx.userId, now()) : null,
        ...(visit?.gift ? { daily: visit.gift } : {}),
        ...(visit?.firstVisit ? { firstVisit: true } : {}),
        serverTime: now(),
      });
    } catch (error) {
      console.error('init failed', error);
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'internal',
          message: 'Could not load the island.',
        },
        500
      );
    }
  });

  /**
   * Saves an edited island. The whole submission is re-validated with the
   * shared rules and priced on the server; the client's own cost estimate is
   * never trusted. The island and wallet commit together.
   */
  api.post('/island/save', async (c) => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.postId)
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'no_post',
          message: 'This view must be opened from a post.',
        },
        400
      );
    if (!ctx.userId) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in to build.' }, 401);
    try {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json<ApiError>({ status: 'error', code: 'bad_request', message: 'Invalid request.' }, 400);
      }
      const postId = ctx.postId;
      const userId = ctx.userId;
      // The island is read, checked, paid for and stored under its lock: two saves at once cannot both pass
      // the revision check, and Coins are never taken for an edit that is then not stored.
      const done = await withLock(deps.kv, islandLock(postId), async () => {
        const current = await getOrCreateIsland(deps.kv, postId, now());
        // Player-made designs: make them resolvable, and only allow ones the builder may use.
        const submitted = (body as { objects?: unknown } | null)?.objects;
        const ids = Array.isArray(submitted) ? submitted.map((o) => (o as { assetId?: unknown } | null)?.assetId).filter((x): x is string => typeof x === 'string') : [];
        await loadAssets(deps.kv, [...ids, ...current.objects.map((o) => o.assetId)]);
        const owned = new Set(await ownedAssetIds(deps.kv, userId));
        const alreadyThere = new Map(current.objects.map((o) => [o.id, o.assetId]));
        if (Array.isArray(submitted)) {
          for (const o of submitted as { id?: unknown; assetId?: unknown }[]) {
            if (!o || typeof o.assetId !== 'string' || typeof o.id !== 'string') continue;
            if (alreadyThere.get(o.id) !== o.assetId && !isBuiltinAsset(o.assetId) && !owned.has(o.assetId)) {
              return {
                error: c.json<ApiError>(
                  {
                    status: 'error',
                    code: 'forbidden',
                    message: 'You do not own one of these designs.',
                  },
                  403
                ),
              };
            }
          }
        }
        const plan = planIslandEdit(current, body, userId, !(deps.openBuild?.(c.req.raw) ?? false), ctx.username ?? undefined);
        if (!plan.ok) {
          const status = plan.code === 'conflict' ? 409 : plan.code === 'forbidden' ? 403 : 400;
          return {
            error: c.json<ApiError>(
              {
                status: 'error',
                code: plan.code,
                message: plan.details[0] ?? 'Invalid edit.',
                details: plan.details,
              },
              status
            ),
          };
        }
        const addition = plan.next.objects.filter(o => !alreadyThere.has(o.id)).at(-1);
        if (addition) plan.next.latestBuild = { objectId: addition.id, builder: ctx.username ?? 'A neighbor', at: now() };
        else if (!plan.next.objects.some(o => o.id === plan.next.latestBuild?.objectId)) delete plan.next.latestBuild;
        const changedAt = now();
        const previousObjects = new Map(current.objects.map(o=>[o.id,o]));
        for (const o of plan.next.objects) if (getBuiltinAsset(o.assetId)?.coastalUse === 'sculpture') {
          const old = previousObjects.get(o.id);
          o.coastalSince = old?.assetId === o.assetId && old.x === o.x && old.z === o.z ? old.coastalSince ?? current.createdAt : changedAt;
        }
        await settleIsland(deps.kv, current, changedAt);
        if (current.coastalTrade || plan.next.objects.some(o => getBuiltinAsset(o.assetId)?.coastalUse)) {
          plan.next.coastalTrade = true;
          plan.next.coastChangedAt = changedAt;
        }
        // A demolished shop's operating license, fittings and stock belong to that instance.
        const remaining = new Map(plan.next.objects.map(o => [o.id, o.assetId]));
        const closedBusinesses = current.objects.filter(o => {
          if (remaining.get(o.id) === o.assetId) return false;
          const category = getBuiltinAsset(o.assetId)?.category;
          return category === 'building' || category === 'landmark';
        }).flatMap(o => [businessRecordKey(postId, o.id), gradeKey(postId, o.id), tipsKey(postId, o.id)]);
        const wallet = await withLock(deps.kv, walletLock(userId), async () => {
          const before = await getOrCreateWallet(deps.kv, userId);
          if (before.balance < plan.cost) return null;
          const next = { balance: before.balance - plan.cost };
          const purse = walletKey(userId), plot = islandKey(postId);
          const committed = await deps.kv.compareAndSet(
            { [plot]: JSON.stringify(current), [purse]: JSON.stringify(before) },
            { [plot]: JSON.stringify(plan.next), [purse]: JSON.stringify(next) },
            closedBusinesses
          );
          if (!committed) throw new Error('Island or wallet changed during save');
          return next;
        });
        if (!wallet) {
          return {
            error: c.json<ApiError>(
              {
                status: 'error',
                code: 'insufficient_funds',
                message: 'Not enough Coins for this build.',
              },
              402
            ),
          };
        }
        return { plan, wallet, alreadyThere, ownedBefore: current.objects.filter(o => o.owner === userId).length };
      });
      if ('error' in done) return done.error;
      const { plan, wallet, alreadyThere, ownedBefore } = done;
      // Adding something to the island answers the day's building request: a building or a landmark, or anything
      // that has a price. A free tree on a free tile is not a build.
      const built = (o: PlacedObject): boolean => {
        const def = getBuiltinAsset(o.assetId);
        return !!def && (def.category === 'building' || def.category === 'landmark' || def.cost > 0);
      };
      if (plan.next.objects.some((o) => !alreadyThere.has(o.id) && o.owner === ctx.userId && built(o)) && plan.next.objects.filter((o) => o.owner === ctx.userId).length > ownedBefore) await noteBuilt(deps.kv, postId, userId, dayOf(sliceOf(now())));
      // A new building opens for business by itself: as the description its design was made from ("a potato stand"),
      // or as what a catalog building is ("Seaside Cafe"). Nobody has to describe it first.
      const fresh = plan.next.objects.filter((o) => !alreadyThere.has(o.id) && o.owner === ctx.userId).slice(0, 3);
      for (const o of fresh) {
        const def = getBuiltinAsset(o.assetId);
        // A home or a school is not a shop: it brings residents and is not opened for business by itself.
        const description = def && openingDescription(def);
        if (!description) continue;
        try {
          await validateBusiness(deps.kv, interpreter, plan.next, { id: ctx.userId, name: ctx.username ?? 'someone' }, { objectId: o.id, description }, now);
        } catch (error) {
          console.error('auto setup failed', error);
        }
      }
      return c.json<SaveIslandResponse>({
        island: plan.next,
        wallet,
        charged: plan.cost,
      });
    } catch (error) {
      console.error('save failed', error);
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'internal',
          message: 'Could not save the island.',
        },
        500
      );
    }
  });

  api.get('/land/market', async c => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.postId) return c.json<ApiError>({ status: 'error', code: 'no_post', message: 'Open this market from an island.' }, 400);
    try {
      const postId = ctx.postId;
      const market = await withLock(deps.kv, islandLock(postId), async () => {
        const at = now();
        return landMarket(deps.kv, await getOrCreateIsland(deps.kv, postId, at), ctx.userId, at);
      });
      return c.json(market);
    } catch (error) {
      console.error('land market failed', error);
      return c.json<ApiError>({ status: 'error', code: 'internal', message: 'Could not load plots.' }, 500);
    }
  });

  const tradeRoute = (path: string, run: (post: string, player: PropertyPlayer, body: Record<string, unknown>) => Promise<unknown>) => {
    api.post(path, async c => {
      const ctx = await deps.getContext(c.req.raw);
      if (!ctx.postId) return c.json<ApiError>({ status: 'error', code: 'no_post', message: 'Open this market from an island.' }, 400);
      if (!ctx.userId) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in to trade island property.' }, 401);
      const body: unknown = await c.req.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json<ApiError>({ status: 'error', code: 'bad_request', message: 'Invalid request.' }, 400);
      try {
        return c.json(await run(ctx.postId, { id: ctx.userId, name: ctx.username ?? 'someone' }, body as Record<string, unknown>));
      } catch (error) {
        if (error instanceof PropertyTradeError) return c.json<ApiError>({ status: 'error', code: error.code, message: error.message }, error.status);
        console.error(`${path} failed`, error);
        return c.json<ApiError>({ status: 'error', code: 'internal', message: 'Could not complete the property transaction.' }, 500);
      }
    });
  };
  tradeRoute('/land/values', (post, player) => landValueMap(deps.kv, post, player, now));
  for (const action of ['quote', 'buy', 'unlist', 'purchase'] as const)
    tradeRoute(`/land/${action}`, (post, player, body) => landAction(deps.kv, post, player, action, body, now));
  for (const action of ['unlist', 'purchase'] as const)
    tradeRoute(`/building/${action}`, (post, player, body) => buildingAction(deps.kv, post, player, action, body, now));
  // A new listing is told to the island: one line in the post's comments, written from what was just saved.
  tradeRoute('/land/list', async (post, player, body) => {
    const listed = await landAction(deps.kv, post, player, 'list', body, now);
    const island = 'island' in listed ? listed.island : null;
    const plot = island?.claims?.find(c => c.id === body.claimId);
    if (island && plot?.askingPrice !== undefined) await announceSale(deps.kv, crier, post, 'plot:' + plot.id, landSaleText(player.name, island.name, plot, plot.askingPrice), now());
    return listed;
  });
  tradeRoute('/building/list', async (post, player, body) => {
    const listed = await buildingAction(deps.kv, post, player, 'list', body, now);
    const object = listed.island.objects.find(o => o.id === body.objectId);
    if (object?.sale) {
      const covered = (await hiddenAmong(deps.kv, [object.assetId], null)).size > 0;
      const name = covered ? null : getBuiltinAsset(object.assetId)?.name ?? null;
      await announceSale(deps.kv, crier, post, 'building:' + object.id, buildingSaleText(player.name, listed.island.name, name, object.sale.price), now());
    }
    return listed;
  });

  /** The viewer's Gold, read again after a purchase is delivered. */
  api.get('/gold', async (c) => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.userId) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in first.' }, 401);
    try {
      return c.json<GoldDTO>({
        balance: await payment.balance(ctx.userId),
        freeDesignAt: await freeDesignAt(deps.kv, ctx.userId, now()),
        sandbox: payment.sandbox,
        ...(payment.packs ? { packs: payment.packs } : {}),
      });
    } catch (error) {
      console.error('gold failed', error);
      return c.json<ApiError>({ status: 'error', code: 'internal', message: 'Could not read your Gold.' }, 500);
    }
  });

  /** Polled by the client: settles what has happened since the last look and returns the books. */
  api.get('/economy', async (c) => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.postId)
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'no_post',
          message: 'This view must be opened from a post.',
        },
        400
      );
    try {
      const { island, economy } = await settledView(ctx.postId);
      const hidden = await hiddenAmong(deps.kv, island.objects.map((o) => o.assetId), ctx.userId);
      return c.json<EconomyResponse>({
        economy: maskEconomy(economy, island, hidden),
        board: await boardFor(deps.kv, island, economy, ctx.userId, now()),
        ...(ctx.userId ? { note: await dayNoteFor(deps.kv, crier, ctx.postId, ctx.userId, economy.day, economy.places.some(p => p.operatorId === ctx.userId && p.licensed)) } : {}),
        tips: await tipsFor(deps.kv, island, economy, ctx.userId),
        wallet: ctx.userId ? await getOrCreateWallet(deps.kv, ctx.userId) : null,
        ...(ctx.userId ? { loan: await getLoan(deps.kv, ctx.userId, now()) } : {}),
        revision: island.revision,
      });
    } catch (error) {
      console.error('economy failed', error);
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'internal',
          message: 'Could not load the economy.',
        },
        500
      );
    }
  });

  /**
   * Shares the caller's day so far in the island post's comments. The words come from the settled books, never
   * from the client, and each player may share once an island day; asking again returns the note already posted.
   */
  api.post('/share/day', async (c) => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.postId) return c.json<ApiError>({ status: 'error', code: 'no_post', message: 'This view must be opened from a post.' }, 400);
    if (!ctx.userId || !ctx.username) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in first.' }, 401);
    const postId = ctx.postId, userId = ctx.userId, username = ctx.username;
    try {
      const result = await withLock(deps.kv, dayNoteLock(postId, userId), async () => {
        const { island, economy } = await settledView(postId);
        const board = await boardFor(deps.kv, island, economy, userId, now());
        const facts = dayNoteFacts(username, island, economy, board, userId, await streakOf(deps.kv, userId, now()));
        if (!facts) return null;
        const before = await dayNoteFor(deps.kv, crier, postId, userId, economy.day, true);
        if (before.shared) return { note: before, lines: dayNoteLines(facts) };
        const posted = await crier.post(postId, dayNoteText(facts));
        await saveDayNote(deps.kv, postId, userId, economy.day, posted.url);
        return { note: { ...before, shared: true, url: posted.url }, lines: dayNoteLines(facts) };
      });
      if (!result) return c.json<ApiError>({ status: 'error', code: 'bad_request', message: 'Open a shop here first: then there is a day to share.' }, 400);
      return c.json<DayNoteResponse>(result);
    } catch (error) {
      console.error('share day failed', error);
      return c.json<ApiError>({ status: 'error', code: 'internal', message: 'Could not post that. Try again in a moment.' }, 500);
    }
  });

  /** Moves one of the caller's shops up a grade, when its gauge is full, for the fee. */
  api.post('/business/grade', async (c) => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.postId) return c.json<ApiError>({ status: 'error', code: 'no_post', message: 'This view must be opened from a post.' }, 400);
    if (!ctx.userId) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in first.' }, 401);
    const postId = ctx.postId, userId = ctx.userId;
    try {
      const body = await c.req.json<{ objectId?: unknown }>().catch(() => null);
      const result = await withLock(deps.kv, islandLock(postId), async () => {
        const at = now();
        const island = await getOrCreateIsland(deps.kv, postId, at);
        const counted = await noteShopSales(deps.kv, postId, await settleIsland(deps.kv, island, at));
        const raised = await raiseGrade(deps.kv, island, counted, userId, body?.objectId);
        if (!raised.ok) return raised;
        // The new star shows in the books at once.
        return { ...raised, economy: await noteShopSales(deps.kv, postId, await settleIsland(deps.kv, island, at)), island };
      });
      if (!result.ok) return c.json<ApiError>({ status: 'error', code: result.code, message: result.message }, result.code === 'forbidden' ? 403 : result.code === 'insufficient_funds' ? 402 : 400);
      const hidden = await hiddenAmong(deps.kv, result.island.objects.map((o) => o.assetId), userId);
      return c.json<GradeResponse>({ economy: maskEconomy(result.economy, result.island, hidden), wallet: result.wallet, paid: result.paid, grade: result.grade });
    } catch (error) {
      console.error('grade failed', error);
      return c.json<ApiError>({ status: 'error', code: 'internal', message: 'Could not move the shop up.' }, 500);
    }
  });

  /** Empties the tip jar of one of the caller's shops. What is in it is counted here, from the settled books. */
  api.post('/tips/collect', async (c) => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.postId) return c.json<ApiError>({ status: 'error', code: 'no_post', message: 'This view must be opened from a post.' }, 400);
    if (!ctx.userId) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in first.' }, 401);
    const postId = ctx.postId, userId = ctx.userId;
    try {
      const body = await c.req.json<{ objectId?: unknown }>().catch(() => null);
      const result = await withLock(deps.kv, islandLock(postId), async () => {
        const at = now();
        const island = await getOrCreateIsland(deps.kv, postId, at);
        const economy = await settleIsland(deps.kv, island, at);
        return collectTips(deps.kv, island, economy, userId, body?.objectId);
      });
      if (!result.ok) return c.json<ApiError>({ status: 'error', code: result.code, message: result.message }, result.code === 'forbidden' ? 403 : 400);
      return c.json<TipsCollectResponse>({ tips: result.tips, wallet: result.wallet, paid: result.paid });
    } catch (error) {
      console.error('tips collect failed', error);
      return c.json<ApiError>({ status: 'error', code: 'internal', message: 'Could not collect the tips.' }, 500);
    }
  });

  /** Collects a met request, the bonus for all three, or a founders' grant. The server decides what was met. */
  api.post('/board/claim', async (c) => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.postId) return c.json<ApiError>({ status: 'error', code: 'no_post', message: 'This view must be opened from a post.' }, 400);
    if (!ctx.userId) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in first.' }, 401);
    const postId = ctx.postId, userId = ctx.userId;
    try {
      const body = await c.req.json<BoardClaimRequest>().catch(() => null);
      const result = await withLock(deps.kv, islandLock(postId), async () => {
        const at = now();
        const island = await getOrCreateIsland(deps.kv, postId, at);
        const economy = await settleIsland(deps.kv, island, at);
        return claimBoard(deps.kv, island, economy, userId, body && typeof body === 'object' ? body : null, at);
      });
      if (!result.ok) return c.json<ApiError>({ status: 'error', code: result.code, message: result.message }, result.code === 'forbidden' ? 403 : 400);
      return c.json<BoardClaimResponse>({ board: result.board, wallet: result.wallet, paid: result.paid });
    } catch (error) {
      console.error('board claim failed', error);
      return c.json<ApiError>({ status: 'error', code: 'internal', message: 'Could not collect that.' }, 500);
    }
  });

  // --------------------------------------------------------------- businesses

  const businessReply = (r: BusinessResult & { island?: IslandDTO }): BusinessResponse | null =>
    r.ok
      ? {
          business: r.business,
          ...(r.island ? { island: r.island } : {}),
          ...(r.balance !== undefined ? { wallet: { balance: r.balance } } : {}),
          interpreter: { name: interpreter.name, isMock: interpreter.isMock },
        }
      : null;

  api.get('/business/:objectId', async (c) => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.userId) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in first.' }, 401);
    if (!ctx.postId)
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'no_post',
          message: 'This view must be opened from a post.',
        },
        400
      );
    try {
      const island = await getOrCreateIsland(deps.kv, ctx.postId, now());
      const r = await getBusiness(deps.kv, island, c.req.param('objectId'), ctx.userId, now());
      const reply = businessReply(r);
      if (!r.ok || !reply) return c.json<ApiError>(serviceError(r as ServiceError), STATUS[(r as ServiceError).code]);
      const hidden = await hiddenAmong(deps.kv, [reply.business.assetId], ctx.userId);
      return c.json<BusinessResponse>({ ...reply, business: reply.business.operatorId === ctx.userId ? reply.business : maskBusiness(reply.business, hidden) });
    } catch (error) {
      console.error('business failed', error);
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'internal',
          message: 'Could not load the business.',
        },
        500
      );
    }
  });

  /** Shared wrapper for the three business actions: auth, island lookup, uniform errors. */
  const businessAction = (path: string, run: (island: Awaited<ReturnType<typeof getOrCreateIsland>>, user: { id: string; name: string }, body: Record<string, unknown>) => Promise<BusinessResult & { island?: IslandDTO }>): void => {
    api.post(path, async (c) => {
      const ctx = await deps.getContext(c.req.raw);
      if (!ctx.postId)
        return c.json<ApiError>(
          {
            status: 'error',
            code: 'no_post',
            message: 'This view must be opened from a post.',
          },
          400
        );
      if (!ctx.userId) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in first.' }, 401);
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        body = null;
      }
      if (!body || typeof body !== 'object') return c.json<ApiError>({ status: 'error', code: 'bad_request', message: 'Invalid request.' }, 400);
      try {
        const postId = ctx.postId;
        const player = { id: ctx.userId, name: ctx.username ?? 'someone' };
        const review = path === '/business/validate';
        const act = async () => {
          const island = await getOrCreateIsland(deps.kv, postId, now());
          if (!review) await settleIsland(deps.kv, island, now());
          return run(island, player, body as Record<string, unknown>);
        };
        // Review calls the model outside the lock and then reacquires it to check the latest owner.
        const r = review ? await act() : await withLock(deps.kv, islandLock(postId), act);
        const reply = businessReply(r);
        if (!r.ok || !reply) return c.json<ApiError>(serviceError(r as ServiceError), STATUS[(r as ServiceError).code]);
        return c.json<BusinessResponse>(reply);
      } catch (error) {
        console.error(`${path} failed`, error);
        return c.json<ApiError>(
          {
            status: 'error',
            code: 'internal',
            message: 'Something went wrong.',
          },
          500
        );
      }
    });
  };
  businessAction('/business/facility', (island, user, body) => changeFacility(deps.kv, island, user, body));
  businessAction('/business/validate', (island, user, body) => validateBusiness(deps.kv, interpreter, island, user, body, now));
  businessAction('/business/plan', (island, user, body) => applyPlan(deps.kv, island, user, body, now()));
  businessAction('/business/upgrade', (island, user, body) => upgradeBusiness(deps.kv, island, user, body));
  businessAction('/business/staff', (island, user, body) => changeStaff(deps.kv, island, user, body));
  businessAction('/business/stock', (island, user, body) => buyStock(deps.kv, island, user, body));
  businessAction('/business/price', (island, user, body) => setOfferPrice(deps.kv, island, user.id, body));

  // ------------------------------------------------------------ marketplace

  /** The island bank: borrow Coins, pay them back with interest. */
  for (const [path, run] of [
    ['/loan/take', takeLoan],
    ['/loan/repay', repayLoan],
  ] as const) {
    api.post(path, async (c) => {
      const ctx = await deps.getContext(c.req.raw);
      if (!ctx.userId) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in first.' }, 401);
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        body = null;
      }
      try {
        const r = await run(deps.kv, ctx.userId, (body ?? {}) as Record<string, unknown>, now());
        if (!r.ok) return c.json<ApiError>(serviceError(r), STATUS[r.code]);
        return c.json<LoanResponse>({ wallet: r.wallet, loan: r.loan });
      } catch (error) {
        console.error(`${path} failed`, error);
        return c.json<ApiError>({ status: 'error', code: 'internal', message: 'The bank could not do that.' }, 500);
      }
    });
  }

  /** Reports a player-made design. It is hidden for the reporter at once, and for everyone after enough reports. */
  api.post('/assets/report', async (c) => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.userId) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in to report.' }, 401);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = null;
    }
    try {
      const r = await reportAsset(deps.kv, ctx.userId, (body ?? {}) as Record<string, unknown>);
      if (!r.ok) return c.json<ApiError>(serviceError(r), STATUS[r.code]);
      return c.json<ReportResponse>({ reported: true, hiddenForAll: r.hiddenForAll });
    } catch (error) {
      console.error('report failed', error);
      return c.json<ApiError>({ status: 'error', code: 'internal', message: 'Could not send the report.' }, 500);
    }
  });

  api.get('/market/design/:assetId', async c => {
    const id = c.req.param('assetId');
    const offer = await designOffer(deps.kv, id);
    if (!offer) return c.json({ offer: null });
    const { userId } = await deps.getContext(c.req.raw);
    const hidden = await hiddenAmong(deps.kv, [id], userId);
    return c.json({ offer: hidden.has(id) && offer.sellerId !== userId ? null : offer });
  });

  api.get('/market', async (c) => {
    try {
      const provider = generator.resolve ? generator.resolve().catch(() => null) : generator;
      const ctx = await deps.getContext(c.req.raw);
      const { listings: all, mySales } = await getMarket(deps.kv, ctx.userId);
      const hidden = all.length ? await hiddenAmong(deps.kv, all.map((l) => l.asset.id), ctx.userId) : new Set<string>();
      const active = await provider;
      c.header('Cache-Control', 'private, no-store');
      return c.json<MarketResponse>({
        listings: all.filter((l) => !hidden.has(l.asset.id) || l.sellerId === ctx.userId),
        mySales,
        generator: active && (!deps.requireVisualReview || canReview(active)) ? { name: active.name, isMock: active.isMock } : null,
      });
    } catch (error) {
      console.error('market failed', error);
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'internal',
          message: 'Could not load the market.',
        },
        500
      );
    }
  });

  /** Reads a JSON body and the logged-in user, or answers with the error itself. */
  const authed = async (req: Request): Promise<{ user: { id: string; name: string }; body: Record<string, unknown>; postId: string | null } | ApiError> => {
    const ctx = await deps.getContext(req);
    if (!ctx.userId)
      return {
        status: 'error',
        code: 'unauthorized',
        message: 'Log in first.',
      };
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return {
        status: 'error',
        code: 'bad_request',
        message: 'Invalid request.',
      };
    }
    if (!body || typeof body !== 'object')
      return {
        status: 'error',
        code: 'bad_request',
        message: 'Invalid request.',
      };
    return {
      user: { id: ctx.userId, name: ctx.username ?? 'someone' },
      postId: ctx.postId,
      body: body as Record<string, unknown>,
    };
  };
  const errorStatus = (e: ApiError): 400 | 401 => (e.code === 'unauthorized' ? 401 : 400);

  api.post('/assets/jobs', async c => {
    const auth = await authed(c.req.raw);
    if ('status' in auth) return c.json(auth, errorStatus(auth));
    const job = await jobs.enqueue(auth.user, auth.body, auth.postId);
    c.header('Cache-Control', 'private, no-store');
    if (job.status === 'error') {
      const status = job.code === 'generation_failed' ? 502 : job.code === 'conflict' ? 409 : job.code === 'insufficient_gold' ? 402 : job.code === 'not_found' ? 404 : job.code === 'daily_used' || job.code === 'forbidden' ? 403 : 400;
      return c.json(job, status);
    }
    return c.json({ job }, job.status === 'ready' || job.status === 'failed' ? 200 : 202);
  });
  // The waiting line behind the bench: kept on the server so it keeps moving with the game closed, on any device.
  api.get('/assets/backlog', async c => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.userId) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in first.' }, 401);
    c.header('Cache-Control', 'private, no-store');
    return c.json(await jobs.backlog(ctx.userId));
  });
  api.post('/assets/backlog', async c => {
    const auth = await authed(c.req.raw);
    if ('status' in auth) return c.json(auth, errorStatus(auth));
    const saved = await jobs.saveBacklog(auth.user, auth.body, auth.postId);
    c.header('Cache-Control', 'private, no-store');
    return 'status' in saved ? c.json(saved, 400) : c.json(saved);
  });
  api.post('/assets/backlog/seen', async c => {
    const auth = await authed(c.req.raw);
    if ('status' in auth) return c.json(auth, errorStatus(auth));
    await jobs.acknowledge(auth.user.id, auth.body.ids);
    return c.json({ ok: true });
  });
  api.get('/assets/jobs/:id?', async c => {
    const ctx = await deps.getContext(c.req.raw);
    if (!ctx.userId) return c.json<ApiError>({ status: 'error', code: 'unauthorized', message: 'Log in first.' }, 401);
    const id = c.req.param('id');
    const job = await jobs.get(ctx.userId, id);
    c.header('Cache-Control', 'private, no-store');
    if (id && !job) return c.json<ApiError>({ status: 'error', code: 'not_found', message: 'Design job not found.' }, 404);
    return c.json({ job });
  });

  api.post('/assets/fit', async c => {
    const a = await authed(c.req.raw);
    if ('status' in a) return c.json<ApiError>(a, errorStatus(a));
    try {
      const result = await fitOwnedDesign(deps.kv, a.user.id, a.body);
      if (!result.ok) return c.json<ApiError>(serviceError(result), STATUS[result.code]);
      const hidden = await hiddenAmong(deps.kv, [result.asset.id], a.user.id);
      const [asset] = maskAssets([result.asset], hidden, a.user.id);
      return c.json<FitAssetResponse>({ asset });
    } catch (error) {
      console.error('fit design failed', error);
      return c.json<ApiError>({ status: 'error', code: 'internal', message: 'Could not fit this design.' }, 500);
    }
  });

  api.post('/assets/create', async (c) => {
    const a = await authed(c.req.raw);
    if ('status' in a) return c.json<ApiError>(a, errorStatus(a));
    try {
      const r = await createAsset(deps.kv, generator, payment, a.user, a.body, now(), deps.requireVisualReview);
      if (!r.ok) return c.json<ApiError>(serviceError(r), STATUS[r.code]);
      return c.json<CreateAssetResponse>({
        asset: r.asset,
        gold: { balance: r.gold, sandbox: payment.sandbox, ...(payment.packs ? { packs: payment.packs } : {}), freeDesignAt: await freeDesignAt(deps.kv, a.user.id, now()) },
        charged: r.charged,
      });
    } catch (error) {
      console.error('create failed', error);
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'internal',
          message: 'Could not create the asset.',
        },
        500
      );
    }
  });

  api.post('/market/list', async (c) => {
    const a = await authed(c.req.raw);
    if ('status' in a) return c.json<ApiError>(a, errorStatus(a));
    try {
      const r = await listAsset(deps.kv, a.user, a.body, now());
      if (!r.ok) return c.json<ApiError>(serviceError(r), STATUS[r.code]);
      return c.json<ListAssetResponse>({ listing: r.listing });
    } catch (error) {
      console.error('list failed', error);
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'internal',
          message: 'Could not list the asset.',
        },
        500
      );
    }
  });

  api.post('/market/unlist', async (c) => {
    const a = await authed(c.req.raw);
    if ('status' in a) return c.json<ApiError>(a, errorStatus(a));
    try {
      const r = await unlistAsset(deps.kv, a.user.id, a.body.listingId);
      if (!r.ok) return c.json<ApiError>(serviceError(r), STATUS[r.code]);
      return c.json({ ok: true });
    } catch (error) {
      console.error('unlist failed', error);
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'internal',
          message: 'Could not remove the listing.',
        },
        500
      );
    }
  });

  api.post('/market/buy', async (c) => {
    const a = await authed(c.req.raw);
    if ('status' in a) return c.json<ApiError>(a, errorStatus(a));
    try {
      const r = await buyListing(deps.kv, a.user.id, a.body.listingId, now(), a.body.expectedPrice);
      if (!r.ok) return c.json<ApiError>(serviceError(r), STATUS[r.code]);
      return c.json<BuyResponse>({
        asset: r.asset,
        wallet: { balance: r.balance },
        paid: r.paid,
      });
    } catch (error) {
      console.error('buy failed', error);
      return c.json<ApiError>(
        {
          status: 'error',
          code: 'internal',
          message: 'Could not complete the purchase.',
        },
        500
      );
    }
  });

  return api;
};
