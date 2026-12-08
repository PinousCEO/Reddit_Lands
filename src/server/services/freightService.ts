import type { IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { cargoFee, freightRoutes, isShoreHarbor, routeStillOpen, FREIGHT, type CoastView, type Fishery, type Crossing } from '../../shared/economy/coast';
import { BENCHMARKS } from '../../shared/economy/benchmarks';
import type { KeyValueStore } from '../ports/kv';

type CatchLot = { dock: string; farmer: string; farmerName: string; operator: string; operatorName: string; landedAt: number; units: number };
type StoredFarm = Fishery & { landed: CatchLot[] };
type FreightLedger = { at: number; farms: Record<string, StoredFarm>; arrivals?: Record<string,{ day:number; today:number; yesterday:number }> };
export const freightKey = (id: string) => 'freight:' + id;
export const fishUnitCost = Math.round(BENCHMARKS.unitCoins.grocery * BENCHMARKS.licensing.unitCostShare.product);
const unitFee = cargoFee(FREIGHT.unitPrice, false);
const gross = FREIGHT.fish * FREIGHT.unitPrice;

function grow(farm: Fishery, at: number) {
  const ticks = Math.floor(Math.max(0, at - farm.grownAt) / FREIGHT.growMs);
  const capacity = farm.trip && !farm.trip.service ? FREIGHT.capacity - FREIGHT.fish : FREIGHT.capacity;
  farm.stock = Math.min(capacity, farm.stock + ticks);
  farm.grownAt += ticks * FREIGHT.growMs;
}

/** Runs on a private copy of the ledger. The economy commits cargo, actual sales and payouts together. */
export function harborMarket(island: IslandDTO, raw: string | undefined, now: number) {
  const old: FreightLedger | null = raw ? JSON.parse(raw) : null;
  const at = Math.max(old?.at ?? island.coastChangedAt ?? now, island.coastChangedAt ?? 0);
  const ledger: FreightLedger = { at, farms: {}, arrivals:old?.arrivals ?? {} };
  const piers = new Set<string>();
  const ownedDocks = new Set(island.objects.filter(o => isShoreHarbor(island, o)).map(o => o.id));
  const fleet = island.objects.filter(o => o.owner && getBuiltinAsset(o.assetId)?.coastalUse === 'fishery').map(o => {
    const routes = freightRoutes(island, o);
    const farm = old?.farms[o.id] ?? { id: o.id, stock: 0, grownAt: at, delivered: 0, landed: [] };
    const ports = new Set(routes.map(r => r.dock));
    // Old ledgers recorded journeys already paid in full. Only new landings create saleable stock.
    farm.landed = (farm.landed ?? []).filter(lot => ownedDocks.has(lot.dock));
    farm.landed.forEach(lot => piers.add(lot.dock));
    if (routes[0]) piers.add(routes[0].dock);
    // An unstarted maintenance run can yield to a newly opened preferred pier.
    if (farm.trip?.service && farm.trip.start === at && routes[0]?.dock !== farm.trip.dock) delete farm.trip;
    if (farm.trip) {
      const booked = farm.trip;
      if (!ports.has(booked.dock) || !routeStillOpen(island, o, booked)) {
        const detour = routes.find(r => r.dock === booked.dock);
        if (detour) booked.path = detour.path;
        else {
          grow(farm, at);
          if (!booked.service) farm.stock = Math.min(FREIGHT.capacity, farm.stock + FREIGHT.fish);
          delete farm.trip;
        }
      }
      if (farm.trip) piers.add(farm.trip.dock);
    }
    ledger.farms[o.id] = farm;
    return { farm, owner: o.owner!, name: o.ownerName ?? 'Farmer', next: routes[0] ?? null };
  });

  // A landed consignment stays at its counter even after the source pen closes.
  for (const [id, closed] of Object.entries(old?.farms ?? {})) {
    if (ledger.farms[id]) continue;
    const landed = (closed.landed ?? []).filter(lot => lot.units > 0 && ownedDocks.has(lot.dock));
    if (!landed.length) continue;
    ledger.farms[id] = { id, stock:0, grownAt:at, delivered:closed.delivered, landed };
    landed.forEach(lot => piers.add(lot.dock));
  }
  const consignments = Object.values(ledger.farms);

  function land(farm: StoredFarm, trip: Crossing, name: string) {
    const day = Math.floor(trip.end/86_400_000);
    const arrivals = ledger.arrivals!;
    const previous = arrivals[trip.dock];
    const current = previous?.day === day ? previous : {day,today:0,yesterday:previous?.day === day-1 ? previous.today : 0};
    current.today++;
    arrivals[trip.dock] = current;
    farm.delivered += FREIGHT.fish;
    farm.last = trip;
    farm.landed.push({ dock: trip.dock, farmer: trip.farmer, farmerName: trip.farmerName ?? name,
      operator: trip.operator, operatorName: trip.name, landedAt: trip.end, units: FREIGHT.fish });
    delete farm.trip;
  }
  function advanceTo(until: number) {
    if (until < ledger.at) return;
    for (const { farm, owner, name, next } of fleet) {
      let cursor = ledger.at;
      for (;;) {
        if (farm.trip) {
          if (farm.trip.end > until) break;
          grow(farm, farm.trip.end);
          cursor = Math.max(cursor, farm.trip.end);
          if (farm.trip.service) delete farm.trip;
          else land(farm, farm.trip, name);
        }
        if (!next) break;
        const atDock = farm.landed.reduce((sum, lot) => sum + (lot.dock === next.dock ? lot.units : 0), 0);
        if (atDock + FREIGHT.fish > FREIGHT.capacity) {
          // Keep the pen supplied while the shop waits for buyers. Skip complete supply
          // rounds in one step. They carry no saleable catch and never touch the books.
          const start = cursor + Math.floor((until - cursor) / FREIGHT.tripMs) * FREIGHT.tripMs;
          farm.trip = { ...next, farmer: owner, farmerName: name, service: true,
            start, end: start + FREIGHT.tripMs, gross: 0, fee: 0 };
          break;
        }
        grow(farm, cursor);
        const start = Math.max(cursor, farm.grownAt + Math.max(0, FREIGHT.fish - farm.stock) * FREIGHT.growMs);
        if (start > until) break;
        grow(farm, start);
        farm.stock -= FREIGHT.fish;
        farm.trip = { ...next, farmer: owner, farmerName: name, start, end: start + FREIGHT.tripMs, gross,
          fee: cargoFee(gross, owner === next.operator) };
      }
      grow(farm, until);
    }
    ledger.at = until;
  }

  const stock = (dock: string) => consignments.reduce((sum, farm) =>
    sum + farm.landed.reduce((n, lot) => n + (lot.dock === dock ? lot.units : 0), 0), 0);

  /** A resident already chose this catch in the ordinary shop simulation. Distribute that single payment. */
  function sell(dock: string, units: number, pay: (id: string, name: string, net: number, revenue: number, farmId?: string, units?: number) => void) {
    const lots = consignments.flatMap(farm => farm.landed.filter(lot => lot.dock === dock).map(lot => ({ farm, lot })))
      .sort((a, b) => a.lot.landedAt - b.lot.landedAt);
    for (const { farm, lot } of lots) {
      const sold = Math.min(units, lot.units);
      const fee = lot.farmer === lot.operator ? 0 : unitFee * sold;
      const revenue = sold * FREIGHT.unitPrice;
      pay(lot.farmer, lot.farmerName, revenue - sold * fishUnitCost - fee, revenue - fee, farm.id, sold);
      if (fee) pay(lot.operator, lot.operatorName, fee, fee);
      lot.units -= sold;
      units -= sold;
      if (!units) break;
    }
    if (units) throw new Error('Fish sale exceeds the stock landed at this pier');
    for (const farm of consignments) farm.landed = farm.landed.filter(lot => lot.units > 0);
  }
  function view(): CoastView {
    return { at: ledger.at, farms: fleet.map(({ farm, owner, next }) => {
      const { landed: _inventory, ...visible } = farm;
      return { ...visible, owner, next };
    }) };
  }
  return { ledger, piers, advanceTo, stock, sell, view };
}

/** Animation polls project the current voyage without selling stock or crediting a wallet. */
export async function readCoast(kv: KeyValueStore, island: IslandDTO, now: number): Promise<CoastView> {
  const market = harborMarket(island, await kv.get(freightKey(island.id)), now);
  market.advanceTo(now);
  return market.view();
}
