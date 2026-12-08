import type { BusinessDTO, IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset, isBuiltinAsset } from '../../shared/assets/catalog';
import { isMuseumDesign } from '../../shared/assets/purpose';
import {
  RULES_VERSION,
  LOCATION,
  locationPercent,
  FACILITY_KINDS,
  MAX_FACILITY_UNITS,
  cleanFacilities,
  mockInterpreter,
  compileBusiness,
  STAFF,
  STOCK,
  batchCost,
  batchUnits,
  levelOf,
  staffOf,
  upgradeCost,
  maxFloorsFor,
  withFloors,
  planFloor,
  OFFER_KINDS,
  OFFER_RULES,
  type OfferKind,
  usableAreaOf,
  usedAreaOf,
  type BusinessSnapshot,
  type FacilityCounts,
  type FacilityKind,
  type Interpreter,
  type ValidationReport,
} from '../../shared/validation/business';
import { BENCHMARKS, type Benchmarks } from '../../shared/economy/benchmarks';
import { loadBenchmarks } from './benchmarkService';
import { rectOf } from '../../shared/world/editor';
import { businessOwnerId, canOperateBusiness } from '../../shared/world/land';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import { Terrain, decodeGrid, getTile } from '../../shared/world/terrain';
import type { KeyValueStore } from '../ports/kv';
import { loadAssets, type ServiceError } from './marketService';
import { getOrCreateIsland, islandKey } from './islandService';
import { islandLock, walletLock, withLock } from './lock';
import { settleIsland } from './ecoService';
import { getOrCreateWallet, walletKey } from './walletService';

/**
 * Businesses (post scope): which facilities a building has, what its operator
 * says it does, and the license the Business Compiler issued for it.
 * Storage: biz:{postId}:{objectId}.
 */

type BusinessRecord = {
  objectId: string;
  operatorId: string;
  operatorName: string;
  description: string;
  facilities: FacilityCounts;
  /** Last interpreter output, kept so facility changes can be re-judged without calling the interpreter again. */
  proposal: unknown;
  interpreter: string;
  report: ValidationReport;
  /** When it first got a license to sell something (drives the "new place" curiosity). */
  openedAt?: number;
  /** Renovation level (1..3) and hired staff (0..3). */
  level?: number;
  staff?: number;
  /** Units bought ahead, per offer id. */
  stock?: Record<string, number>;
  /** The floor was laid out with museum entry. Preserve any subsequent change to its facilities. */
  museumEntryPlanned?: true;
};

export const businessRecordKey = (postId: string, objectId: string): string => `biz:${postId}:${objectId}`;

/** The offers of a stored proposal that the rules know, in the order they were asked for. */
const wantedOf = (proposal: unknown): { name: string; kind: OfferKind }[] => {
  const offers = (proposal as { offers?: unknown } | null)?.offers;
  return (Array.isArray(offers) ? offers : [])
    .filter((o): o is { name?: unknown; kind: OfferKind } => !!o && typeof o === 'object' && OFFER_KINDS.includes((o as { kind?: unknown }).kind as OfferKind))
    .map((o) => ({ name: String(o.name ?? ''), kind: o.kind }));
};
const fail = (code: ServiceError['code'], message: string): ServiceError => ({ ok: false, code, message });
const grownOf = (r: BusinessRecord | null | undefined): Pick<BusinessRecord, 'level' | 'staff' | 'stock' | 'museumEntryPlanned'> => ({ ...(r?.level ? { level: r.level } : {}), ...(r?.staff ? { staff: r.staff } : {}), ...(r?.stock ? { stock: r.stock } : {}), ...(r?.museumEntryPlanned && { museumEntryPlanned: true }) });
const stockLeft = (r: { stock?: Record<string, number> } | null | undefined, offerId: string): number => {
  const n = r?.stock?.[offerId];
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0;
};

export const parseBusinessRecord = (raw: string | undefined, objectId: string): BusinessRecord | null => {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as BusinessRecord;
    return r && r.objectId === objectId ? { ...r, facilities: cleanFacilities(r.facilities) } : null;
  } catch {
    return null;
  }
};

/** Facts about the building and its surroundings, measured from the stored island. */
export const snapshotFor = (island: IslandDTO, object: PlacedObject, facilities: FacilityCounts, grown?: { level?: number; staff?: number } | null, benchmarks = BENCHMARKS): BusinessSnapshot | null => {
  const base = getBuiltinAsset(object.assetId);
  if (!base) return null;
  // A building that was built up is measured as it stands: more storeys, more floor, taller.
  const floors = Math.min(maxFloorsFor(base), Math.max(1, object.floors ?? 1));
  const asset = withFloors(base, floors);
  const grid = decodeGrid(island.grid);
  const r = rectOf(object, asset);
  let roadAccess = false;
  for (let y = r.y0 - 1; y <= r.y0 + r.d && !roadAccess; y++)
    for (let x = r.x0 - 1; x <= r.x0 + r.w; x++)
      if (getTile(grid, x, y) === Terrain.Road) {
        roadAccess = true;
        break;
      }
  let surroundingsValue = 0;
  let nearbyAttractions = 0;
  let nearestLandmark: BusinessSnapshot['nearestLandmark'];
  for (const o of island.objects) {
    if (o.id === object.id) continue;
    const def = getBuiltinAsset(o.assetId);
    if (!def) continue;
    const d = Math.hypot(o.x - object.x, o.z - object.z);
    if (d <= 4 && (def.category === 'decor' || def.category === 'nature')) surroundingsValue += def.cost + 30;
    if (d <= 6 && def.category === 'landmark') nearbyAttractions++;
    if (def.category === 'landmark' && !def.hidden && d <= LOCATION.landmarkReach && (!nearestLandmark || d < nearestLandmark.distance)) nearestLandmark = { name: def.name, distance: d };
  }
  return { asset, benchmarks, facilities, roadAccess, surroundingsValue, nearbyAttractions, ...(nearestLandmark ? { nearestLandmark } : {}), level: floors, staff: grown?.staff ?? 0 };
};

const toDto = ({ island, object }: Found, snapshot: BusinessSnapshot, record: BusinessRecord | null, userId: string | null): BusinessDTO => {
  const owner = businessOwnerId(object, record?.operatorId, island.claims ?? []);
  return {
    objectId: object.id,
    assetId: object.assetId,
    operatorId: owner ?? null,
    operatorName: record && record.operatorId === owner ? record.operatorName : object.ownerName ?? null,
    description: record?.description ?? '',
    facilities: record?.facilities ?? {},
    usableArea: usableAreaOf(snapshot.asset),
    usedArea: usedAreaOf(record?.facilities ?? {}),
    // Without a license yet, show what the place is worth as a pure landmark.
    report: record?.report ?? compileBusiness(snapshot, { label: snapshot.asset.name, offers: [] }, 'none'),
    licensed: record !== null && record.description.length > 0,
    canOperate: canOperateBusiness(object, owner, userId),
    level: levelOf(snapshot),
    maxLevel: maxFloorsFor(getBuiltinAsset(object.assetId) ?? snapshot.asset),
    staff: staffOf(record ?? {}),
    nextLevelCost: levelOf(snapshot) < maxFloorsFor(getBuiltinAsset(object.assetId) ?? snapshot.asset) ? upgradeCost(getBuiltinAsset(object.assetId) ?? snapshot.asset, levelOf(snapshot) + 1) : null,
    staffWage: STAFF.wage,
    maxStaff: STAFF.max,
    stock: (record?.report.approved ?? []).map((o) => {
      const left = stockLeft(record, o.id);
      const units = batchUnits(o.scale ?? 1);
      const full = left + units > units * STOCK.maxBatches;
      return { offerId: o.id, left, batchUnits: units, batchCost: o.unitCost <= 0 || o.price <= 0 || full ? null : batchCost(o.unitCost, o.scale ?? 1) };
    }),
    stockDiscountPercent: STOCK.discountPercent,
  };
};

type Found = { benchmarks: Benchmarks; island: IslandDTO; object: PlacedObject; record: BusinessRecord | null; raw: string | undefined; formerlyNonCommercial: boolean };

/** Machines dispense packaged drinks even if the interpreter called them cafe drinks.
 * Apply the correction before both floor planning and licensing. */
const machineProposal = (asset: BusinessSnapshot['asset'], raw: unknown): unknown => {
  if (!asset.vending || !raw || typeof raw !== 'object' || !('offers' in raw) || !Array.isArray(raw.offers)) return raw;
  return { ...raw, offers: raw.offers.map((offer: unknown) => {
    if (!offer || typeof offer !== 'object' || !('kind' in offer)) return offer;
    const cannedDrink = 'name' in offer && typeof offer.name === 'string' && /^(?:coke|cola|soda|coca.?cola|콜라|코카콜라)$/iu.test(offer.name);
    if (offer.kind === 'drink' || cannedDrink) return { ...offer, kind: 'beverage' };
    return offer;
  }) };
};

/** Entry is part of a museum. Preserve a named ticket or other goods the operator already offers. */
const museumProposal = (asset: BusinessSnapshot['asset'], raw: unknown): unknown => {
  if (!isMuseumDesign(asset)) return raw;
  const proposed = raw && typeof raw === 'object' ? raw : {};
  const offers: unknown[] = 'offers' in proposed && Array.isArray(proposed.offers) ? proposed.offers : [];
  const ticket = offers.find(o => o && typeof o === 'object' && 'kind' in o && OFFER_KINDS.includes(o.kind as OfferKind) && OFFER_RULES[o.kind as OfferKind].mode === 'admission');
  const label = 'label' in proposed && typeof proposed.label === 'string' && proposed.label && proposed.label.toLowerCase() !== 'landmark' ? proposed.label : asset.name;
  return { label, offers: [ticket ?? { name: 'Museum admission', kind: 'exhibition' }, ...offers.filter(o => o !== ticket)] };
};

/** Old rules could skip the museum entirely. A deliberately changed floor is left as its operator set it. */
export const needsMuseumAdmission = (asset: BusinessSnapshot['asset'], record: BusinessRecord | null | undefined, formerlyNonCommercial: boolean): boolean =>
  isMuseumDesign(asset) && !record?.museumEntryPlanned && (formerlyNonCommercial || !record?.report.approved.some(o => o.mode === 'admission'));

/** The founding homes: people live in them, nobody runs them as a shop. */
const HOMES = new Set(['builtin:cottage', 'builtin:townhouse']);

/**
 * What a building is for, in words the interpreter reads, without asking its owner: the description a Studio design
 * was made from, or a catalog building's own name ("Seaside Cafe", "Bakery", "Market Stall"). Homes, schools and other
 * community buildings, and landmarks, are not shops and have none.
 */
export const openingDescription = (asset: BusinessSnapshot['asset']): string | null => {
  if (asset.community || (asset.category !== 'building' && asset.category !== 'landmark')) return null;
  if (asset.creatorId) return asset.prompt || null;
  return isBuiltinAsset(asset.id) && asset.category === 'building' && !HOMES.has(asset.id) ? asset.name : null;
};

/**
 * A building is a place of business from the day it stands: the game infers what it does and opens it, nobody has
 * to describe it first. Saving opens it, but that one attempt can fail or be skipped (the model was unreachable, the
 * design was issued under an older classification, a catalog building bought before this rule). Settlement therefore
 * opens any that still has no license at all. Something its owner has set up, even as a plain landmark, has a license
 * and is left alone.
 */
export const needsOpening = (asset: BusinessSnapshot['asset'], record: BusinessRecord | null | undefined, formerlyNonCommercial: boolean): boolean =>
  needsMuseumAdmission(asset, record, formerlyNonCommercial) || misnamed(asset, record) ||
  (!record && asset.category === 'building' && !!openingDescription(asset));

/** For a few hours the keyword rules named what a place sells after its shape ("모양 리조트" for a ship-shaped
 * resort). Such a license is issued once more, under the design's name. Staff and stock are kept; the renamed offer starts at its usual price. */
const misnamed = (asset: BusinessSnapshot['asset'], record: BusinessRecord | null | undefined): boolean =>
  !!record && record.interpreter === mockInterpreter.name && !!asset.prompt && record.description === asset.prompt &&
  record.report.approved.some(o => /^(?:모양의?|형태의?|shaped|themed)\s/iu.test(o.name));

/** Read old licenses under today's tariff, preserving the owner's valid prices.
 * A read never writes over a concurrent operator action. The next operator edit
 * stores the new edition together with the change. */
const licensedRecord = async (kv: KeyValueStore, island: IslandDTO, object: PlacedObject, raw: string | undefined): Promise<BusinessRecord | null> => {
  const record = parseBusinessRecord(raw, object.id);
  if (!record) return record;
  const snapshot = snapshotFor(island, object, record.facilities, record, await loadBenchmarks(kv));
  if (!snapshot) return record;
  // Prices follow the place: a landmark built next door, or a row of trees planted, is in tomorrow's prices
  // without the owner doing anything.
  const moved = locationPercent(snapshot).bonus !== (record.report.location?.bonus ?? 0);
  if (record.report.rulesVersion === RULES_VERSION && !moved) return record;
  let saved = record.proposal ?? { label: record.report.label, offers: record.report.approved };
  // An old keyword license could sell "Coffee Shop" as merchandise solely because the description contained "shop".
  if (record.interpreter === mockInterpreter.name && record.description && saved && typeof saved === 'object' &&
    'offers' in saved && Array.isArray(saved.offers) && saved.offers.some(o => o?.kind === 'goods') && saved.offers.some(o => o?.kind !== 'goods')) {
    const current = await mockInterpreter.interpret(record.description, snapshot);
    if (!wantedOf(current).some(o => o.kind === 'goods')) saved = { ...saved, offers: saved.offers.filter(o => o?.kind !== 'goods') };
  }
  const proposal = machineProposal(snapshot.asset, saved);
  const facilities = snapshot.asset.vending
    ? planFloor({ ...snapshot, facilities: {} }, wantedOf(proposal)).facilities : record.facilities;
  const report = compileBusiness({ ...snapshot, facilities }, proposal, record.interpreter, record.report.approved);
  // An owner's price keeps its place between the cheapest and the dearest the license allows.
  for (const offer of report.approved) {
    const before = record.report.approved.find(o => o.id === offer.id);
    if (!before || before.price === 0) continue;
    const span = Math.max(1, before.priceRange[1] - before.priceRange[0]);
    const share = Math.min(1, Math.max(0, (before.price - before.priceRange[0]) / span));
    offer.price = Math.round(offer.priceRange[0] + share * (offer.priceRange[1] - offer.priceRange[0]));
  }
  return { ...record, facilities, proposal, report };
};

export const readLicenses = async (kv: KeyValueStore, island: IslandDTO, objects: PlacedObject[]) => {
  const raw = await kv.getMany(objects.map(o => businessRecordKey(island.id, o.id)));
  const records = await Promise.all(objects.map((o, i) => licensedRecord(kv, island, o, raw[i])));
  return new Map(objects.map((o, i) => [o.id, records[i]]));
};

const find = async (kv: KeyValueStore, island: IslandDTO, objectId: unknown): Promise<Found | ServiceError> => {
  if (typeof objectId !== 'string') return fail('bad_request', 'Missing building.');
  const object = island.objects.find((o) => o.id === objectId);
  if (!object) return fail('not_found', 'That building is no longer there.');
  const formerlyNonCommercial = new Set<string>();
  await loadAssets(kv, [object.assetId], formerlyNonCommercial);
  // A home, school, clinic or hall is not a place of business: any license it was once given no longer counts.
  const raw = getBuiltinAsset(object.assetId)?.community ? undefined : await kv.get(businessRecordKey(island.id, object.id));
  const record = await licensedRecord(kv, island, object, raw);
  return { island, object, benchmarks: await loadBenchmarks(kv), record, raw, formerlyNonCommercial: formerlyNonCommercial.has(object.assetId) };
};

const NOT_A_BUSINESS = 'This place serves the people who live around it. It brings residents and cannot sell anything.';

/** Called under the island lock after all trade through now has settled at its former prices. */
export async function openMuseumAdmission(kv: KeyValueStore, island: IslandDTO, object: PlacedObject, now: number): Promise<void> {
  const f = await find(kv, island, object.id);
  if ('ok' in f) return;
  const record = f.record;
  const snapshot = snapshotFor(island, object, {}, record, f.benchmarks);
  if (!snapshot || !needsOpening(snapshot.asset, record, f.formerlyNonCommercial)) return;
  const ownerId = businessOwnerId(object, record?.operatorId, island.claims ?? []);
  if (!ownerId) return;
  const museum = isMuseumDesign(snapshot.asset);
  // Without a license the description the design was made from (or a catalog building's name) says what it sells,
  // read by the keyword rules.
  const inferred = openingDescription(snapshot.asset);
  const described = (record && !misnamed(snapshot.asset, record)) || !inferred ? null : machineProposal(snapshot.asset, await mockInterpreter.interpret(inferred, snapshot));
  // It is known by the name its design was given, not by the kind of thing it sells.
  const named = described && typeof described === 'object' ? { ...described, label: snapshot.asset.name } : described;
  const proposal = museumProposal(snapshot.asset, named ?? record?.proposal ?? { label: record?.report.label, offers: record?.report.approved ?? [] });
  const facilities = cleanFacilities(planFloor(snapshot, wantedOf(proposal)).facilities);
  const interpreter = record?.interpreter ?? (museum ? 'museum admission' : mockInterpreter.name);
  const report = compileBusiness({ ...snapshot, facilities }, proposal, interpreter, record?.report.approved);
  await store(kv, island.id, {
    ...record, objectId: object.id, operatorId: ownerId, operatorName: record?.operatorId === ownerId ? record.operatorName
      : object.ownerName ?? island.claims?.find(claim => claim.owner === ownerId)?.ownerName ?? ownerId,
    description: record?.description || inferred || snapshot.asset.name,
    proposal, facilities, interpreter, report, ...(museum ? { museumEntryPlanned: true as const } : {}),
    ...(report.approved.length && record?.openedAt === undefined ? { openedAt: now } : {}),
  });
}

export type BusinessResult = { ok: true; business: BusinessDTO; balance?: number } | ServiceError;

export const getBusiness = async (kv: KeyValueStore, island: IslandDTO, objectId: unknown, userId: string, now = Date.now()): Promise<BusinessResult> => {
  let f = await find(kv, island, objectId);
  if ('ok' in f) return f;
  if (!mayOperate(f, userId)) return fail('forbidden', 'Only the operator can open the business management panel.');
  const asset = getBuiltinAsset(f.object.assetId);
  if (asset && needsOpening(asset, f.record, f.formerlyNonCommercial)) {
    f = await withLock(kv, islandLock(island.id), async () => {
      const current = await getOrCreateIsland(kv, island.id, now);
      await settleIsland(kv, current, now);
      return find(kv, current, objectId);
    });
    if ('ok' in f) return f;
    if (!mayOperate(f, userId)) return fail('forbidden', 'This building changed hands.');
  }
  const snapshot = snapshotFor(f.island, f.object, f.record?.facilities ?? {}, f.record, f.benchmarks);
  if (!snapshot) return fail('not_found', 'Unknown asset.');
  return { ok: true, business: toDto(f, snapshot, f.record, userId) };
};

const mayOperate = ({ island, object, record }: Found, userId: string): boolean =>
  canOperateBusiness(object, businessOwnerId(object, record?.operatorId, island.claims ?? []), userId);

const store = async (kv: KeyValueStore, postId: string, record: BusinessRecord): Promise<void> => {
  await kv.set(businessRecordKey(postId, record.objectId), JSON.stringify(record));
};

const payForChange = async (kv: KeyValueStore, found: Found, userId: string, cost: number, record: BusinessRecord, raisedIsland?: IslandDTO) =>
  withLock(kv, walletLock(userId), async () => {
    const wallet = await getOrCreateWallet(kv, userId);
    if (wallet.balance < cost) return null;
    const balance = wallet.balance - cost;
    const business = businessRecordKey(found.island.id, record.objectId);
    const purse = walletKey(userId);
    const expected = { [business]: found.raw, [purse]: JSON.stringify(wallet) };
    const writes = { [business]: JSON.stringify(record), [purse]: JSON.stringify({ balance }) };
    if (raisedIsland) {
      const state = islandKey(found.island.id);
      expected[state] = JSON.stringify(found.island);
      writes[state] = JSON.stringify(raisedIsland);
    }
    if (!await kv.compareAndSet(expected, writes)) throw new Error('Business changed during purchase');
    return balance;
  });

/** Puts in (+1) or takes out (-1) one facility unit. It takes floor, never Coins. */
export const changeFacility = async (
  kv: KeyValueStore,
  island: IslandDTO,
  user: { id: string; name: string },
  input: { objectId?: unknown; kind?: unknown; delta?: unknown }
): Promise<BusinessResult> => {
  const f = await find(kv, island, input.objectId);
  if ('ok' in f) return f;
  if (!mayOperate(f, user.id)) return fail('forbidden', 'This is not your building.');
  if (typeof input.kind !== 'string' || !FACILITY_KINDS.includes(input.kind as FacilityKind)) return fail('bad_request', 'Unknown facility.');
  if (input.delta !== 1 && input.delta !== -1) return fail('bad_request', 'Invalid change.');
  const kind = input.kind as FacilityKind;
  const facilities = { ...(f.record?.facilities ?? {}) };
  const have = facilities[kind] ?? 0;
  const next = have + input.delta;
  if (next < 0 || next > MAX_FACILITY_UNITS) return fail('bad_request', 'Out of range.');
  if (next === 0) delete facilities[kind];
  else facilities[kind] = next;
  const snapshot = snapshotFor(island, f.object, facilities, f.record, f.benchmarks);
  if (!snapshot) return fail('not_found', 'Unknown asset.');
  if (usableAreaOf(snapshot.asset) <= 0) return fail('forbidden', 'Only buildings have room for facilities.');
  if (input.delta === 1 && usedAreaOf(facilities) > usableAreaOf(snapshot.asset) + 1e-6) return fail('forbidden', 'There is no floor space left for that.');
  const record: BusinessRecord = {
    objectId: f.object.id,
    operatorId: user.id,
    operatorName: user.name,
    ...(f.record?.openedAt !== undefined ? { openedAt: f.record.openedAt } : {}),
    ...grownOf(f.record),
    description: f.record?.description ?? '',
    facilities,
    proposal: f.record?.proposal ?? { label: snapshot.asset.name, offers: [] },
    interpreter: f.record?.interpreter ?? 'none',
    // Facilities changed, so the license is re-judged from the stored proposal.
    report: compileBusiness(snapshot, f.record?.proposal ?? { label: snapshot.asset.name, offers: [] }, f.record?.interpreter ?? 'none', f.record?.report.approved),
  };
  await store(kv, island.id, record);
  return { ok: true, business: toDto(f, snapshot, record, user.id) };
};

/**
 * Installs the arrangement the rules worked out for what the operator asked
 * for. The plan is recomputed here from the stored proposal (the client sends
 * no numbers); only missing units are added. Nothing is charged.
 */
export const applyPlan = async (kv: KeyValueStore, island: IslandDTO, user: { id: string; name: string }, input: { objectId?: unknown }, now = Date.now()): Promise<BusinessResult> => {
  const f = await find(kv, island, input.objectId);
  if ('ok' in f) return f;
  if (!mayOperate(f, user.id)) return fail('forbidden', 'This is not your building.');
  if (!f.record) return fail('not_found', 'Describe what this place offers first.');
  const before = snapshotFor(island, f.object, f.record.facilities, f.record, f.benchmarks);
  if (!before) return fail('not_found', 'Unknown asset.');
  if (usableAreaOf(before.asset) <= 0) return fail('forbidden', 'Only buildings have room for facilities.');
  const wanted = wantedOf(f.record.proposal);
  const plan = planFloor(before, wanted);
  const facilities = cleanFacilities(plan.facilities);
  const snapshot = snapshotFor(island, f.object, facilities, f.record, f.benchmarks);
  if (!snapshot) return fail('not_found', 'Unknown asset.');
  const record: BusinessRecord = { ...f.record, operatorId: user.id, operatorName: user.name, facilities, report: compileBusiness(snapshot, f.record.proposal, f.record.interpreter, f.record.report.approved) };
  if (record.openedAt === undefined && record.report.approved.length > 0) record.openedAt = now;
  await store(kv, island.id, record);
  return { ok: true, business: toDto(f, snapshot, record, user.id) };
};

/**
 * The whole setup in one step: the description is read, the floor is laid out
 * for it by the rules, and the license is issued. Free.
 */
export const validateBusiness = async (
  kv: KeyValueStore,
  interpreter: Interpreter,
  island: IslandDTO,
  user: { id: string; name: string },
  input: { objectId?: unknown; description?: unknown },
  clock = Date.now
): Promise<BusinessResult> => {
  const f = await find(kv, island, input.objectId);
  if ('ok' in f) return f;
  if (getBuiltinAsset(f.object.assetId)?.community) return fail('forbidden', NOT_A_BUSINESS);
  if (!mayOperate(f, user.id)) return fail('forbidden', 'This is not your building.');
  if (typeof input.description !== 'string' || input.description.trim().length < 2) return fail('bad_request', 'Describe what this place offers.');
  const description = input.description.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 600);
  // Start from an empty floor: the layout always follows what the place says it is now.
  const empty = snapshotFor(island, f.object, {}, f.record, f.benchmarks);
  if (!empty) return fail('not_found', 'Unknown asset.');
  let proposal: unknown;
  let interpreterName = interpreter.name;
  try {
    proposal = museumProposal(empty.asset, machineProposal(empty.asset, await interpreter.interpret(description, empty)));
  } catch (error) {
    console.error('interpreter failed', error);
    if (!isMuseumDesign(empty.asset) || description !== empty.asset.prompt || f.record?.report.approved.length)
      return fail('generation_failed', 'The review could not be completed. Try again.');
    interpreterName = mockInterpreter.name;
    proposal = museumProposal(empty.asset, await mockInterpreter.interpret(description, empty));
  }
  // While the model was interpreting, the parcel could have been sold or another floor added.
  return withLock(kv, islandLock(island.id), async () => {
    const now = clock();
    const current = await getOrCreateIsland(kv, island.id, now);
    await settleIsland(kv, current, now);
    const fresh = await find(kv, current, f.object.id);
    if ('ok' in fresh) return fresh;
    if (!mayOperate(fresh, user.id) || fresh.object.assetId !== f.object.assetId) return fail('forbidden', 'This building changed during review.');
    const emptyFloor = snapshotFor(current, fresh.object, {}, fresh.record, fresh.benchmarks);
    if (!emptyFloor) return fail('not_found', 'Unknown asset.');
    const facilities = usableAreaOf(emptyFloor.asset) > 0 ? cleanFacilities(planFloor(emptyFloor, wantedOf(proposal)).facilities) : {};
    const snapshot = { ...emptyFloor, facilities };
    const record: BusinessRecord = {
      objectId: fresh.object.id, operatorId: user.id, operatorName: user.name,
      description, facilities, proposal, interpreter: interpreterName,
      report: compileBusiness(snapshot, proposal, interpreterName, fresh.record?.report.approved),
      ...(isMuseumDesign(snapshot.asset) ? { museumEntryPlanned: true as const } : {}),
      ...grownOf(fresh.record),
    };
    if (fresh.record?.openedAt !== undefined) record.openedAt = fresh.record.openedAt;
    else if (record.report.approved.length > 0) record.openedAt = now;
    await store(kv, island.id, record);
    return { ok: true, business: toDto(fresh, snapshot, record, user.id) };
  });
};

/** Sets the price of an approved offer. Always clamped into the licensed range. */
export const setOfferPrice = async (
  kv: KeyValueStore,
  island: IslandDTO,
  userId: string,
  input: { objectId?: unknown; offerId?: unknown; price?: unknown }
): Promise<BusinessResult> => {
  const f = await find(kv, island, input.objectId);
  if ('ok' in f) return f;
  if (!mayOperate(f, userId)) return fail('forbidden', 'This is not your building.');
  if (!f.record) return fail('not_found', 'This building has no license yet.');
  if (typeof input.price !== 'number' || !Number.isFinite(input.price)) return fail('bad_request', 'Invalid price.');
  const offer = f.record.report.approved.find((o) => o.id === input.offerId);
  if (!offer) return fail('not_found', 'That offer is not licensed.');
  const price = Math.min(offer.priceRange[1], Math.max(offer.priceRange[0], Math.round(input.price)));
  const record: BusinessRecord = {
    ...f.record,
    report: { ...f.record.report, approved: f.record.report.approved.map((o) => (o.id === offer.id ? { ...o, price } : o)) },
  };
  await store(kv, island.id, record);
  const snapshot = snapshotFor(island, f.object, record.facilities, record, f.benchmarks);
  if (!snapshot) return fail('not_found', 'Unknown asset.');
  return { ok: true, business: toDto(f, snapshot, record, userId) };
};

/**
 * Adds a storey. Paid once, in Coins. The building keeps its land and goes up;
 * the floor inside is laid out again for the bigger building, and the license
 * is re-judged (a longer menu may now fit). Returns the island too: the object
 * on it now has one floor more.
 */
export const upgradeBusiness = async (kv: KeyValueStore, island: IslandDTO, user: { id: string; name: string }, input: { objectId?: unknown }): Promise<BusinessResult & { island?: IslandDTO }> => {
  const f = await find(kv, island, input.objectId);
  if ('ok' in f) return f;
  if (!mayOperate(f, user.id)) return fail('forbidden', 'This is not your building.');
  if (!f.record || f.record.report.approved.length === 0) return fail('forbidden', 'Open it for business first.');
  const asset = getBuiltinAsset(f.object.assetId);
  if (!asset) return fail('not_found', 'Unknown asset.');
  const floors = Math.min(maxFloorsFor(asset), Math.max(1, f.object.floors ?? 1));
  if (floors >= maxFloorsFor(asset)) return fail('bad_request', maxFloorsFor(asset) === 1 ? 'This is too small to build up.' : 'It cannot go any higher on this much land.');
  const raised: PlacedObject = { ...f.object, floors: floors + 1 };
  delete raised.sale;
  const next: IslandDTO = { ...island, objects: island.objects.map((o) => (o.id === raised.id ? raised : o)), revision: island.revision + 1 };
  // Lay the bigger floor out again for what the place sells; nobody places tables by hand.
  const empty = snapshotFor(next, raised, {}, f.record, f.benchmarks);
  if (!empty) return fail('not_found', 'Unknown asset.');
  const facilities = cleanFacilities(planFloor(empty, wantedOf(f.record.proposal)).facilities);
  const snapshot = snapshotFor(next, raised, facilities, f.record, f.benchmarks);
  if (!snapshot) return fail('not_found', 'Unknown asset.');
  const record: BusinessRecord = { ...f.record, level: floors + 1, facilities, report: compileBusiness(snapshot, f.record.proposal, f.record.interpreter, f.record.report.approved) };
  const balance = await payForChange(kv, f, user.id, upgradeCost(asset, floors + 1), record, next);
  if (balance === null) return fail('insufficient_funds', 'Not enough Coins for another floor.');
  return { ok: true, business: toDto(f, snapshot, record, user.id), balance, island: next };
};

/** Hires (+1) or lets go (-1) one member of staff. Wages are part of the daily upkeep. */
export const changeStaff = async (kv: KeyValueStore, island: IslandDTO, user: { id: string; name: string }, input: { objectId?: unknown; delta?: unknown }): Promise<BusinessResult> => {
  const f = await find(kv, island, input.objectId);
  if ('ok' in f) return f;
  if (!mayOperate(f, user.id)) return fail('forbidden', 'This is not your building.');
  if (!f.record || f.record.report.approved.length === 0) return fail('forbidden', 'Open it for business first.');
  if (input.delta !== 1 && input.delta !== -1) return fail('bad_request', 'Invalid change.');
  const staff = staffOf(f.record) + input.delta;
  if (staff < 0 || staff > STAFF.max) return fail('bad_request', 'Out of range.');
  const grown = { ...f.record, staff };
  const snapshot = snapshotFor(island, f.object, grown.facilities, grown, f.benchmarks);
  if (!snapshot) return fail('not_found', 'Unknown asset.');
  const record: BusinessRecord = { ...grown, report: compileBusiness(snapshot, grown.proposal, grown.interpreter, grown.report.approved) };
  await store(kv, island.id, record);
  return { ok: true, business: toDto(f, snapshot, record, user.id) };
};

/** Buys one batch of an item ahead, at a discount. Sales come out of it before anything else is paid for. */
export const buyStock = async (kv: KeyValueStore, island: IslandDTO, user: { id: string; name: string }, input: { objectId?: unknown; offerId?: unknown }): Promise<BusinessResult> => {
  const f = await find(kv, island, input.objectId);
  if ('ok' in f) return f;
  if (!mayOperate(f, user.id)) return fail('forbidden', 'This is not your building.');
  const offer = f.record?.report.approved.find((o) => o.id === input.offerId);
  if (!f.record || !offer) return fail('not_found', 'That offer is not licensed.');
  if (offer.unitCost <= 0 || offer.price <= 0) return fail('bad_request', 'There is nothing to stock for this.');
  const units = batchUnits(offer.scale ?? 1);
  const left = stockLeft(f.record, offer.id);
  if (left + units > units * STOCK.maxBatches) return fail('forbidden', 'There is no room for more stock.');
  const record: BusinessRecord = { ...f.record, stock: { ...f.record.stock, [offer.id]: left + units } };
  const snapshot = snapshotFor(island, f.object, record.facilities, record, f.benchmarks);
  if (!snapshot) return fail('not_found', 'Unknown asset.');
  const balance = await payForChange(kv, f, user.id, batchCost(offer.unitCost, offer.scale ?? 1), record);
  if (balance === null) return fail('insufficient_funds', 'Not enough Coins for this batch.');
  return { ok: true, business: toDto(f, snapshot, record, user.id), balance };
};

/**
 * Takes what was sold out of the stock bought ahead and returns how many
 * units of each offer came from it (their cost was already paid when the
 * batch was bought, so the settlement gives it back).
 */
export const stockConsumption = async (kv: KeyValueStore, postId: string, objectId: string, sold: Record<string, number>) => {
  const storageKey = businessRecordKey(postId, objectId);
  const raw = await kv.get(storageKey);
  const record = raw ? JSON.parse(raw) as BusinessRecord : null;
  const used: Record<string, number> = {};
  if (!record?.stock) return { used, change: null };
  const stock = { ...record.stock };
  for (const [offerId, n] of Object.entries(sold)) {
    const take = Math.min(stockLeft(record, offerId), Math.max(0, Math.floor(n)));
    if (take <= 0) continue;
    used[offerId] = take;
    stock[offerId] = stockLeft(record, offerId) - take;
    if (stock[offerId] <= 0) delete stock[offerId];
  }
  return { used, change: Object.keys(used).length ? { key: storageKey, raw, next: JSON.stringify({ ...record, stock }) } : null };
};

export const useStock = async (kv: KeyValueStore, postId: string, objectId: string, sold: Record<string, number>) => {
  const { used, change } = await stockConsumption(kv, postId, objectId, sold);
  if (change && !await kv.compareAndSet({ [change.key]: change.raw }, { [change.key]: change.next })) throw new Error('Stock changed');
  return used;
};
