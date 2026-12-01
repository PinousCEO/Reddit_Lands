import { describe, expect, it } from 'vitest';
import type { ApiError, InitResponse, SaveIslandRequest, SaveIslandResponse } from '../shared/api/contracts';
import { GAME_CONFIG } from '../shared/config/gameConfig';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { canPlace, paintTiles, placeObject, type EditState } from '../shared/world/editor';
import { Terrain, decodeGrid, encodeGrid } from '../shared/world/terrain';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';

const START = GAME_CONFIG.wallet.startingCoins;

const setup = (userId: string | null = 't2_builder') => {
  const kv = createMemoryKv();
  let user = userId;
  const ctx = (): RequestContext => ({ postId: 't3_island', userId: user, username: user ? 'builder' : null, subredditName: 'sub' });
  const api = createApi({ kv, openBuild: () => true, getContext: ctx });
  const init = async (): Promise<InitResponse> => (await (await api.request('/init')).json()) as InitResponse;
  const save = (body: unknown) =>
    api.request('/island/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { kv, api, init, save, as: (id: string | null) => (user = id) };
};

const stateOf = (res: InitResponse): EditState => ({ grid: decodeGrid(res.island.grid), objects: res.island.objects });

/** First spot where the asset can stand. */
const findSpot = (state: EditState, assetId: string): [number, number] => {
  const def = getBuiltinAsset(assetId);
  if (!def) throw new Error('asset');
  for (let y = 2; y < state.grid.height - 4; y++)
    for (let x = 2; x < state.grid.width - 4; x++)
      if (canPlace(state, def, { x0: x, y0: y, w: def.footprint[0], d: def.footprint[1] }).ok) return [x, y];
  throw new Error('no free spot');
};

const request = (res: InitResponse, state: EditState): SaveIslandRequest => ({
  revision: res.island.revision,
  grid: encodeGrid(state.grid),
  objects: state.objects,
});

describe('wallet', () => {
  it('gives each logged-in user starting Coins once, and none to anonymous viewers', async () => {
    const t = setup();
    expect((await t.init()).wallet).toEqual({ balance: START });
    expect((await t.init()).wallet).toEqual({ balance: START });
    t.as(null);
    expect((await t.init()).wallet).toBeNull();
  });
});

describe('POST /island/save', () => {
  it('stores a valid edit, charges the catalog price and bumps the revision', async () => {
    const t = setup();
    const first = await t.init();
    const base = stateOf(first);
    const [x, y] = findSpot(base, 'builtin:well');
    const edited = placeObject(base, { id: 'mywell', assetId: 'builtin:well', x0: x, y0: y, quarterTurns: 0 });
    expect(edited).not.toBeNull();
    if (!edited) return;
    const res = await t.save(request(first, edited));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SaveIslandResponse;
    expect(body.charged).toBe(400);
    expect(body.wallet.balance).toBe(START - 400);
    expect(body.island.revision).toBe(first.island.revision + 1);
    const again = await t.init();
    expect(again.island.objects.some((o) => o.id === 'mywell')).toBe(true);
    expect(again.wallet?.balance).toBe(START - 400);
  });

  it('terrain painting is free', async () => {
    const t = setup();
    const first = await t.init();
    const edited = paintTiles(stateOf(first), [[3, 3], [4, 3]], Terrain.Sand);
    const body = (await (await t.save(request(first, edited))).json()) as SaveIslandResponse;
    expect(body.charged).toBe(0);
    expect(body.wallet.balance).toBe(START);
    expect(decodeGrid(body.island.grid).tiles[3 * 40 + 3]).toBe(Terrain.Sand);
  });

  it('ignores any price or extra fields the client sends', async () => {
    const t = setup();
    const first = await t.init();
    const base = stateOf(first);
    const [x, y] = findSpot(base, 'builtin:well');
    const edited = placeObject(base, { id: 'w', assetId: 'builtin:well', x0: x, y0: y, quarterTurns: 0 });
    if (!edited) throw new Error('place');
    const forged = {
      ...request(first, edited),
      cost: 0,
      wallet: { balance: 999999 },
      objects: edited.objects.map((o) => ({ ...o, cost: 0, owner: 'admin' })),
    };
    const body = (await (await t.save(forged)).json()) as SaveIslandResponse;
    expect(body.charged).toBe(400);
    expect(body.wallet.balance).toBe(START - 400);
    expect(JSON.stringify(body.island)).not.toContain('admin'); // the forged owner was dropped
    expect(body.island.objects.find((o) => o.id === 'w')?.owner).toBe('t2_builder');
  });

  it('refuses a build the wallet cannot pay for and changes nothing', async () => {
    const t = setup();
    const first = await t.init();
    let state = stateOf(first);
    // A lighthouse costs 9000, more than the starting 5000.
    const [x, y] = findSpot(state, 'builtin:lighthouse');
    const next = placeObject(state, { id: 'big', assetId: 'builtin:lighthouse', x0: x, y0: y, quarterTurns: 0 });
    if (!next) throw new Error('place');
    state = next;
    const res = await t.save(request(first, state));
    expect(res.status).toBe(402);
    expect(((await res.json()) as ApiError).code).toBe('insufficient_funds');
    const after = await t.init();
    expect(after.island.revision).toBe(first.island.revision);
    expect(after.wallet?.balance).toBe(START);
  });

  it('rejects stale revisions so two editors cannot overwrite each other', async () => {
    const t = setup();
    const first = await t.init();
    const a = paintTiles(stateOf(first), [[3, 3]], Terrain.Sand);
    const b = paintTiles(stateOf(first), [[5, 5]], Terrain.Stone);
    expect((await t.save(request(first, a))).status).toBe(200);
    const res = await t.save(request(first, b));
    expect(res.status).toBe(409);
    expect(((await res.json()) as ApiError).code).toBe('conflict');
  });

  it('rejects invalid placements and malformed bodies', async () => {
    const t = setup();
    const first = await t.init();
    const base = stateOf(first);
    const inSea = { ...request(first, base), objects: [...base.objects, { id: 'x', assetId: 'builtin:cottage', x: 1.5, z: 1.5, rot: 0, scale: 1 }] };
    const res = await t.save(inSea);
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiError).code).toBe('invalid_edit');
    expect((await t.save('not json')).status).toBe(400);
    expect((await t.save({ revision: first.island.revision })).status).toBe(400);
    expect((await t.save({ revision: first.island.revision, grid: { w: 40, h: 40, t: 'x' }, objects: [] })).status).toBe(400);
    expect((await t.save({ ...request(first, base), objects: [{ id: 1 }] })).status).toBe(400);
    expect((await t.init()).island.revision).toBe(first.island.revision);
  });

  it('requires a logged-in user', async () => {
    const t = setup();
    const first = await t.init();
    t.as(null);
    const res = await t.save(request(first, stateOf(first)));
    expect(res.status).toBe(401);
  });
});
