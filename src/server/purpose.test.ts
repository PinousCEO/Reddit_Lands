import { expect, it } from 'vitest';
import type { CreateAssetResponse, EconomyResponse, SaveIslandResponse } from '../shared/api/contracts';
import { makeCustomAsset } from '../shared/assets/custom';
import { cleanPurpose, communityResidents, guessPurpose } from '../shared/assets/purpose';
import { isWearableOrnament, mockCharmStyle } from '../shared/assets/ornament';
import { createMockGenerator, createOpenAiGenerator } from './adapters/providers';
import { designPurpose, generateDesign } from './services/marketService';
import { amenityOf } from '../shared/economy/amenity';
import { designGold } from '../shared/economy/benchmarks';
import { placeObject, type EditState } from '../shared/world/editor';
import { decodeGrid, encodeGrid, Terrain } from '../shared/world/terrain';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import type { AssetGenerator } from './ports/providers';
import { createIsland, storeIsland } from './services/islandService';

it('judges what a description is from its words, in English and Korean', () => {
  expect(guessPurpose('A high school with a clock over the door', [3, 2])).toEqual({ category: 'building', community: 'school' });
  expect(guessPurpose('하이스쿨', [3, 3])).toEqual({ category: 'building', community: 'school' });
  expect(guessPurpose('a small house with a red roof', [2, 2])).toEqual({ category: 'building', community: 'housing' });
  expect(guessPurpose('a cozy bakery', [2, 2])).toEqual({ category: 'building' });
  // A part of a place is that part.
  expect(guessPurpose('스쿨 정문', [3, 1])).toEqual({ category: 'decor' });
  expect(guessPurpose('school gate', [3, 1])).toEqual({ category: 'decor' });
  expect(guessPurpose('a lighthouse of white marble', [2, 2])).toEqual({ category: 'landmark' });
  expect(guessPurpose('a pink cherry blossom tree', [1, 1])).toEqual({ category: 'nature' });
  // A tea house and a lighthouse are not homes.
  expect(guessPurpose('a tea shop in an old house', [2, 2]).community).toBeUndefined();
});

it('accepts only known kinds from a model and keeps the subject on a large lot', () => {
  expect(cleanPurpose({ category: 'building', community: 'school' })).toEqual({ category: 'building', community: 'school' });
  expect(cleanPurpose({ category: 'building', community: 'none' })).toEqual({ category: 'building' });
  expect(cleanPurpose({ category: 'decor', community: 'school' })).toEqual({ category: 'decor' });
  expect(cleanPurpose({ category: 'bank', community: 'school' })).toBeUndefined();
  expect(cleanPurpose('building')).toBeUndefined();
  expect(guessPurpose('a tree', [3, 1])).toEqual({ category: 'nature' });
  expect(guessPurpose('a bench', [5, 5])).toEqual({ category: 'decor' });
  expect(guessPurpose('a lighthouse', [5, 5])).toEqual({ category: 'landmark' });
  expect(guessPurpose('a sundial', [5, 5])).toEqual({ category: 'decor' });
});

it('makes the requested accessory even if an older Studio receipt already called it a building', async () => {
  const prompt = '목재 글라디우스 장신구';
  const order = { prompt, category: 'building' as const, lot: [5,5] as [number,number], price: 50, daily: false };
  const generator = createMockGenerator();
  expect(await designPurpose(generator, order)).toEqual({ category: 'decor' });
  const asset = await generateDesign(createMemoryKv(), generator, { id: 'owner', name: 'Owner' }, order, { category: 'building', community: 'housing' });
  expect(asset).toMatchObject({ category: 'decor', amenity: 'art', footprint: [1,1] });
  expect(asset.blueprint).toBeUndefined();
  expect(asset.community).toBeUndefined();
  expect(asset.recipe?.parts.some(p => p.shape === 'extrude' && (p.points?.length ?? 0) >= 6)).toBe(true);
  expect(asset.recipe?.parts.some(p => p.shape === 'tube' && (p.points?.length ?? 0) >= 6)).toBe(true);
  expect(asset.recipe?.parts.some(p => p.shape === 'torus')).toBe(true);
});

it('separates jewelry from venues, signs, and nautical motifs', () => {
  for (const subject of ['목재 글라디우스 장신구', '나뭇잎 브로치', '카페 앞에 걸 나무 펜던트', '유람선 모양 목걸이', 'a wooden gladius charm for my shop', 'a pendant in the shape of a house']) {
    expect(isWearableOrnament(subject), subject).toBe(true);
    expect(guessPurpose(subject, [5,5]).category, subject).toBe('decor');
  }
  for (const shop of ['목재 장신구를 파는 상점', '목걸이 가게', '유리 장신구 공방', 'a jewelry shop with a wooden sign', 'a shop selling bracelets']) {
    expect(isWearableOrnament(shop), shop).toBe(false);
    expect(guessPurpose(shop, [2,2]).category, shop).toBe('building');
  }
  expect(guessPurpose('목재 장신구를 파는 상점').category).toBe('building');
  expect(guessPurpose('a shop selling bracelets').category).toBe('building');
  expect(isWearableOrnament('장신구 가게 간판')).toBe(false);
});

it('asks the AI for a wood-finished gladius pendant and rejects an unrelated building response', async () => {
  const prompt = '목재 글라디우스 장신구';
  let reply: unknown = { ...mockCharmStyle(prompt), finish: 'walnut', grip: 'beaded' };
  const model = createOpenAiGenerator('fixture', 'stub', async (_url, init) => {
    const request = JSON.parse(init.body);
    const schema = request.response_format.json_schema;
    expect(schema).toMatchObject({ name: 'carved_pendant', strict: true });
    expect(schema.schema.properties.finish.enum).toEqual(['maple','cherry','walnut']);
    expect(request.messages.at(-1).content).toContain(prompt);
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(reply) } }] }) };
  });
  const order = { prompt, lot: [5,5] as [number,number], price: 5, daily: false };
  const purpose = await designPurpose(model, order);
  const make = () => generateDesign(createMemoryKv(), model, { id: 'owner', name: 'Owner' }, order, purpose);
  const asset = await make();
  expect(asset).toMatchObject({ category: 'decor', footprint: [1,1], amenity: 'art' });
  expect(asset.recipe?.parts.filter(p => p.shape === 'sphere').length).toBeGreaterThanOrEqual(5);
  reply = { volumes: [{ roof: 'gable' }] };
  await expect(make()).rejects.toThrow(/pendant/);
});

it('charges by the lot, whatever the thing turns out to be', () => {
  expect(designGold('a gate', [1, 1])).toBe(5);
  expect(designGold('a gate', [3, 1])).toBe(10);
  expect(designGold('a school', [3, 2])).toBe(25);
  expect(designGold('a school', [4, 3])).toBe(50);
  expect(designGold('cola vending machine', [3, 3])).toBe(5);
});

it('a gate asked for on three tiles spans them instead of standing as a door in the middle', () => {
  // What a careless generator returns: a one-tile door on the 3 x 1 lot.
  const door = { footprint: [3, 1], parts: [
    { shape: 'box', pos: [-0.4, 0.8, 0], size: [0.15, 1.6, 0.15], color: '#8a6a4c' },
    { shape: 'box', pos: [0.4, 0.8, 0], size: [0.15, 1.6, 0.15], color: '#8a6a4c' },
    { shape: 'box', pos: [0, 1.65, 0], size: [1, 0.15, 0.2], color: '#d9826a' },
  ] };
  const gate = makeCustomAsset('gen:gate', 'decor', door, { prompt: 'school gate', creatorId: 'u', creatorName: 'U', footprint: [3, 1] });
  expect(gate.footprint).toEqual([3, 1]);
  const xs = gate.recipe!.parts.flatMap(p => [p.pos[0] - p.size[0] / 2, p.pos[0] + p.size[0] / 2]);
  expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(2);
  // Something already made to size is left as it is.
  const wide = makeCustomAsset('gen:wide', 'decor', { footprint: [3, 1], parts: [{ shape: 'box', pos: [0, 0.5, 0], size: [2.8, 1, 0.2], color: '#8a6a4c' }] },
    { prompt: 'fence', creatorId: 'u', creatorName: 'U', footprint: [3, 1] });
  expect(wide.recipe!.parts[0].size).toEqual([2.8, 1, 0.2]);
});

const world = async (generator?: AssetGenerator) => {
  const kv = createMemoryKv();
  const island = createIsland('t3_school', 1000);
  const grid = decodeGrid(island.grid);
  for (let y = 4; y < 15; y++) for (let x = 4; x < 15; x++) grid.tiles[y * grid.width + x] = Terrain.Road;
  const cleared = { ...island, objects: island.objects.filter(o => o.x < 4 || o.x > 15 || o.z < 4 || o.z > 15), grid: encodeGrid(grid) };
  await storeIsland(kv, cleared);
  const api = createApi({ kv, openBuild: () => true, now: () => 1000, ...(generator ? { generator } : {}),
    getContext: () => ({ userId: 'owner', username: 'Owner', postId: island.id, subredditName: 'sub' }) });
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await api.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(res.status).toBe(200);
    return await res.json() as T;
  };
  const economy = async () => ((await (await api.request('/economy')).json()) as EconomyResponse).economy;
  return { island: cleared, grid, post, economy, api };
};

it('a school is judged from its description, sells nothing and brings residents', async () => {
  const w = await world();
  const before = await w.economy();
  // No category is sent: the player only describes it.
  const made = await w.post<CreateAssetResponse>('/assets/create', { prompt: 'A high school with a clock over the door', footprint: [3, 2] });
  expect(made.asset).toMatchObject({ category: 'building', community: 'school', footprint: [3, 2] });
  expect(made.charged).toBe(25);
  const state: EditState = { grid: w.grid, objects: w.island.objects };
  const placed = placeObject(state, { id: 'school', assetId: made.asset.id, x0: 6, y0: 6, quarterTurns: 0 });
  expect(placed).toBeTruthy();
  await w.post<SaveIslandResponse>('/island/save', { revision: w.island.revision, grid: w.island.grid, objects: placed!.objects });
  const after = await w.economy();
  const school = after.places.find(p => p.objectId === 'school')!;
  // It was not opened as a shop, and it is named as what it is.
  expect(school).toMatchObject({ licensed: false, community: 'school', offers: [] });
  expect(school.residents).toBeGreaterThan(0);
  expect(after.population - before.population).toBe(school.residents);
  // At least what the rule for its size promises; being a sight as well adds a few more.
  expect(school.residents).toBeGreaterThanOrEqual(communityResidents(made.asset));

  // A school is not a bookshop: its owner cannot open a business in it, whatever they write.
  const sell = await w.api.request('/business/validate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ objectId: 'school', description: 'We sell books and pencils.' }) });
  expect(sell.status).toBe(403);
  expect((await w.api.request('/business/school')).status).toBe(403);
  expect((await w.economy()).places.find(p => p.objectId === 'school')).toMatchObject({ licensed: false, offers: [] });
});

it('uses the model\'s judgment when it is a known kind and its own rules when it is not', async () => {
  const model = (answer: unknown): AssetGenerator => ({ name: 'fixture', isMock: true, classify: async () => answer,
    generate: async (_prompt, category) => (category === 'building' ? { footprint: [2, 2] } : { footprint: [2, 2], parts: [{ shape: 'box', pos: [0, 0.5, 0], size: [1, 1, 1], color: '#aaaaaa' }] }) });
  const judged = await (await world(model({ category: 'building', community: 'health' }))).post<CreateAssetResponse>('/assets/create', { prompt: 'Sunrise', footprint: [2, 2] });
  expect(judged.asset).toMatchObject({ category: 'building', community: 'health' });
  const nonsense = await (await world(model({ category: 'casino', community: 'school', coins: 1e9 }))).post<CreateAssetResponse>('/assets/create', { prompt: 'a bed of tulips', footprint: [1, 1] });
  expect(nonsense.asset.category).toBe('nature');
  expect(nonsense.asset.community).toBeUndefined();
});

it('something made to advertise a shop is a sign, not a shop, on any lot a player marks', async () => {
  for (const prompt of ['우리 가게 홍보물', '카페 광고판', '빵집 입간판', '우리 식당 포스터', 'a poster for my bakery', 'promo banner for our shop', 'an ad for the cafe']) {
    for (const lot of [[1, 1], [2, 1], [2, 2], [3, 2]] as [number, number][]) expect(guessPurpose(prompt, lot), `${prompt} on ${lot}`).toMatchObject({ category: 'decor' });
  }
  // A shop stays a shop when nothing says it is an advert.
  expect(guessPurpose('우리 가게', [2, 2])).toEqual({ category: 'building' });
  // Through the API with the keyword generator, as on Reddit before an AI key is set: a board on posts that advertises.
  const w = await world();
  const made = await w.post<CreateAssetResponse>('/assets/create', { prompt: '우리 가게 홍보물', footprint: [2, 2] });
  expect(made.asset.category).toBe('decor');
  expect(made.asset.community).toBeUndefined();
  expect(amenityOf(made.asset)).toBe('advert');
});

it('creates and prices a wearable independently of the selected plot while an actual jewelry store gets a blueprint', async () => {
  const w = await world();
  const { asset, charged } = await w.post<CreateAssetResponse>('/assets/create', {
    prompt: '목재 글라디우스 장신구', footprint: [5, 5], category: 'building',
  });
  expect(charged).toBe(designGold('pendant', [1, 1]));
  expect(asset).toMatchObject({ category: 'decor', amenity: 'art', footprint: [1, 1] });
  expect(asset.blueprint).toBeUndefined();
  expect(asset.recipe!.parts.length).toBeGreaterThan(6);
  const shop = await w.post<CreateAssetResponse>('/assets/create', { prompt: '목재 글라디우스 장신구를 파는 가게', footprint: [2, 2] });
  expect(shop.asset).toMatchObject({ category: 'building', footprint: [2, 2] });
  expect(shop.asset.blueprint?.volumes.length).toBeGreaterThan(0);
});
