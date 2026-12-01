import { describe, expect, it } from 'vitest';
import type { BusinessResponse, EconomyResponse, InitResponse } from '../shared/api/contracts';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { makeCustomAsset, mockGenerate } from '../shared/assets/custom';
import { fitFootprint, sanitizeRecipe } from '../shared/assets/recipe';
import { cleanFacilities, compileBusiness, mockInterpreter, planFloor, usableAreaOf, type BusinessSnapshot } from '../shared/validation/business';
import { AMENITIES, MAX_AMENITY_POINTS, amenityEffect, amenityOf, guessAmenity, type AmenitySpot } from '../shared/economy/amenity';
import { SLICES_PER_DAY, advance, newEcoState, type SimBusiness } from '../shared/economy/sim';
import { createMemoryKv } from './adapters/memoryKv';
import { setFixtureBuildingOwner } from './testing/buildings';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';

/** Decorations do something: seats, signs, lamps and greenery bring custom to the shops near them. */

const spot = (kind: AmenitySpot['kind'], x: number, z: number, id = `${kind}-${x}-${z}`): AmenitySpot => ({ id, name: kind, kind, x, z });
const shop = { id: 'shop', x: 10, z: 10 };

describe('what a decoration is worth to the shops around it', () => {
  it('a bench next door helps; one far away does not', () => {
    expect(amenityEffect(shop, [spot('seating', 11, 10)], [shop]).points).toBeGreaterThan(3);
    expect(amenityEffect(shop, [spot('seating', 10 + AMENITIES.seating.radius + 0.5, 10)], [shop]).points).toBe(0);
    expect(amenityEffect(shop, [], [shop])).toEqual({ points: 0, from: [] });
  });

  it('more of the same adds less each time, and everything together is capped', () => {
    const one = amenityEffect(shop, [spot('seating', 11, 10)], [shop]).points;
    const two = amenityEffect(shop, [spot('seating', 11, 10), spot('seating', 9, 10)], [shop]).points;
    const ten = amenityEffect(shop, Array.from({ length: 10 }, (_, i) => spot('seating', 10 + Math.cos(i) * 1.2, 10 + Math.sin(i) * 1.2, `b${i}`)), [shop]).points;
    expect(two).toBeGreaterThan(one);
    expect(two).toBeLessThan(one * 1.6);
    expect(ten).toBeLessThan(one * 3.2);
    const everything = amenityEffect(shop, (['seating', 'advert', 'light', 'greenery', 'water', 'art', 'play'] as const).flatMap((k) => [spot(k, 10.5, 10.5, `${k}1`), spot(k, 9.5, 9.5, `${k}2`), spot(k, 10.5, 9.5, `${k}3`)]), [shop]).points;
    expect(everything).toBe(MAX_AMENITY_POINTS);
  });

  it('a mix of kinds is worth more than a pile of one kind, and the strongest are named', () => {
    const benches = amenityEffect(shop, [spot('seating', 11, 10, 'a'), spot('seating', 9, 10, 'b'), spot('seating', 10, 11, 'c')], [shop]);
    const mixed = amenityEffect(shop, [spot('seating', 11, 10), spot('light', 9, 10), spot('greenery', 10, 11)], [shop]);
    expect(mixed.points).toBeGreaterThan(benches.points);
    expect(mixed.from.map((f) => f.kind)).toEqual(['seating', 'light', 'greenery']);
  });

  it('a sign works for the shop nearest to it and for no other', () => {
    const rival = { id: 'rival', x: 14, z: 10 };
    const sign = [spot('advert', 11, 10)];
    expect(amenityEffect(shop, sign, [shop, rival]).points).toBeGreaterThan(5);
    expect(amenityEffect(rival, sign, [shop, rival]).points).toBe(0);
  });

  it('an advert at the radius boundary chooses a stable winner, while a bench can serve both neighbors', () => {
    const left = { id: 'left', x: -5, z: 0 }, right = { id: 'right', x: 5, z: 0 };
    const sign = [spot('advert', 0, 0)];
    for (const shops of [[right, left], [left, right]]) {
      expect(amenityEffect(left, sign, shops).points).toBe(3.5);
      expect(amenityEffect(right, sign, shops).points).toBe(0);
    }
    expect(amenityEffect({ ...left, x: -5.01 }, sign, []).points).toBe(0);
    const neighbors = [{ ...left, x: -3 }, { ...right, x: 3 }];
    for (const neighbor of neighbors) expect(amenityEffect(neighbor, [spot('seating', 0, 0)], neighbors).points).toBe(2);
  });

  it('built-in pieces have fixed uses; buildings have none; a hidden design does nothing', () => {
    const use = (id: string): string => amenityOf(getBuiltinAsset(id) ?? (undefined as never));
    expect([use('builtin:bench'), use('builtin:lamp'), use('builtin:signpost'), use('builtin:fountain'), use('builtin:tree_round'), use('builtin:cafe'), use('builtin:crates')]).toEqual(['seating', 'light', 'advert', 'water', 'greenery', 'none', 'none']);
    const sign = makeCustomAsset('custom:1', 'decor', mockGenerate('Cake Shop 홍보물', 'decor'), { prompt: 'Cake Shop 홍보물', creatorId: 'u', creatorName: 'u' });
    expect(amenityOf(sign)).toBe('advert');
    expect(amenityOf({ ...sign, hidden: true })).toBe('none');
  });

  it('the generator may name the use, but only from the list; otherwise words decide', () => {
    const mk = (use: unknown, prompt: string) => makeCustomAsset('custom:2', 'decor', { footprint: [1, 1], parts: [{ shape: 'box', pos: [0, 0.3, 0], size: [0.5, 0.6, 0.5], color: '#cccccc' }], use }, { prompt, creatorId: 'u', creatorName: 'u' });
    expect(mk('seating', 'a thing').amenity).toBe('seating');
    expect(mk('money_machine', 'a wooden bench').amenity).toBe('seating');
    expect(mk(undefined, 'a crate').amenity).toBe('none');
    expect(guessAmenity('입간판', 'decor')).toBe('advert');
    expect(guessAmenity('가로등', 'decor')).toBe('light');
    expect(guessAmenity('a rose bush', 'nature')).toBe('greenery');
  });
});

describe('a piece takes the ground it really stands on', () => {
  it('a sign asked for on a 2 x 2 lot is two tiles wide and one deep, centred', () => {
    const sign = makeCustomAsset('custom:3', 'decor', mockGenerate('Cake Shop 홍보물', 'decor'), { prompt: 'Cake Shop 홍보물', creatorId: 'u', creatorName: 'u', footprint: [2, 2] });
    expect(sign.footprint).toEqual([2, 1]);
    expect(Math.max(...(sign.recipe?.parts ?? []).map((p) => Math.abs(p.pos[2]) + p.size[2] / 2))).toBeLessThan(0.5);
  });

  it('a small thing off to one side is moved to the middle of the single tile it needs; a full lot is left alone', () => {
    const small = fitFootprint(sanitizeRecipe({ footprint: [3, 3], parts: [{ shape: 'box', pos: [1, 0.3, -1], size: [0.6, 0.6, 0.6], color: '#cccccc' }] }));
    expect(small.footprint).toEqual([1, 1]);
    expect(small.parts[0].pos).toEqual([0, 0.3, 0]);
    const full = sanitizeRecipe({ footprint: [2, 2], parts: [{ shape: 'box', pos: [0, 0.3, 0], size: [1.8, 0.6, 1.7], color: '#cccccc' }] });
    expect(fitFootprint(full)).toBe(full);
  });

  it('never grows a footprint, and landmarks keep the lot they were asked for', () => {
    const wide = fitFootprint(sanitizeRecipe({ footprint: [1, 1], parts: [{ shape: 'box', pos: [0, 0.3, 0], size: [1, 0.6, 1], color: '#cccccc' }] }));
    expect(wide.footprint).toEqual([1, 1]);
    const statue = makeCustomAsset('custom:4', 'landmark', { footprint: [2, 2], parts: [{ shape: 'box', pos: [0, 0.5, 0], size: [0.5, 1, 0.5], color: '#cccccc' }] }, { prompt: 'a pillar', creatorId: 'u', creatorName: 'u', footprint: [2, 2] });
    expect(statue.footprint).toEqual([2, 2]);
  });
});

describe('in the economy', () => {
  const offer = { id: 'drink', name: 'Coffee', mode: 'product' as const, price: 11, priceRange: [6, 17] as [number, number], unitCost: 5, dailyLimit: 900, satisfies: { thirst: 0.7, rest: 0.15 } };
  const cafe = (id: string, amenity: number): SimBusiness => ({ objectId: id, name: id, operatorId: `t2_${id}`, operatorName: id, x: id === 'a' ? 10 : 30, z: 10, attraction: 30, quality: 0.6, dailyUpkeep: 100, offers: [offer], amenity });

  it('of two identical shops, the one with benches and a sign sells clearly more', () => {
    let plain = 0;
    let dressed = 0;
    for (const seed of [3, 4, 5, 6]) {
      const r = advance(newEcoState(0), seed, [cafe('a', 0), cafe('b', 0.12)], SLICES_PER_DAY - 1);
      plain += r.state.today.a?.sales ?? 0;
      dressed += r.state.today.b?.sales ?? 0;
    }
    expect(dressed).toBeGreaterThan(plain * 1.15);
    expect(dressed).toBeLessThan(plain * 2.2);
  });

  it('through the API: a bench and a lamp put next to a cafe show up as its extra pull, by name', async () => {
    const kv = createMemoryKv();
    const api = createApi({ kv, now: () => SLICES_PER_DAY * 1400 * 30_000, openBuild: () => true, getContext: (): RequestContext => ({ postId: 't3_am', userId: 't2_alice', username: 'alice', subredditName: 's' }) });
    const send = async <T>(path: string, body: unknown): Promise<T> => (await (await api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()) as T;
    const init = (await (await api.request('/init')).json()) as InitResponse;
    const obj = init.island.objects.find((o) => o.assetId === 'builtin:cafe');
    if (!obj) throw new Error('no cafe');
    await setFixtureBuildingOwner(kv, init.island.id, obj.id, 't2_alice');
    await send<BusinessResponse>('/business/validate', { objectId: obj.id, description: 'coffee and cake' });
    const before = ((await (await api.request('/economy')).json()) as EconomyResponse).economy.places.find((p) => p.objectId === obj.id);
    // Take away what already stands around it, then add exactly a bench and a lamp.
    const near = (o: { x: number; z: number }): boolean => Math.hypot(o.x - obj.x, o.z - obj.z) <= 6;
    const kept = init.island.objects.filter((o) => o.id === obj.id || !near(o) || ['building', 'landmark'].includes(getBuiltinAsset(o.assetId)?.category ?? ''));
    const bare = await send<{ island: InitResponse['island'] }>('/island/save', { revision: init.island.revision, grid: init.island.grid, objects: kept });
    const alone = ((await (await api.request('/economy')).json()) as EconomyResponse).economy.places.find((p) => p.objectId === obj.id);
    const free = (dx: number, dz: number) => ({ x: Math.floor(obj.x) + dx + 0.5, z: Math.floor(obj.z) + dz + 0.5 });
    const candidates = [[0, -2], [1, -2], [0, 2], [1, 2], [-1, -2], [-1, 2], [-2, 0], [2, 0]].map(([dx, dz]) => free(dx, dz));
    let saved: { island?: InitResponse['island'] } = {};
    for (let i = 0; i + 1 < candidates.length && !saved.island; i += 2) {
      const extra = [
        { id: `bench${i}`, assetId: 'builtin:bench', x: candidates[i].x, z: candidates[i].z, rot: 0, scale: 1 },
        { id: `lamp${i}`, assetId: 'builtin:lamp', x: candidates[i + 1].x, z: candidates[i + 1].z, rot: 0, scale: 1 },
      ];
      saved = await send<{ island?: InitResponse['island'] }>('/island/save', { revision: bare.island.revision, grid: bare.island.grid, objects: [...bare.island.objects, ...extra] });
    }
    expect(saved.island, 'a bench and a lamp could be placed near the cafe').toBeTruthy();
    const after = ((await (await api.request('/economy')).json()) as EconomyResponse).economy.places.find((p) => p.objectId === obj.id);
    expect(before).toBeTruthy();
    expect(after?.boost ?? 0).toBeGreaterThan(alone?.boost ?? 0);
    expect(after?.boostFrom).toEqual(expect.arrayContaining(['Bench', 'Street Lamp']));
  });
});

describe('a machine is a machine', () => {
  it('"Coke Vending Machine" asked for as a building has no walls or roof, fits on one tile, and sells cola from its shelf', () => {
    const machine = makeCustomAsset('custom:9', 'building', mockGenerate('Coke Vending Machine', 'building'), { prompt: 'Coke Vending Machine', creatorId: 'u', creatorName: 'u', footprint: [1, 1] });
    expect(machine.footprint).toEqual([1, 1]);
    expect(machine.blueprint?.volumes).toEqual([]);
    expect(machine.blueprint?.site).toBeTruthy();
    expect((machine.blueprint?.details ?? []).length).toBeGreaterThan(8);
    // Tall and narrow: the cabinet is the biggest part, about 1.5 high and well under a tile wide.
    const cabinet = [...(machine.blueprint?.details ?? [])].sort((a, b) => b.size[0] * b.size[1] * b.size[2] - a.size[0] * a.size[1] * a.size[2])[0];
    expect(cabinet.size[1]).toBeGreaterThan(1.2);
    expect(cabinet.size[0]).toBeLessThan(0.8);
    // It can do business: there is room for a shelf, and what it sells is a packaged drink, not a kitchen drink.
    expect(usableAreaOf(machine)).toBeGreaterThanOrEqual(0.5);
    const empty: BusinessSnapshot = { asset: machine, facilities: {}, roadAccess: true, surroundingsValue: 0, nearbyAttractions: 0 };
    const proposal = mockInterpreter.interpret('Coke Vending Machine', empty) as { offers: { name: string; kind: string }[] };
    const facilities = cleanFacilities(planFloor(empty, proposal.offers as never).facilities);
    const report = compileBusiness({ ...empty, facilities }, proposal, 'mock');
    expect(report.approved.map((o) => o.kind)).toEqual(['beverage']);
    expect(report.approved[0].satisfies).toMatchObject({ thirst: 0.6 });
    expect(report.approved[0].dailyLimit).toBeGreaterThan(50);
  });
});
