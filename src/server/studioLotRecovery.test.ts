import { expect, it, vi } from 'vitest';
import type { InitResponse, StudioJobDTO } from '../shared/api/contracts';
import { getBuiltinAsset, type AssetDef } from '../shared/assets/catalog';
import { BENCHMARKS } from '../shared/economy/benchmarks';
import { placeObject } from '../shared/world/editor';
import { decodeGrid, encodeGrid, Terrain } from '../shared/world/terrain';
import { createMemoryKv } from './adapters/memoryKv';
import { createMockGenerator, createSandboxGold } from './adapters/providers';
import { createApi } from './app';
import { createIsland, storeIsland } from './services/islandService';
import { hiddenAmong, reportAsset } from './services/moderationService';
import { createStudioJobs } from './services/studioJobs';

async function fixture(prompt: string, footprint: [number, number] = [5, 3]) {
  const kv = createMemoryKv();
  const payment = createSandboxGold(kv);
  const debit = vi.spyOn(payment, 'designDebit');
  const generator = createMockGenerator();
  const generate = vi.spyOn(generator, 'generate');
  const owner = 't2_maker', buyer = 't2_neighbor', postId = 't3_lot';
  const cafe = getBuiltinAsset('builtin:cafe')!;
  const original: AssetDef = { ...cafe, id: 'gen:older', name: 'Harbor Cafe', creatorId: owner, creatorName: 'Mary',
    prompt, footprint, blueprint: { ...cafe.blueprint!, footprint },
    benchmarkVersion: BENCHMARKS.version, visualReview: { model: 'previous-reviewer' } };
  const originalData = JSON.stringify(original);
  const site = { islandId: postId, x0: 6, y0: 7, w: 4, d: 3 };
  const latest = 'studio:latest:' + owner, key = 'studio:job:' + owner + ':older_order';
  const passKey = 'studio:daily:' + owner;
  const pass = JSON.stringify({ day: 0, until: 60000 });
  const listing = JSON.stringify({ id: 'l1', assetId: original.id, sellerId: owner, sellerName: 'Mary',
    price: 500, createdAt: 100, sales: 1, open: true });
  const job = { id: 'older_order', createdAt: 100, user: { id: owner, name: 'Mary' },
    order: { prompt, price: 50, daily: false, lot: [5, 3] }, site, status: 'ready', assetId: original.id, attempt: 0, leaseUntil: 0 };
  await Promise.all(Object.entries({ [latest]: key, [key]: JSON.stringify(job),
    ['asset:' + original.id]: originalData, ['owned:' + buyer]: JSON.stringify([original.id]),
    ['created:' + owner]: JSON.stringify([original.id]), ['owned:' + owner]: JSON.stringify([original.id]),
    'market:index': '["l1"]', 'listing:l1': listing, ['gold:' + owner]: '0', [passKey]: pass
  }).map(([k, value]) => kv.set(k, value)));
  const island = createIsland(postId, 10);
  const grid = decodeGrid(island.grid);
  for (let z = 6; z < 23; z++) grid.tiles.fill(Terrain.Grass, z * grid.width + 5, z * grid.width + 24);
  const existing = { id: 'oldcafe', assetId: original.id, x: 20.5, z: 20.5, rot: 0, scale: 1, owner: buyer };
  await storeIsland(kv, { ...island, grid: encodeGrid(grid), objects: [existing], claims: [
    { id: 'mine', owner, ownerName: 'Mary', x0: 6, y0: 7, w: 4, d: 3 },
    { id: 'theirs', owner: buyer, ownerName: 'Neighbor', x0: 18, y0: 19, w: 5, d: 3 },
  ] });
  const options = { kv, payment, generator, now: () => 500 };
  const jobs = createStudioJobs(options);
  const api = createApi({ ...options, studioJobs: jobs, getContext: req => ({
    userId: req.headers.get('player') ?? owner, username: 'Mary', postId, subredditName: 'test',
  }) });
  const init = async (player = owner): Promise<InitResponse> =>
    (await api.request('/init', { headers: { player } })).json() as Promise<InitResponse>;
  return { kv, api, init, site, grid, owner, buyer, original, originalData, pass, passKey, listing, latest, key, debit, generate, existing };
}

it('restores an oversized paid result to its saved site once, including two simultaneous tabs and an exact-size island save', async () => {
  const f = await fixture('A timber cafe on the waterfront');
  expect((await f.api.request('/assets/jobs/older_order', { headers: { player: f.buyer } })).status).toBe(404);
  const getResult = async (): Promise<StudioJobDTO> => (await (await f.api.request('/assets/jobs')).json()).job;
  const results = await Promise.all([getResult(), getResult()]);
  const edition = results[0].result!.asset;
  expect(edition).toMatchObject({ footprint: [4, 3], blueprint: { footprint: [4, 3] }, name: f.original.name });
  expect(edition.id).not.toBe(f.original.id);
  expect(edition.visualReview).toBeUndefined();
  expect(results[1].result!.asset.id).toBe(edition.id);
  expect((await getResult()).result?.asset.id).toBe(edition.id);
  expect(JSON.parse((await f.kv.get(f.key))!).assetId).toBe(edition.id);
  const view = await f.init();
  expect(view.owned).toEqual([f.original.id, edition.id]);
  const placed = placeObject({ grid: f.grid, objects: view.island.objects }, {
    id: 'fitted', assetId: edition.id, x0: f.site.x0, y0: f.site.y0, quarterTurns: 0,
  });
  expect(placed).toBeTruthy();
  const save = await f.api.request('/island/save', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ revision: view.island.revision, grid: view.island.grid, objects: placed!.objects }) });
  expect(await save.json()).toMatchObject({ island: { objects: [
    expect.objectContaining(f.existing), expect.objectContaining({ assetId: edition.id, owner: f.owner }),
  ] } });
  expect((await f.init(f.buyer)).owned).toEqual([f.original.id]);
  expect(await f.kv.get('asset:' + f.original.id)).toBe(f.originalData);
  expect(await f.kv.get('listing:l1')).toBe(f.listing);
  expect(await f.kv.get(f.passKey)).toBe(f.pass);
  expect(await f.kv.get('gold:' + f.owner)).toBe('0');
  expect(f.debit).not.toHaveBeenCalled();
  expect(f.generate).not.toHaveBeenCalled();
  await reportAsset(f.kv, f.buyer, { assetId: edition.id, reason: 'other' });
  expect(await hiddenAmong(f.kv, [f.original.id, edition.id], f.buyer)).toEqual(new Set([f.original.id, edition.id]));
  await reportAsset(f.kv, f.buyer, { assetId: f.original.id, reason: 'other' });
  expect(await f.kv.get('reports:' + f.original.id)).toBe('1');
  for (const reporter of ['other-1', 'other-2']) await reportAsset(f.kv, reporter, { assetId: f.original.id, reason: 'other' });
  expect(await hiddenAmong(f.kv, [f.original.id, edition.id], null)).toEqual(new Set([f.original.id, edition.id]));
});

it('recovers a non-latest owned design from a written size when Objects opens, without issuing an extra license on reload', async () => {
  const f = await fixture('4×3 waterfront cafe');
  await f.kv.del(f.latest);
  const first = await f.init();
  const edition = first.assets.find(asset => asset.id !== f.original.id && asset.creatorId === f.owner)!;
  expect(edition).toMatchObject({ footprint: [4, 3], name: f.original.name });
  expect(first.owned).toEqual([f.original.id, edition.id]);
  expect((await f.init()).owned).toEqual(first.owned);
  expect((await f.init(f.buyer)).owned).toEqual([f.original.id]);
  expect(f.generate).not.toHaveBeenCalled();
  expect(f.debit).not.toHaveBeenCalled();
});

it('lets only the licensed creator reduce a legacy 4×5 design to 4×3 for free even without usable size evidence', async () => {
  const f = await fixture('Waterfront cafe', [4, 5]);
  await f.kv.del(f.latest);
  const fit = (size: unknown, viewer = f.owner, assetId = f.original.id) => f.api.request('/assets/fit', {
    method: 'POST', headers: { player: viewer, 'content-type': 'application/json' }, body: JSON.stringify({ assetId, footprint: size }),
  });
  expect((await f.init()).owned).toEqual([f.original.id]);
  expect((await fit([4, 3], '')).status).toBe(401);
  expect((await fit([4, 3], f.buyer)).status).toBe(403);
  for (const size of [[4, 5], [5, 3], [0, 3], [4.5, 2], [3], '4x3']) expect((await fit(size)).status).toBe(400);
  await f.kv.set('owned:' + f.owner, '[]');
  expect((await fit([4, 3])).status).toBe(403);
  await f.kv.set('owned:' + f.owner, JSON.stringify([f.original.id]));
  await f.kv.set('hidden:' + f.original.id, '1');
  const results = await Promise.all([fit([4, 3]), fit([4, 3])]);
  expect(results.map(r => r.status)).toEqual([200, 200]);
  const [first, second] = await Promise.all(results.map(r => r.json()));
  expect(first.asset).toMatchObject({ footprint: [4, 3], blueprint: { footprint: [4, 3] }, fittedFrom: f.original.id, hidden: true });
  expect(second.asset.id).toBe(first.asset.id);
  expect((await f.init()).owned).toEqual([f.original.id, first.asset.id]);
  expect((await fit([3, 3], f.owner, first.asset.id)).status).toBe(403);
  expect(await f.kv.get('gold:' + f.owner)).toBe('0');
  expect(await f.kv.get(f.passKey)).toBe(f.pass);
  expect(await f.kv.get('asset:' + f.original.id)).toBe(f.originalData);
  expect(f.generate).not.toHaveBeenCalled();
  expect(f.debit).not.toHaveBeenCalled();
});

it('keeps current unsized orders and earlier ornament corrections outside the manual legacy fit', async () => {
  const f = await fixture('A shop with a balcony');
  const post = (path: string, body: unknown) => f.api.request(path, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  await f.kv.set('gold:' + f.owner, '1000');
  const issued = await post('/assets/create', { prompt: 'A cafe', category: 'building' });
  const { asset } = await issued.json();
  expect(issued.status).toBe(200);
  expect(asset.requestedFootprint).toBeNull();
  expect((await post('/assets/fit', { assetId: asset.id, footprint: [1, 1] })).status).toBe(403);
  await f.kv.set('asset:' + f.original.id, JSON.stringify({ ...f.original, prompt: 'A wooden gladius pendant' }));
  expect((await post('/assets/fit', { assetId: f.original.id, footprint: [1, 1] })).status).toBe(403);
});
