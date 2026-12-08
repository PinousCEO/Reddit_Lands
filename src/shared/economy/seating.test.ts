import { expect, it } from 'vitest';
import { getBuiltinAsset } from '../assets/catalog';
import { makeCustomAsset } from '../assets/custom';
import { mockRecipeFromText } from '../assets/recipe';
import { encodeGrid, createGrid, setTile, Terrain } from '../world/terrain';
import { islandEnvironment } from './environment';
import { advance, newEcoState, simulateSlice, type SimBusiness } from './sim';
import {
  MEMORY_SLICES,
  neighborhoodRests,
  placedSeat,
  restPreference,
  seatAnchor,
  seatingRoutes,
} from './seating';

it('locates the cushion in actual Studio furniture after turning and scaling it', () => {
  const prompt = 'a wooden chair';
  const chair = makeCustomAsset('test-chair', 'decor', mockRecipeFromText(prompt, 'decor'), {
    prompt,
    creatorId: 'user',
    creatorName: 'Builder',
  });
  const cushion = seatAnchor(chair)!;
  expect(cushion.height).toBeCloseTo(0.245);
  expect(cushion.yaw).toBeCloseTo(0);
  const o = { id: 'chair', assetId: chair.id, x: 6.5, z: 3.5, scale: 1.2, rot: Math.PI / 2 };
  const fitted = placedSeat(o, { ...cushion, x: 0.2, z: -0.1 }, 0.9);
  expect(fitted.x).toBeCloseTo(6.5 - 0.1 * 1.08);
  expect(fitted.z).toBeCloseTo(3.5 - 0.2 * 1.08);
  expect(fitted.height).toBeCloseTo(0.245 * 1.08);
  expect(fitted.yaw).toBeCloseTo(Math.PI / 2);
  expect(seatAnchor({ ...chair, hidden: true })).toBeNull();
  expect(seatAnchor({ ...chair, amenity: 'art' })).toBeNull();
  expect(
    seatAnchor({
      ...chair,
      recipe: {
        version: 1,
        footprint: [1, 1],
        parts: [{ shape: 'box', size: [1, 0.05, 1], pos: [0, 1, 0], color: '#555555' }],
      },
    })
  ).toBeNull();
});

it('changes later shop choices for sitters while preserving other residents’ independent outings', () => {
  const shop: SimBusiness = {
    objectId: 'a',
    name: 'A',
    operatorId: 'a',
    operatorName: 'A',
    x: 5,
    z: 5,
    quality: 0.7,
    attraction: 75,
    dailyUpkeep: 0,
    offers: [
      {
        id: 'entry',
        name: 'Entry',
        mode: 'admission',
        price: 1,
        priceRange: [1, 5],
        unitCost: 0,
        dailyLimit: 10000,
        satisfies: { fun: 0.9 },
      },
    ],
  };
  const shops = [shop, { ...shop, objectId: 'b', name: 'B', x: 6 }];
  const memory = Object.fromEntries(Array.from({ length: 100 }, (_, id) => [id, { shopId: 'a', slice: 0 }]));
  let extraVisits = 0;
  for (let slice = 1; slice <= 550; slice++) {
    const normal = simulateSlice(33, slice, 175, shops, {}).visits;
    const remembered = simulateSlice(
      33,
      slice,
      175,
      shops,
      {},
      undefined,
      undefined,
      undefined,
      null,
      undefined,
      {},
      memory
    ).visits;
    expect(normal.some(v => v.likesShop)).toBe(false);
    expect(remembered.filter(v => v.likesShop)).toEqual(remembered.filter(v =>
      !v.stayedHome && v.objectId === 'a' && v.resident < 100 && restPreference(memory, v.resident, 'a', slice) > 0));
    expect(remembered.map((v) => v.resident)).toEqual(normal.map((v) => v.resident));
    expect(remembered.filter((v) => v.resident >= 100)).toEqual(normal.filter((v) => v.resident >= 100));
    extraVisits +=
      remembered.filter((v) => v.objectId === 'a').length - normal.filter((v) => v.objectId === 'a').length;
  }
  expect(extraVisits).toBeGreaterThan(0);
});

it('rests without buying and remembers only the closest open shop on the same street', () => {
  const ground = createGrid(16, 16, Terrain.Grass);
  for (let z = 0; z < 16; z++) setTile(ground, 8, z, Terrain.Sea);
  const chair = { id: 'seat', assetId: 'builtin:bench', x: 7.5, z: 7.5, scale: 1, rot: 0 };
  const home = { ...chair, id: 'home', assetId: 'builtin:cottage', x: 4, z: 4 };
  const cafe = { ...chair, id: 'near', assetId: 'builtin:cafe', x: 4.5, z: 7 };
  const rival = { ...cafe, id: 'rival', x: 10.5 };
  const env = islandEnvironment({ grid: encodeGrid(ground), objects: [home, chair, cafe, rival] });
  const venues = [cafe, rival].map((o) => ({ objectId: o.id, offers: ['entry'], environment: env.forObject(o) }));
  const routes = seatingRoutes([chair], getBuiltinAsset, env.homeRoutes, 16, venues);
  const [rest] = neighborhoodRests(7, 1, 50, routes, () => 0, []);
  expect(rest).toMatchObject({ shopId: 'near', seatId: 'seat' });
  expect(routes.byPlace.has('rival')).toBe(false);
  expect(neighborhoodRests(7, 1, 50, routes, () => 0, [])).toEqual([rest]);
  const emptyStreet = seatingRoutes([chair], getBuiltinAsset, env.homeRoutes, 16, []);
  expect(neighborhoodRests(7, 1, 50, emptyStreet, () => 0, [])[0].shopId).toBeUndefined();
  const shop: SimBusiness = {
    objectId: 'near',
    name: 'Shop',
    x: 4.5,
    z: 7,
    operatorId: 'owner',
    operatorName: 'owner',
    attraction: 10,
    quality: 0.65,
    dailyUpkeep: 0,
    offers: [
      {
        id: 'entry',
        name: 'Entry',
        mode: 'admission',
        price: 5,
        priceRange: [1, 10],
        unitCost: 0,
        dailyLimit: 30,
        satisfies: { fun: 0.8 },
      },
    ],
  };
  const start = newEcoState(0);
  const once = advance(start, 7, [shop], 1, undefined, routes);
  const normal = advance(start, 7, [shop], 1);
  expect(once.payouts).toEqual(normal.payouts);
  expect(once.state.patronage).toEqual(normal.state.patronage);
  const who = once.state.rests![0].resident;
  const memory = once.state.restMemory!;
  expect(restPreference(memory, who, 'near', 2)).toBeGreaterThan(0);
  expect(restPreference(memory, who + 1, 'near', 2)).toBe(0);
  expect(restPreference(memory, who, 'rival', 2)).toBe(0);
  expect(restPreference(memory, who, 'near', MEMORY_SLICES + 1)).toBe(0);
  const replay = advance(once.state, 7, [shop], 1, undefined, routes);
  expect(replay.slicesRun).toBe(0);
  expect(advance(once.state, 7, [shop], 31, undefined, routes).state).toEqual(
    advance(start, 7, [shop], 31, undefined, routes).state
  );
});
