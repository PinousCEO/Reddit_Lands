import type { DesignOffer, DesignSale, DesignSales, ListingDTO } from '../../shared/api/contracts';
import { isBuiltinAsset, registerAssets, type AssetDef } from '../../shared/assets/catalog';
import { ASSET_ID_PATTERN, CUSTOM_CATEGORIES, MARKET_RULES, canFitLegacyDesign, cleanLot, fitDesignToLot, makeCustomAsset, type CustomCategory } from '../../shared/assets/custom';
import { cleanPurpose, describesMuseum, guessPurpose, isMuseumDesign, type Purpose } from '../../shared/assets/purpose';
import { coastalSubject, coastalPurpose } from '../../shared/assets/coastalPurpose';
import { describesVenue, marineSubject, vesselFootprint } from '../../shared/assets/marine';
import { isWearableOrnament, ornamentSubject } from '../../shared/assets/ornament';
import { basicDesignLot, designGold, isStandaloneVending, pricedDesignFootprint } from '../../shared/economy/benchmarks';
import { canRemakeOrnament } from '../../shared/assets/ornamentCorrection';
import { loadBenchmarks } from './benchmarkService';
import type { KeyValueStore } from '../ports/kv';
import { DesignProviderError, type AssetGenerator, type DesignReview, type PaymentProvider } from '../ports/providers';
import { getOrCreateWallet, walletKey } from './walletService';
import { walletLock, withLock } from './lock';

/**
 * Player-made assets, who may use them, and the marketplace.
 *
 * Model: an asset is an immutable design. Its creator owns it. A marketplace
 * listing sells a permanent LICENSE to use the design (the buyer may place it
 * as often as they like, paying the normal build cost each time). The listing
 * stays open, so a popular design keeps earning for its creator.
 *
 * Storage (community scope): asset:{id}, asset:seq, owned:{userId},
 * created:{userId}, listing:{id}, listingFor:{assetId}, market:index.
 * TODO(Devvit): market:index and owned:* are JSON arrays; move them to sorted
 * sets / hashes as collections grow.
 */

type Listing = { id: string; assetId: string; sellerId: string; sellerName: string; price: number; createdAt: number; sales: number; open: boolean; recorded?: number; proceeds?: number; recent?: DesignSale[] };

const parseJson = <T>(raw: string | undefined, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};
const readJson = async <T>(kv: KeyValueStore, key: string, fallback: T): Promise<T> => parseJson(await kv.get(key), fallback);

const parseIds = (raw: string | undefined): string[] => {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
const readIds = async (kv: KeyValueStore, key: string): Promise<string[]> => parseIds(await kv.get(key));

const addId = async (kv: KeyValueStore, key: string, id: string): Promise<void> => {
  for (let attempt = 0; attempt < 12; attempt++) {
    const raw = await kv.get(key);
    const ids = parseIds(raw);
    if (ids.includes(id) || await kv.compareAndSet({ [key]: raw }, { [key]: JSON.stringify([...ids, id]) })) return;
  }
  throw new Error('Design collection is busy');
};

export const ownedAssetIds = (kv: KeyValueStore, userId: string): Promise<string[]> => readIds(kv, `owned:${userId}`);

/** The original and its sized editions share reports, even after either edition has sold. */
export const moderationDesignId = (id: string): string => id.replace(/^(gen:[a-z0-9]+):\d+x\d+$/, '$1');
const fittedEditionId = (original: AssetDef, size: [number, number]): string =>
  `${original.id}:${Math.min(size[0], original.footprint[0])}x${Math.min(size[1], original.footprint[1])}`;

/** An old order may already have sold licenses or been placed. Grant its creator a separate sized edition. */
export async function recoverFittedDesign(kv: KeyValueStore, userId: string, original: AssetDef, lot?: [number, number]): Promise<AssetDef> {
  if (!lot || (original.footprint[0] <= lot[0] && original.footprint[1] <= lot[1]) ||
      original.creatorId !== userId || !/^gen:[a-z0-9]{1,22}$/.test(original.id) || canRemakeOrnament(original, userId)) return original;
  const fitted = fitDesignToLot(original, lot);
  fitted.id = fittedEditionId(original, lot);
  fitted.fittedFrom = original.id;
  delete fitted.visualReview;
  const key = 'asset:' + fitted.id, ownedKey = 'owned:' + userId, createdKey = 'created:' + userId;
  for (let attempt = 0; attempt < 12; attempt++) {
    const [saved, owned, created] = await kv.getMany([key, ownedKey, createdKey]);
    if (saved) {
      const existing: AssetDef = JSON.parse(saved);
      registerAssets([existing]);
      return existing;
    }
    const committed = await kv.compareAndSet({ [key]: undefined, [ownedKey]: owned, [createdKey]: created }, {
      [key]: JSON.stringify(fitted), [ownedKey]: JSON.stringify([...parseIds(owned), fitted.id]),
      [createdKey]: JSON.stringify([...parseIds(created), fitted.id]),
    });
    if (committed) {
      registerAssets([fitted]);
      return fitted;
    }
  }
  throw new Error('Design collection is busy');
}

/** Older receipts were indexed only by request ID. Recover older inventory entries from the brief or the embedded model size. */
export async function recoverOwnedSizes(kv: KeyValueStore, userId: string, owned: string[], assets: AssetDef[]): Promise<void> {
  const known = new Set(owned);
  for (const asset of assets.slice()) {
    if (asset.requestedFootprint !== undefined || asset.creatorId !== userId || !known.has(asset.id) || moderationDesignId(asset.id) !== asset.id) continue;
    const size = pricedDesignFootprint(asset.prompt ?? '', asset.blueprint?.footprint ?? asset.recipe?.footprint);
    if (!size || (asset.footprint[0] <= size[0] && asset.footprint[1] <= size[1])) continue;
    if (known.has(fittedEditionId(asset, size))) continue;
    const fitted = await recoverFittedDesign(kv, userId, asset, size);
    if (!known.has(fitted.id)) {
      assets.push(fitted);
      owned.push(fitted.id);
      known.add(fitted.id);
    }
  }
}

/** Loads player-made assets and registers them so shared rules can resolve them. */
export const loadAssets = async (kv: KeyValueStore, ids: readonly string[], formerlyNonCommercial?: Set<string>): Promise<AssetDef[]> => {
  const out: AssetDef[] = [];
  const custom = [...new Set(ids)].filter(id => !isBuiltinAsset(id) && ASSET_ID_PATTERN.test(id));
  const stored = await kv.getMany(custom.map(id => `asset:${id}`));
  for (const [index, id] of custom.entries()) {
    let def = parseJson<AssetDef | null>(stored[index], null);
    if (!def || def.id !== id) continue;
    if (def.category === 'building' && def.blueprint && def.creatorId && def.prompt) {
      const catalog = await loadBenchmarks(kv);
      if (def.benchmarkVersion !== catalog.version && !marineSubject(def.prompt)) {
        // Asset definitions are immutable after creation, so this upgrade is idempotent.
        const upgraded = makeCustomAsset(id, 'building', def.blueprint, {
          prompt: def.prompt, name: def.name, creatorId: def.creatorId, creatorName: def.creatorName ?? '', footprint: def.footprint,
        }, catalog);
        def = { ...def, cost: upgraded.cost, footprint: upgraded.footprint, blueprint: upgraded.vending ? upgraded.blueprint : def.blueprint, benchmarkVersion: catalog.version, vending: upgraded.vending };
        await kv.set(`asset:${id}`, JSON.stringify(def));
      }
    }
    if (def.marine) {
      // Only the hull's strip of water is occupied. Older berths kept the whole rectangle that was marked.
      const footprint = vesselFootprint(def.marine, def.footprint);
      if (footprint[0] !== def.footprint[0] || footprint[1] !== def.footprint[1]) {
        def = { ...def, footprint };
        await kv.set(`asset:${id}`, JSON.stringify(def));
      }
      // "A ship-shaped resort" was once issued as a boat to look at. It is a resort moored at the shore:
      // read it as a place of business, with the ship it was given.
      if (def.creatorId && def.prompt && def.category !== 'building' && describesVenue(def.prompt)) def.category = 'building';
    }
    // Read old classifications as visitable venues without rewriting the source shape or its historic role.
    // Settlement needs the old role to know whether even a pre-existing license was dormant.
    if (isMuseumDesign(def) && (def.community || (def.recipe && (def.category === 'nature' || def.category === 'decor')))) {
      formerlyNonCommercial?.add(id);
      delete def.community;
      if (def.recipe && (def.category === 'nature' || def.category === 'decor')) def.category = 'landmark';
    }
    out.push(def);
  }
  registerAssets(out);
  return out;
};

export type ServiceError = { ok: false; code: 'conflict' | 'bad_request' | 'not_found' | 'insufficient_funds' | 'insufficient_gold' | 'daily_used' | 'forbidden' | 'generation_failed'; message: string };
const fail = (code: ServiceError['code'], message: string): ServiceError => ({ ok: false, code, message });

/** The browser supplies the desired size only. Author, inventory and original geometry come from storage. */
export async function fitOwnedDesign(kv: KeyValueStore, userId: string, input: Record<string, unknown>): Promise<{ ok: true; asset: AssetDef } | ServiceError> {
  const { assetId } = input;
  const size = cleanLot(input.footprint);
  if (typeof assetId !== 'string' || !ASSET_ID_PATTERN.test(assetId) || !size) return fail('bad_request', 'Choose a valid design and lot size.');
  const [[original], owned] = await Promise.all([loadAssets(kv, [assetId]), ownedAssetIds(kv, userId)]);
  if (!original || !owned.includes(assetId) || !canFitLegacyDesign(original, userId)) {
    return fail('forbidden', 'Only the creator can fit an older original design.');
  }
  const [w, d] = original.footprint;
  if (size[0] > w || size[1] > d || (size[0] === w && size[1] === d)) {
    return fail('bad_request', 'Choose a smaller size within the original footprint.');
  }
  return { ok: true, asset: await recoverFittedDesign(kv, userId, original, size) };
}

const DAY_MS = 86_400_000;
const passKey = (id: string) => `studio:daily:${id}`;
const nextDay = (now: number) => (Math.floor(now / DAY_MS) + 1) * DAY_MS;
type Pass = { day: number; until: number; request?: string };
const availableAt = (raw: string | undefined, now: number): number => {
  if (!raw) return 0;
  const pass = JSON.parse(raw) as Pass;
  return pass.day === Math.floor(now / DAY_MS) && pass.until > now ? pass.until : 0;
};
export const freeDesignAt = async (kv: KeyValueStore, id: string, now: number) =>
  availableAt(await kv.get(passKey(id)), now);

export type CreateResult = { ok: true; asset: AssetDef; gold: number; charged: number } | ServiceError;
export type DesignOrder = {
  prompt: string; category?: CustomCategory; name?: string; lot?: [number, number]; price: number; daily: boolean;
  correctedFrom?: string;
};
export type Designer = { id: string; name: string };
export type DesignInput = { prompt?: unknown; category?: unknown; name?: unknown; footprint?: unknown; daily?: unknown };

export const quoteDesign = async (kv: KeyValueStore, input: DesignInput, site?: [number, number]): Promise<DesignOrder | ServiceError> => {
  const asked = input.category;
  if (asked !== undefined && (typeof asked !== 'string' || !(CUSTOM_CATEGORIES as readonly string[]).includes(asked))) return fail('bad_request', 'Unknown category.');
  if (typeof input.prompt !== 'string' || !input.prompt.trim()) return fail('bad_request', 'Describe what you want to make.');
  const prompt = input.prompt.trim().slice(0, MARKET_RULES.maxPromptLength);
  const marked = cleanLot(input.footprint);
  if (input.footprint !== undefined && !marked) return fail('bad_request', 'Choose a footprint from 1 to 5 tiles on each side.');
  const lot = pricedDesignFootprint(prompt, marked, site);
  const daily = input.daily === true;
  if (daily && (!lot || !basicDesignLot(lot))) return fail('bad_request', 'Daily designs need a lot up to 3 by 3.');
  const price = daily ? 0 : designGold(prompt, lot, await loadBenchmarks(kv));
  return { prompt, lot, daily, price, ...(typeof asked === 'string' && { category: asked as CustomCategory }),
    ...(typeof input.name === 'string' && { name: input.name.slice(0, MARKET_RULES.maxNameLength) }) };
};

export const checkDesignFunds = async (kv: KeyValueStore, payment: PaymentProvider, userId: string, order: DesignOrder, now: number): Promise<ServiceError | undefined> => {
  if (order.daily && await freeDesignAt(kv, userId, now)) return fail('daily_used', 'Your daily design has already been claimed.');
  if (!order.daily && await payment.balance(userId) < order.price) return fail('insufficient_gold', 'Not enough Gold.');
};

/** Reuse the creator's stored description. Published and placed originals keep their identity and rules. */
export const quoteOrnamentCorrection = async (kv: KeyValueStore, userId: string, source: string): Promise<DesignOrder | ServiceError> => {
  const [assets, hidden] = await Promise.all([loadAssets(kv, [source]), kv.get('hidden:' + source)]);
  const original = assets[0];
  if (!original?.prompt || !canRemakeOrnament(original, userId) || hidden) return fail('forbidden', 'This design cannot be remade.');
  return { prompt: original.prompt, lot: [1, 1], price: 0, daily: false, correctedFrom: source };
};

export const designPurpose = async (generator: AssetGenerator, order: DesignOrder): Promise<Purpose> => {
  const { prompt, lot, category } = order;
  const ornament = ornamentSubject(prompt);
  if (ornament) return { category: ornament === 'item' ? 'decor' : 'building' };
  const marine = marineSubject(prompt);
  if (marine) {
    // The words settle the shape: a hull, lofted by the marine kit. What it is used as is the model's judgment,
    // never a keyword's: "a ship-shaped resort" is a place of business that floats, "a fishing boat" is a boat.
    // The keyword list stands in only when there is no model to ask.
    const judged = generator.isMock ? undefined : cleanPurpose(await generator.classify?.(prompt, lot).catch((error: unknown) => {
      console.error('purpose classification failed', error);
      return null;
    }));
    const venue = marine !== 'pier' && (judged ? judged.category === 'building' && !judged.community : describesVenue(prompt));
    return { category: venue ? 'building' : marine === 'boat' ? 'decor' : 'landmark' };
  }
  if (isStandaloneVending(prompt) || describesMuseum(prompt)) return { category: 'building' };
  if (category) {
    const coast = coastalSubject(prompt);
    if (coast) return coastalPurpose(coast);
    const guess = guessPurpose(prompt);
    return { category, ...(category === 'building' && guess.category === 'building' && guess.community ? { community: guess.community } : {}) };
  }
  const proposed = await generator.classify?.(prompt, lot).catch((error: unknown) => {
    console.error('purpose classification failed', error);
    return null;
  });
  return cleanPurpose(proposed) ?? guessPurpose(prompt);
};

export const generateDesign = async (
  kv: KeyValueStore, generator: AssetGenerator, user: Designer, order: DesignOrder,
  purpose: Purpose, correction?: string, previousCandidate?: AssetDef,
): Promise<AssetDef> => {
  const { prompt, lot, name } = order;
  // Receipts already classified on an older release can still be waiting for their generation stage.
  const wearable = isWearableOrnament(prompt);
  const { category, community } = wearable ? { category: 'decor' as const } : describesMuseum(prompt) ? { category: 'building' as const } : purpose;
  // The lot the player marked is the size, whatever kind of thing it is judged to be.
  const footprint: [number, number] | undefined = wearable ? [1, 1] : lot;
  const raw = await generator.generate(prompt, category, footprint, correction, previousCandidate);
  const id = `gen:${(await kv.incrBy('asset:seq', 1)).toString(36)}`;
  const asset = makeCustomAsset(id, category, raw, { prompt, creatorId: user.id, creatorName: user.name, name, footprint, community }, await loadBenchmarks(kv), !generator.isMock);
  if (purpose.coastalUse) {
    asset.onWater = true;
    asset.coastalUse = purpose.coastalUse;
    if (purpose.coastalUse !== 'lodging') asset.category = 'infrastructure';
  }
  return asset;
};

export const reviewUnavailable = 'The Studio visual reviewer is unavailable. No Gold or daily design was spent.';
export const reviewMismatch = (correction: string): string =>
  'The model needs another revision. No Gold or daily design was spent. ' + correction.trim().slice(0, 800);
export const canReview = (generator: AssetGenerator): boolean => !generator.isMock && typeof generator.review === 'function';

/** The attestation is server-written, and always refers to the same candidate passed to the reviewer. */
export const reviewDesign = async (generator: AssetGenerator, order: DesignOrder, asset: AssetDef): Promise<DesignReview> => {
  if (generator.isMock || !generator.review) throw new DesignProviderError(503, false, reviewUnavailable);
  const review = await generator.review(order.prompt, asset);
  if (review.matches) asset.visualReview = { model: generator.name };
  return review;
};

export const revisedPurpose = (order: DesignOrder, purpose: Purpose, category: CustomCategory): Purpose => {
  if (category === purpose.category || purpose.coastalUse || order.category || ornamentSubject(order.prompt) || marineSubject(order.prompt) || isStandaloneVending(order.prompt)) return purpose;
  return { category };
};

/**
 * What an issued design costs: the quote, or less when the piece came out smaller than the lot it was ordered for
 * (a decoration or a plant is fitted to its shape, a 2 × 5 order can become a 2 × 3 piece). Never more than quoted.
 * An order without a lot has its flat price.
 */
export const designCharge = async (kv: KeyValueStore, order: DesignOrder, asset: AssetDef): Promise<number> =>
  order.daily || order.price <= 0 ? 0 : !order.lot ? order.price
    : Math.min(order.price, designGold(order.prompt, asset.footprint, await loadBenchmarks(kv)));

/** Payment, ownership, the immutable design and an optional job receipt commit together. */
export const issueDesign = async (
  kv: KeyValueStore, payment: PaymentProvider, userId: string, order: DesignOrder, asset: AssetDef, now: number,
  job?: { key: string; running: string; completed: string },
): Promise<CreateResult> => {
  asset.requestedFootprint = order.lot ?? null;
  const charged = await designCharge(kv, order, asset);
  const ownKey = `owned:${userId}`, creationsKey = `created:${userId}`, assetKey = `asset:${asset.id}`, pass = passKey(userId);
  for (let attempt = 0; attempt < 12; attempt++) {
    const [lists, debit] = await Promise.all([kv.getMany([ownKey, creationsKey, pass]), payment.designDebit(userId, charged)]);
    const [owned, created, oldPass] = lists;
    if (!debit) return fail('insufficient_gold', 'Not enough Gold.');
    if (order.daily && availableAt(oldPass, now)) return fail('daily_used', 'Your daily design has already been claimed.');
    if (job && await kv.get(job.key) !== job.running) return fail('generation_failed', 'This worker no longer owns the design job.');
    const issued = await kv.compareAndSet({
      [ownKey]: owned, [creationsKey]: created, [assetKey]: undefined, ...debit.expected, ...(order.daily && { [pass]: oldPass }),
      ...(job && { [job.key]: job.running }),
    }, {
      [assetKey]: JSON.stringify(asset), [ownKey]: JSON.stringify([...parseIds(owned), asset.id]),
      [creationsKey]: JSON.stringify([...parseIds(created), asset.id]), ...debit.writes,
      ...(order.daily && { [pass]: JSON.stringify({ day: Math.floor(now / DAY_MS), until: nextDay(now) }) }),
      ...(job && { [job.key]: job.completed }),
    });
    if (issued) {
      registerAssets([asset]);
      return { ok: true, asset, gold: debit.balance, charged };
    }
  }
  throw new Error('Design collection is busy');
};

/** Synchronous compatibility route for existing clients and server tools. */
export const createAsset = async (
  kv: KeyValueStore, generator: AssetGenerator, payment: PaymentProvider, user: Designer, input: DesignInput, now = Date.now(), requireVisualReview = false,
): Promise<CreateResult> => {
  const order = await quoteDesign(kv, input);
  if ('ok' in order) return order;
  const unavailable = await checkDesignFunds(kv, payment, user.id, order, now);
  if (unavailable) return unavailable;
  try {
    const active = generator.resolve ? await generator.resolve() : generator;
    if ((requireVisualReview || !active.isMock) && !canReview(active)) return fail('generation_failed', reviewUnavailable);
    const purpose = await designPurpose(active, order);
    const asset = await generateDesign(kv, active, user, order, purpose);
    // Older synchronous callers share the approval gate. Automatic revision runs on the durable queue.
    if (!active.isMock) {
      const verdict = await reviewDesign(active, order, asset);
      if (!verdict.matches) return fail('generation_failed', reviewMismatch(verdict.correction));
    }
    return await issueDesign(kv, payment, user.id, order, asset, now);
  } catch (error) {
    console.error('asset generation failed', error);
    return fail('generation_failed', error instanceof DesignProviderError ? error.playerMessage : 'Could not create that design. You were not charged.');
  }
};

const toDto = (l: Listing, asset: AssetDef): ListingDTO => ({
  id: l.id,
  asset,
  sellerId: l.sellerId,
  sellerName: l.sellerName,
  price: l.price,
  createdAt: l.createdAt,
  sales: l.sales,
});

export const designOffer = async (kv: KeyValueStore, assetId: string): Promise<DesignOffer | null> => {
  if (!ASSET_ID_PATTERN.test(assetId) || isBuiltinAsset(assetId)) return null;
  const id = await kv.get(`listingFor:${assetId}`);
  if (!id) return null;
  const listing = await readJson<Listing | null>(kv, `listing:${id}`, null);
  if (!listing?.open || listing.assetId !== assetId) return null;
  return { id: listing.id, price: listing.price, sellerId: listing.sellerId };
};

export const getMarket = async (kv: KeyValueStore, viewer: string | null) => {
  const ids = await readIds(kv, 'market:index');
  const out: ListingDTO[] = [];
  const mySales: Record<string, DesignSales> = {};
  const rows = await kv.getMany(ids.map(id => `listing:${id}`));
  const open: Listing[] = [];
  for (const raw of rows) {
    const l = parseJson<Listing | null>(raw, null);
    if (!l) continue;
    if (l.sellerId === viewer && l.sales > 0) {
      mySales[l.assetId] = { total: l.sales, recorded: l.recorded ?? 0, proceeds: l.proceeds ?? 0, recent: l.recent ?? [] };
    }
    if (l.open) open.push(l);
  }
  const assets = new Map((await loadAssets(kv, open.map(l => l.assetId))).map(asset => [asset.id, asset]));
  for (const l of open) {
    const asset = assets.get(l.assetId);
    if (asset) out.push(toDto(l, asset));
  }
  return { listings: out.sort((a, b) => b.createdAt - a.createdAt), mySales };
};

export type ListResult = { ok: true; listing: ListingDTO } | ServiceError;

/** Only the creator may sell licenses to a design; one open listing per design. */
export const listAsset = async (kv: KeyValueStore, user: { id: string; name: string }, input: { assetId?: unknown; price?: unknown }, now: number): Promise<ListResult> => {
  if (typeof input.assetId !== 'string') return fail('bad_request', 'Missing asset.');
  const price = input.price;
  if (typeof price !== 'number' || !Number.isSafeInteger(price) || price < MARKET_RULES.minPrice || price > MARKET_RULES.maxPrice) {
    return fail('bad_request', `Price must be ${MARKET_RULES.minPrice}-${MARKET_RULES.maxPrice} Coins.`);
  }
  const [asset] = await loadAssets(kv, [input.assetId]);
  if (!asset) return fail('not_found', 'Asset not found.');
  if (asset.creatorId !== user.id) return fail('forbidden', 'Only the creator can sell this design.');
  return withLock(kv, `listingFor:${asset.id}`, async () => {
    const existingId = await kv.get(`listingFor:${asset.id}`);
    const existing = existingId ? await readJson<Listing | null>(kv, `listing:${existingId}`, null) : null;
    const listing: Listing = existing
      ? { ...existing, price, open: true }
      : { id: `l${(await kv.incrBy('listing:seq', 1)).toString(36)}`, assetId: asset.id, sellerId: user.id, sellerName: user.name, price, createdAt: now, sales: 0, open: true };
    await kv.set(`listing:${listing.id}`, JSON.stringify(listing));
    await kv.set(`listingFor:${asset.id}`, listing.id);
    await addId(kv, 'market:index', listing.id);
    return { ok: true, listing: toDto(listing, asset) };
  });
};

export const unlistAsset = async (kv: KeyValueStore, userId: string, listingId: unknown): Promise<{ ok: true } | ServiceError> => {
  if (typeof listingId !== 'string') return fail('bad_request', 'Missing listing.');
  const l = await readJson<Listing | null>(kv, `listing:${listingId}`, null);
  if (!l) return fail('not_found', 'Listing not found.');
  if (l.sellerId !== userId) return fail('forbidden', 'This is not your listing.');
  return withLock(kv, `listingFor:${l.assetId}`, async () => {
    const current = await readJson<Listing | null>(kv, `listing:${l.id}`, null);
    if (!current) return fail('not_found', 'Listing not found.');
    await kv.set(`listing:${l.id}`, JSON.stringify({ ...current, open: false }));
    return { ok: true };
  });
};

export type BuyResult = { ok: true; asset: AssetDef; balance: number; paid: number; sellerReceived: number } | ServiceError;

/**
 * Buys a license with Coins. The seller receives the price minus the market
 * fee (the fee leaves the economy). Self-purchase and double purchase are refused.
 */
export const buyListing = async (kv: KeyValueStore, buyerId: string, listingId: unknown, now: number, expectedPrice?: unknown): Promise<BuyResult> => {
  if (typeof listingId !== 'string') return fail('bad_request', 'Missing listing.');
  const l = await readJson<Listing | null>(kv, `listing:${listingId}`, null);
  if (!l || !l.open) return fail('not_found', 'This listing is no longer available.');
  if (l.sellerId === buyerId) return fail('forbidden', 'You cannot buy your own design.');
  const [asset] = await loadAssets(kv, [l.assetId]);
  if (!asset) return fail('not_found', 'Asset not found.');
  const listingKey = `listing:${listingId}`, ownedKey = `owned:${buyerId}`;
  const buyerKey = walletKey(buyerId), sellerKey = walletKey(l.sellerId);
  const settle = async (): Promise<BuyResult> => {
    const raw = await kv.get(listingKey);
    const listing: Listing | undefined = raw && JSON.parse(raw);
    if (!listing?.open) return fail('not_found', 'This listing is no longer available.');
    const { price } = listing;
    if (expectedPrice !== undefined && expectedPrice !== price) return fail('conflict', 'The price changed. Review the new price.');
    const [buyer, seller] = await Promise.all([getOrCreateWallet(kv, buyerId), getOrCreateWallet(kv, l.sellerId)]);
    const fee = Math.ceil(price * MARKET_RULES.feePercent / 100);
    const received = price - fee;
    for (let attempt = 0; attempt < 12; attempt++) {
      const owned = await kv.get(ownedKey);
      const ids = parseIds(owned);
      if (ids.includes(asset.id)) return fail('forbidden', 'You already own this design.');
      if (buyer.balance < price) return fail('insufficient_funds', 'Not enough Coins.');
      if (!Number.isSafeInteger(seller.balance + received)) return fail('bad_request', 'The seller cannot receive this amount.');
      const balance = buyer.balance - price;
      const updated: Listing = { ...listing, sales: listing.sales + 1, recorded: (listing.recorded ?? 0) + 1,
        proceeds: (listing.proceeds ?? 0) + received, recent: [{ at: now, price, fee, received }, ...(listing.recent ?? [])].slice(0, 20) };
      const paid = await kv.compareAndSet({
        [listingKey]: raw, [ownedKey]: owned, [buyerKey]: JSON.stringify(buyer), [sellerKey]: JSON.stringify(seller),
      }, {
        [listingKey]: JSON.stringify(updated), [ownedKey]: JSON.stringify([...ids, asset.id]),
        [buyerKey]: JSON.stringify({ balance }), [sellerKey]: JSON.stringify({ balance: seller.balance + received }),
      });
      if (paid) return { ok: true, asset, balance, paid: price, sellerReceived: received };
    }
    throw new Error('Design purchase is busy');
  };
  const [first, second] = [buyerId, l.sellerId].sort();
  return withLock(kv, `listingFor:${asset.id}`, () =>
    withLock(kv, walletLock(first), () => withLock(kv, walletLock(second), settle)));
};
