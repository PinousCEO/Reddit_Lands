import { crownsOf, readChampions } from './championService';
import type { IslandChampionDTO, PlaceDTO } from '../../shared/api/contracts';
import type { EconomyDTO, IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset, type AssetDef } from '../../shared/assets/catalog';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import { rectOf } from '../../shared/world/editor';
import { businessOwnerId } from '../../shared/world/land';
import { MAX_POPULATION, SLICE_MS, eventFor, advance, dayOf, ownerBooksFor, SLICES_PER_DAY, netOf, fameResidents, newEcoState, novelty, populationFor, sliceOf, type BizStats, type EcoState, type SimBusiness, type Visit } from '../../shared/economy/sim';
import { islandEnvironment } from '../../shared/economy/environment';
import { seatingRoutes } from '../../shared/economy/seating';
import { meetingSquares } from '../../shared/economy/meetings';
import { wordOfMouth, VISIT_REASONS } from '../../shared/economy/feedback';
import { currentTraffic, trafficDraw, localMarkets, competitionOf, type DistrictPlace } from '../../shared/economy/district';
import { AMENITIES, amenityEffect, amenityOf, type AmenitySpot } from '../../shared/economy/amenity';
import { PRICE_TIERS, compileBusiness, maxFloorsFor, shopLabel, staffOf, upgradeCost } from '../../shared/validation/business';
import type { KeyValueStore } from '../ports/kv';
import { needsOpening, openMuseumAdmission, readLicenses, snapshotFor, stockConsumption } from './businessService';
import { loadAssets } from './marketService';
import { incomeWithholding } from './loanService';
import { walletLock, withLock } from './lock';
import { readGrades } from './gradeService';
import { gradeAttraction, gradeCost, gradeNeed } from '../../shared/economy/grades';
import { getOrCreateWallet, walletKey } from './walletService';
import { fishUnitCost, freightKey, harborMarket } from './freightService';
import { FREIGHT, LANDED_FISH } from '../../shared/economy/coast';
import { BENCHMARKS } from '../../shared/economy/benchmarks';
import { OFFER_RULES } from '../../shared/validation/business';

/**
 * Runs the island economy "lazily": whenever someone looks at the island, the
 * slices that have passed since the last settlement are simulated and the
 * income is paid out. Nobody needs to be online for a business to earn.
 * The island lock is held while settling and before ownership or trading conditions change.
 */

const readJson = async <T>(kv: KeyValueStore, key: string): Promise<T | null> => {
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

/** Every building and landmark on the island, with what it sells and how strongly it draws visitors. */
const collectTown = async (kv: KeyValueStore, island: IslandDTO, museumsToOpen?: PlacedObject[], at = Infinity) => {
  const formerlyNonCommercial = new Set<string>();
  await loadAssets(kv, island.objects.map((o) => o.assetId), formerlyNonCommercial);
  const environment = islandEnvironment(island);
  const out: SimBusiness[] = [];
  // Benches, signs, lamps, trees: what stands around a shop and brings it custom.
  const spots: AmenitySpot[] = [];
  const places: { object: PlacedObject; asset: AssetDef }[] = [];
  for (const o of island.objects) {
    const def = getBuiltinAsset(o.assetId);
    if (!def) continue;
    const kind = amenityOf(def);
    if (AMENITIES[kind].points > 0) spots.push({ id: o.id, name: def.name, kind, x: o.x, z: o.z });
    if (def.coastalUse !== 'fishery' && (def.category === 'building' || def.category === 'landmark')) places.push({ object: o, asset: def });
  }
  const licenses = await readLicenses(kv, island, places.filter(p => !p.asset.community).map(p => p.object));
  const grades = await readGrades(kv, island.id, places.filter(p => (licenses.get(p.object.id)?.report.approved.length ?? 0) > 0).map(p => p.object.id));
  for (const { object: o, asset } of places) {
    const stored = licenses.get(o.id);
    const dormant = formerlyNonCommercial.has(o.assetId) && !stored?.museumEntryPlanned;
    const rec = dormant ? null : stored;
    // Without a stored license the place still counts as a sight to see.
    let report = rec?.report;
    if (!report) {
      const snapshot = snapshotFor(island, o, {});
      if (!snapshot) continue;
      report = compileBusiness(snapshot, { label: asset.name, offers: [] }, 'none');
    }
    const operator = businessOwnerId(o, stored?.operatorId, island.claims ?? []);
    if (museumsToOpen && operator && needsOpening(asset, stored, dormant)) museumsToOpen.push(o);
    out.push({
      objectId: o.id,
      name: asset.name,
      operatorId: operator ?? null,
      operatorName: rec && rec.operatorId === operator ? rec.operatorName : o.ownerName ?? null,
      x: o.x,
      z: o.z,
      // A shop with more stars is better known.
      attraction: report.attraction + (report.approved.length > 0 ? gradeAttraction(grades.get(o.id) ?? 1) : 0),
      ...(report.approved.length > 0 ? { grade: grades.get(o.id) ?? 1 } : {}),
      quality: report.quality,
      landmark: asset.category === 'landmark',
      ...(asset.community ? { community: asset.community } : {}),
      lotArea: asset.footprint[0] * asset.footprint[1],
      origins: environment.origins,
      environment: environment.forObject(o),
      dailyUpkeep: report.dailyUpkeep,
      // The roof tag says which shop it is. A kind of place ("Cafe", "Drink", "Shop") is what the keyword rules call
      // it when nobody named it, so the building's own name is shown instead.
      label: report.approved.length > 0 ? shopLabel(report.label, asset.name) : undefined,
      capacity: report.capacity,
      openedSlice: rec?.openedAt !== undefined ? sliceOf(rec.openedAt) : null,
      stocked: !!rec?.stock && Object.keys(rec.stock).length > 0,
      floors: Math.min(maxFloorsFor(asset), Math.max(1, o.floors ?? 1)),
      maxFloors: maxFloorsFor(asset),
      nextFloorCost: report.approved.length > 0 && Math.max(1, o.floors ?? 1) < maxFloorsFor(asset) ? upgradeCost(asset, Math.max(1, o.floors ?? 1) + 1) : null,
      staff: staffOf(report),
      offers: report.approved.map((a) => ({ id: a.id, name: a.name, mode: a.mode, price: a.price, priceRange: a.priceRange, unitCost: a.price === 0 ? 0 : a.unitCost, dailyLimit: a.dailyLimit, satisfies: a.satisfies, scale: a.mode === 'admission' ? 1 : (a.scale ?? PRICE_TIERS[a.tier ?? 'everyday'] ?? 1) })),
    });
  }
  if (island.coastalTrade) {
    const market = harborMarket(island, await kv.get(freightKey(island.id)), island.createdAt);
    for (const pier of island.objects) {
      if (!market.piers.has(pier.id)) continue;
      let counter = out.find(b => b.objectId === pier.id);
      if (!counter) {
        counter = { objectId: pier.id, name: getBuiltinAsset(pier.assetId)!.name, x: pier.x, z: pier.z,
          operatorId: pier.owner ?? null, operatorName: pier.ownerName ?? null, fishCounterOnly: true,
          attraction: 0, quality: .5, dailyUpkeep: 0, offers: [], origins: environment.origins, environment: environment.forObject(pier) };
        out.push(counter);
      }
      counter.offers.push({ id: LANDED_FISH, name: 'Fresh catch', mode: 'product', price: FREIGHT.unitPrice,
        priceRange: [6, 14], unitCost: fishUnitCost, dailyLimit: BENCHMARKS.facilities.counter.output, satisfies: OFFER_RULES.grocery.satisfies });
    }
  }
  // What each community building really adds: the island's head count with it, less the count without it.
  const everyone = populationFor(out,null,at);
  for (const b of out) {
    if (!b.community) continue;
    const without = environment.origins.filter(home => home.x !== b.x || home.z !== b.z);
    b.residents = everyone - populationFor(out.filter(other => other !== b).map(other => ({ ...other, origins: without })),null,at);
  }
  const shops = out.filter(b => b.offers.length > 0);
  // A mini-game champion's shops: residents come to see where the island's best angler or golfer works.
  const champions = await readChampions(kv, island.id);
  for (const b of shops) {
    const crown = crownsOf(champions, b.operatorId, b.operatorName);
    if (crown.length) b.crown = crown;
  }
  const centers = shops.map(b => ({ id: b.objectId, x: b.x, z: b.z }));
  for (const b of shops) {
    const effects = amenityEffect({ id: b.objectId, x: b.x, z: b.z }, spots.filter(s => s.id !== b.objectId), centers);
    b.amenity = effects.points / 100;
    b.amenityFrom = effects.from.map(f => f.name);
  }
  return { businesses: out,
    seating: () => seatingRoutes(island.objects, getBuiltinAsset, environment.homeRoutes, island.grid.w, out),
    squares: () => meetingSquares(island.objects, getBuiltinAsset, environment.homeRoutes, island.grid.w, shops),
  };
};

export const collectBusinesses = async (kv: KeyValueStore, island: IslandDTO, museumsToOpen?: PlacedObject[], at = Infinity) =>
  (await collectTown(kv, island, museumsToOpen, at)).businesses;

/** Call under the island lock when pricing. Include trade since the last visitor checked the books. */
export const districtPlaces = async (kv: KeyValueStore, island: IslandDTO, now: number): Promise<DistrictPlace[]> => {
  const museums: PlacedObject[] = [];
  const town = await collectTown(kv, island, museums, now);
  let businesses = town.businesses;
  const key = `eco:${island.id}`;
  let state = await readJson<EcoState>(kv, key);
  const slice = sliceOf(now);
  if (!state || state.lastSlice < slice || museums.length) {
    await settleBusinesses(kv, island, now, town);
    if (museums.length) {
      for (const museum of museums) await openMuseumAdmission(kv, island, museum, now);
      businesses = await collectBusinesses(kv, island, undefined, now);
    }
    state = await readJson<EcoState>(kv, key);
  }
  const elapsed = (slice % SLICES_PER_DAY) / SLICES_PER_DAY;
  const harbor = island.coastalTrade ? harborMarket(island,await kv.get(freightKey(island.id)),now) : null;
  const shore = harbor && islandEnvironment(island);
  return businesses.filter(b => !b.environment || b.environment.travel.some(distance => distance >= 0)).map(b => {
    const day = dayOf(slice);
    const today = state?.day === day ? state.today[b.objectId]?.visitors ?? 0 : 0;
    const yesterday = state?.day === day ? state.yesterday?.[b.objectId]?.visitors ?? 0 :
      state?.day === day - 1 ? state.today[b.objectId]?.visitors ?? 0 : 0;
    let environment = b.environment;
    let calls = 0;
    const tally = harbor?.ledger.arrivals?.[b.objectId];
    if (tally) calls = tally.day === day ? tally.today+tally.yesterday*(1-elapsed) : tally.day === day-1 ? tally.today*(1-elapsed) : 0;
    if (shore && harbor?.piers.has(b.objectId)) {
      const pier = island.objects.find(o => o.id === b.objectId)!;
      const distance = shore.harborWaters(rectOf(pier,getBuiltinAsset(pier.assetId)!));
      const walking = environment?.walkTo;
      if (environment) environment = { ...environment, walkTo: (x,z,doors) => {
        const cell = Math.floor(z)*island.grid.w+Math.floor(x);
        return island.grid.t[cell] === '0' ? (distance[cell]>=0 ? distance[cell] : Infinity) : walking?.(x,z,doors) ?? Infinity;
      } };
    }
    return { x: b.x, z: b.z, environment, attraction: b.attraction, licensed: b.offers.length > 0, landmark: b.landmark ?? false,
      visits: today + yesterday * (1 - elapsed) + calls };
  });
};

const toDto = (state: EcoState, businesses: SimBusiness[], now: number, island: IslandDTO, totals: Record<string, number>, champions: IslandChampionDTO[] = []): EconomyDTO => {
  const seed = island.seed;
  const suppliers: SimBusiness[] = island.coastalTrade ? island.objects.flatMap(o => {
    const def = getBuiltinAsset(o.assetId);
    return def?.coastalUse === 'fishery' && o.owner ? [{ objectId: o.id, name: def.name,
      operatorId: o.owner, operatorName: o.ownerName ?? null, x: o.x, z: o.z,
      quality: 0, attraction: 0, dailyUpkeep: 0, offers: [] }] : [];
  }) : [];
  const markets = localMarkets(businesses, state.yesterday);
  const elapsed = (sliceOf(now) % SLICES_PER_DAY) / SLICES_PER_DAY;
  const traffic = markets.map(m => currentTraffic(m, state.today, elapsed));
  const currentAccounts = state.ownerBooks ?? ownerBooksFor(state.today, businesses);
  const previousAccounts = state.yesterdayOwnerBooks ?? ownerBooksFor(state.yesterday ?? {}, businesses);
  /**
   * The money of a place is its operator's: what they earned there since they took it over. A shop bought at noon
   * shows its buyer the afternoon, not the seller's morning. Its guests and sales are counted the same way, so no
   * whole-day count stands next to the operator's money. Village places and fish farms keep the place's own day.
   */
  const scoped = (b: SimBusiness, i: number) => !!state.placeBooks && !!b.operatorId && i < businesses.length;
  const earnings = (b: SimBusiness, i: number, s: BizStats | undefined, y: BizStats | undefined) => {
    if (!scoped(b, i)) {
      return { visitorsToday: s?.visitors ?? 0, salesToday: s?.sales ?? 0, visitorsYesterday: y?.visitors ?? 0, salesYesterday: y?.sales ?? 0,
        revenueToday: s?.revenue ?? 0, netToday: netOf(s), revenueYesterday: y?.revenue ?? 0, netYesterday: y ? netOf(y) : null };
    }
    const today = currentAccounts[b.operatorId!]?.sites?.[b.objectId];
    const before = previousAccounts[b.operatorId!]?.sites?.[b.objectId];
    return { visitorsToday: today?.visits ?? 0, salesToday: today?.sales ?? 0, visitorsYesterday: before?.visits ?? 0, salesYesterday: before?.sales ?? 0,
      revenueToday: today?.revenue ?? 0, netToday: today?.net ?? 0, revenueYesterday: before?.revenue ?? 0, netYesterday: before ? before.net ?? 0 : null };
  };
  /** Receipts made while somebody else ran the place are not this operator's. Older receipts carry no operator. */
  const theirs = (b: SimBusiness, i: number) => (v: Visit): boolean => !scoped(b, i) || v.operator === undefined || v.operator === b.operatorId;
  const row = (b: SimBusiness, i: number, s: BizStats | undefined, y: BizStats | undefined) => ({
    objectId: b.objectId,
    ...(i >= businesses.length ? { coastalBusiness: 'fishery' as const } : b.fishCounterOnly ? { coastalBusiness: 'pier' as const } : {}),
    name: b.name,
    operatorId: b.operatorId,
    operatorName: b.operatorName,
    licensed: b.offers.length > 0 && !b.fishCounterOnly,
    isNew: b.offers.length > 0 && novelty(b, sliceOf(now)) > 0,
    attraction: b.attraction,
    placeVisitorsToday: s?.visitors ?? 0,
    placeSalesToday: s?.sales ?? 0,
    placeVisitorsYesterday: y?.visitors ?? 0,
    placeSalesYesterday: y?.sales ?? 0,
    ...(state.firstSales?.[b.objectId] && theirs(b, i)(state.firstSales[b.objectId]) ? { firstSale: {
      at: state.firstSales[b.objectId].slice * SLICE_MS, name: state.firstSales[b.objectId].offer!, price: state.firstSales[b.objectId].price,
    } } : {}),
    recentSales: (state.shopReceipts?.[b.objectId] ?? state.recent.filter(v => v.objectId === b.objectId && v.offer && v.price > 0))
      .filter(theirs(b, i)).slice(-6).reverse().map(v => ({ seq: v.slice * 1000 + v.resident, at: v.slice * SLICE_MS, name: v.offer!, price: v.price })),
    ...earnings(b, i, s, y),
    grade: b.grade ?? 1,
    gradeProgress: 0,
    gradeNeed: gradeNeed(b.grade ?? 1),
    gradeCost: gradeCost(b.grade ?? 1),
    label: b.label ?? null,
    ...(b.crown?.length ? { crown: [...b.crown] as PlaceDTO['crown'] } : {}),
    community: b.community ?? null,
    residents: b.residents ?? 0,
    fame: fameResidents(y?.visitors ?? 0),
    capacity: b.capacity ?? 0,
    floors: b.floors ?? 1,
    maxFloors: b.maxFloors ?? 1,
    nextFloorCost: b.nextFloorCost ?? null,
    staff: b.staff ?? 0,
    quality: b.quality,
    districtVisits: traffic[i] ?? 0,
    scenery: Math.round((b.environment?.scenery ?? 0) * 100),
    reachableHomes: Math.round(100 * (b.origins ?? []).reduce((sum, home, n) =>
      sum + ((b.environment?.travel[n] ?? -1) >= 0 ? home.weight : 0), 0) /
      Math.max(1, (b.origins ?? []).reduce((sum, home) => sum + home.weight, 0))),
    wordOfMouth: Math.round(wordOfMouth(s?.feedback, y?.feedback, elapsed) * 100),
    customerFeedback: VISIT_REASONS.filter(reason => (s?.feedback?.[reason] ?? 0) > 0)
      .map(reason => ({ reason, count: s!.feedback![reason]! })).sort((a, other) => other.count - a.count),
    localCompetition: Math.round(100 * Math.max(0, ...(markets[i]?.offers.map(offer => competitionOf(offer, state.today)) ?? []))),
    boost: Math.round((markets[i]?.neighborhood.points ?? 0) + (trafficDraw(traffic[i] ?? 0) + (b.amenity ?? 0)) * 100),
    // The two strongest neighbours and the two strongest amenities, so a bench is named next to a lighthouse.
    boostFrom: [...(markets[i]?.neighborhood.from.slice(0, 2).map(f => f.name) ?? []), ...(b.amenityFrom ?? []).slice(0, 3)],
    offers: b.offers.map((o) => ({ id: o.id, name: o.name, mode: o.mode, price: o.price, dear: Math.round(((o.price - o.priceRange[0]) / Math.max(1, o.priceRange[1] - o.priceRange[0])) * 100) / 100, dailyLimit: o.dailyLimit, soldToday: s?.sold?.[o.id] ?? 0 })),
  });
  // Owners ranked by what their places cleared today.
  const owners = new Map<string, { userId: string; name: string; places: number; today: number; total: number }>();
  const ownerNet: EconomyDTO['ownerNet'] = {};
  for (const id of new Set([...Object.keys(currentAccounts), ...Object.keys(previousAccounts)])) {
    const net = currentAccounts[id]?.net ?? 0;
    const revenue = currentAccounts[id]?.revenue ?? 0;
    ownerNet[id] = { today: net, visitorsToday:currentAccounts[id] ? currentAccounts[id].visitors : 0, salesToday:currentAccounts[id] ? currentAccounts[id].sales : 0,
      busiest:!currentAccounts[id] ? 0 : currentAccounts[id].sites && Math.max(0,...Object.values(currentAccounts[id].sites!).map(s => s.visits)),
      variety:!currentAccounts[id] ? 0 : currentAccounts[id].sites && Object.values(currentAccounts[id].sites!).reduce((n,s) => n+s.offers.length,0),
      busiestYesterday:previousAccounts[id]?.sites && Math.max(0,...Object.values(previousAccounts[id].sites!).map(s => s.visits)),
      yesterday: previousAccounts[id]?.net ?? null, visitorsYesterday: previousAccounts[id]?.visitors, salesYesterday: previousAccounts[id]?.sales, revenue, costs: revenue - net };
  }
  for (const [userId, account] of Object.entries(currentAccounts)) {
    owners.set(userId, { userId, name: account.name, places: 0, today: account.net, total: totals[userId] ?? 0 });
  }
  const places = [...businesses, ...suppliers];
  for (const b of [...businesses.filter(b => b.offers.length), ...suppliers]) {
    if (!b.operatorId) continue;
    const o = owners.get(b.operatorId) ?? { userId: b.operatorId, name: b.operatorName ?? 'someone', places: 0, today: 0, total: totals[b.operatorId] ?? 0 };
    o.places++;
    owners.set(b.operatorId, o);
  }
  const population = populationFor(businesses, state.yesterday,now);
  return {
    peoplePresent: Math.min(MAX_POPULATION, Math.round(population * eventFor(seed, state.day).crowd)),
    // The head count the next slice runs with, so a new home or school shows at once.
    population,
    day: state.day,
    event: eventFor(seed, state.day).id,
    tomorrow: eventFor(seed, state.day + 1).id,
    ownerNet, attributedActivity:true,
    growthContributors: [...new Set(businesses[0]?.origins?.flatMap(home => [
      ...(home.owner ? [home.owner] : []), ...(home.coastalDraw ?? [])
        .flatMap(wave => wave.owner && now >= wave.since + 30000 ? [wave.owner] : [])]) ?? [])],
    // Only people who run something here now are ranked (and wear a medal): somebody who sold their last shop this
    // morning keeps what they earned, but no longer holds a place on the island's podium.
    ranking: [...owners.values()].filter(o => o.places > 0).sort((x, y) => y.today - x.today || y.total - x.total).slice(0, 10),
    places: places.map((b, i) => row(b, i, state.today[b.objectId], state.yesterday?.[b.objectId])),
    champions,
    recent: state.recent.map(v => ({ ...v, seq: v.slice * 1000 + v.resident })),
    rests: state.rests ?? [],
    meeting: state.meeting,
    nextSliceInMs: SLICE_MS - (now % SLICE_MS),
  };
};

/** What each owner's places have paid them on this island so far. */
const totalsOf = async (kv: KeyValueStore, islandId: string, businesses: readonly SimBusiness[], state?: EcoState): Promise<Record<string, number>> => {
  const out: Record<string, number> = {};
  const ids = [...new Set([...businesses.flatMap(b => b.operatorId && b.offers.length ? [b.operatorId] : []), ...Object.keys(state?.ownerBooks ?? {})])];
  const earned = await kv.getMany(ids.map(id => `earned:${islandId}:${id}`));
  ids.forEach((id, i) => { out[id] = Number(earned[i]) || 0; });
  return out;
};

type PendingPayouts = { at: number; amounts: Record<string, number> };

/** Replay the unpaid part of a committed settlement before advancing the clock. */
const payPending = async (kv: KeyValueStore, islandId: string, pendingKey: string) => {
  let raw = await kv.get(pendingKey);
  if (!raw) return;
  const batch = JSON.parse(raw) as PendingPayouts;
  for (const [id, amount] of Object.entries(batch.amounts)) {
    await withLock(kv, walletLock(id), async () => {
      const purse = walletKey(id), earned = `earned:${islandId}:${id}`, loan = `loan:${id}`;
      const before = await getOrCreateWallet(kv, id);
      const { kept, next } = await incomeWithholding(kv, id, amount, batch.at);
      const writes: Record<string, string> = { [purse]: JSON.stringify({ balance: Math.max(0, before.balance + amount - kept) }) };
      const deletes: string[] = [];
      if (amount > 0) writes[earned] = String(Number(await kv.get(earned) ?? 0) + amount - kept);
      if (next) writes[loan] = next;
      if (kept && !next) deletes.push(loan);
      delete batch.amounts[id];
      const remainder = Object.keys(batch.amounts).length ? JSON.stringify(batch) : undefined;
      if (remainder) writes[pendingKey] = remainder;
      else deletes.push(pendingKey);
      if (!await kv.compareAndSet({ [pendingKey]: raw, [purse]: JSON.stringify(before) }, writes, deletes))
        throw new Error('Settlement changed during payment');
      raw = remainder;
    });
  }
};

/**
 * Brings the island's economy up to date and pays operators. Safe to call as
 * often as you like: a slice is only ever settled by the first caller.
 */
export const settleIsland = async (kv: KeyValueStore, island: IslandDTO, now: number): Promise<EconomyDTO> => {
  const museums: PlacedObject[] = [];
  const town = await collectTown(kv, island, museums, now);
  const settled = await settleBusinesses(kv, island, now, town);
  if (!museums.length) return settled;
  // Install missing admission only after the old menu, stock and prices have been settled through this slice.
  for (const museum of museums) await openMuseumAdmission(kv, island, museum, now);
  return settleBusinesses(kv, island, now, await collectTown(kv, island, undefined, now));
};

const settleBusinesses = async (kv: KeyValueStore, island: IslandDTO, now: number, { businesses, seating, squares }: Awaited<ReturnType<typeof collectTown>>): Promise<EconomyDTO> => {
  const key = `eco:${island.id}`;
  const pendingKey = `eco-payout:${island.id}`;
  await payPending(kv, island.id, pendingKey);
  const nowSlice = sliceOf(now);
  const original = await kv.get(key);
  const stored = original ? JSON.parse(original) as EcoState : null;
  const cargoKey = freightKey(island.id);
  const cargoRaw = island.coastalTrade ? await kv.get(cargoKey) : undefined;
  const market = island.coastalTrade ? harborMarket(island, cargoRaw, now) : undefined;
  if (!stored || stored.v !== 1) {
    // First look at this island: start the clock now, pay nothing for the past.
    const fresh = { ...newEcoState(nowSlice), population: populationFor(businesses, null, now), ownerBooks: {} };
    if (market) {
      market.advanceTo(now);
      if (!await kv.compareAndSet({ [key]: original, [cargoKey]: cargoRaw }, { [key]: JSON.stringify(fresh), [cargoKey]: JSON.stringify(market.ledger) }))
        throw new Error('Coastal economy changed before opening');
    } else await kv.setIfAbsent(key, JSON.stringify(fresh));
    return toDto((await readJson<EcoState>(kv, key)) ?? fresh, businesses, now, island, await totalsOf(kv, island.id, businesses), await readChampions(kv, island.id));
  }
  if (nowSlice <= stored.lastSlice) {
    if (market) {
      market.advanceTo(now);
      const cargo = JSON.stringify(market.ledger);
      if (cargo !== cargoRaw && !await kv.compareAndSet({ [key]: original, [cargoKey]: cargoRaw }, { [cargoKey]: cargo }))
        throw new Error('Cargo changed between settlements');
    }
    if (!stored.ownerBooks) {
      stored.ownerBooks = ownerBooksFor(stored.today, businesses);
      stored.yesterdayOwnerBooks ??= ownerBooksFor(stored.yesterday ?? {}, businesses);
      await kv.set(key, JSON.stringify(stored));
    }
    return toDto(stored, businesses, now, island, await totalsOf(kv, island.id, businesses, stored), await readChampions(kv, island.id));
  }
  const { state, payouts } = advance(stored, island.seed, businesses, nowSlice, market, seating(), squares());
  const expected: Record<string, string | undefined> = { [key]: original, [pendingKey]: undefined };
  const writes: Record<string, string> = {};
  if (market) {
    market.advanceTo(now);
    expected[cargoKey] = cargoRaw;
    writes[cargoKey] = JSON.stringify(market.ledger);
  }
  // Sales of things bought ahead: their cost was paid with the batch, so it is not charged a second time.
  for (const b of businesses) {
    if (!b.stocked || !b.operatorId) continue;
    const sold: Record<string, number> = {};
    for (const o of b.offers) {
      const before = stored.today[b.objectId]?.sold[o.id] ?? 0;
      const today = state.today[b.objectId]?.sold[o.id] ?? 0;
      const yesterday = state.yesterday?.[b.objectId]?.sold[o.id] ?? 0;
      const n = state.day === stored.day ? today - before : state.day === stored.day + 1 ? yesterday - before + today : yesterday + today;
      if (n > 0 && o.id !== LANDED_FISH) sold[o.id] = n;
    }
    if (Object.keys(sold).length === 0) continue;
    const { used, change } = await stockConsumption(kv, island.id, b.objectId, sold);
    if (change) {
      expected[change.key] = change.raw;
      writes[change.key] = change.next;
    }
    let refund = 0;
    for (const o of b.offers) refund += (used[o.id] ?? 0) * o.unitCost;
    if (refund <= 0) continue;
    payouts[b.operatorId] = (payouts[b.operatorId] ?? 0) + refund;
    // The books show it too: those sales cost nothing today.
    let rest = refund;
    for (const stats of [state.today[b.objectId], state.yesterday?.[b.objectId]]) {
      if (!stats || rest <= 0) continue;
      const cut = Math.min(stats.costs, rest);
      stats.costs -= cut;
      const account = (stats === state.today[b.objectId] ? state.ownerBooks : state.yesterdayOwnerBooks)?.[b.operatorId];
      if (account) account.net += cut;
      const site = account?.sites?.[b.objectId];
      if (site) site.net = (site.net ?? 0) + cut;
      rest -= cut;
    }
  }
  writes[key] = JSON.stringify(state);
  if (Object.keys(payouts).length) writes[pendingKey] = JSON.stringify({ at: now, amounts: payouts } satisfies PendingPayouts);
  if (!await kv.compareAndSet(expected, writes)) throw new Error('Settlement changed before commit');
  if (writes[pendingKey]) await payPending(kv, island.id, pendingKey);
  return toDto(state, businesses, now, island, await totalsOf(kv, island.id, businesses, state), await readChampions(kv, island.id));
};
