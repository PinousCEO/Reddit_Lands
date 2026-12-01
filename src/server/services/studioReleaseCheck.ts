import type { KeyValueStore } from '../ports/kv';
import { TEST_PLAYER_SLOTS, testIdentity } from '../../shared/api/testPlayers';
import { getBuiltinAsset, type AssetDef } from '../../shared/assets/catalog';
import { isMuseumDesign } from '../../shared/assets/purpose';
import type { IslandDTO } from '../../shared/api/contracts';
import { createMemoryKv } from '../adapters/memoryKv';
import { businessRecordKey, getBusiness } from './businessService';
import { collectBusinesses, settleIsland } from './ecoService';
import { BENCHMARK_KEY } from './benchmarkService';
import type { AssetGenerator } from '../ports/providers';
import { placeObject, rectOf } from '../../shared/world/editor';
import { canClaim } from '../../shared/world/land';
import { Terrain, decodeGrid } from '../../shared/world/terrain';
import { writtenDesignFootprint } from '../../shared/economy/benchmarks';
import { createApi } from '../app';
import { createIsland, islandKey, loadIsland } from './islandService';
import { ownedAssetIds } from './marketService';
import type { StudioJobs } from './studioJobs';

// A non-Reddit identity with a private collection. Never list the QA design or place it on a player island.
const tester = { id: 'qa_studio_delivery', name: 'Studio release check' };
const ornamentPrompt = '목재 글라디우스 장신구';
export const studioCheckKey = (receipt: string): string => `studio:job:${tester.id}:${receipt}`;

/** Report only totals for this private island; leave player jobs and wallets untouched. */
export const inspectStudioDeliveries = async (kv: KeyValueStore, postId: string): Promise<void> => {
  const island = await loadIsland(kv, postId);
  if (!island) return;
  const owners = new Set<string>(island.claims?.map(c => c.owner));
  for (const object of island.objects) if (object.owner) owners.add(object.owner);
  for (const id of [...owners]) {
    if (/^t2_[a-z0-9]+$/i.test(id)) for (const slot of TEST_PLAYER_SLOTS) owners.add(testIdentity({ userId: id, username: '' }, slot).userId);
  }
  const placed = new Set(island.objects.map(o => o.assetId));
  const totals = { queued: 0, generating: 0, failed: 0, savedOnIsland: 0, designOnly: 0 };
  const latest = await kv.getMany([...owners].slice(0, 24).map(owner => 'studio:latest:' + owner));
  const receipts = await kv.getMany(latest.filter((key): key is string => !!key));
  const ready = [];
  for (const raw of receipts) {
    if (!raw) continue;
    const job = JSON.parse(raw) as { status: string; assetId?: string; site?: { w: number; d: number }; order: { prompt: string; lot?: number[] } };
    if (job.status === 'ready' && job.assetId) {
      totals[placed.has(job.assetId) ? 'savedOnIsland' : 'designOnly']++;
      ready.push({ id: job.assetId, site: job.site, order: job.order });
    }
    else if (job.status === 'queued' || job.status === 'generating' || job.status === 'failed') totals[job.status]++;
  }
  const issued = await kv.getMany(ready.map(job => 'asset:' + job.id));
  const sizes: Record<string, number> = {};
  ready.forEach(({ site, order }, i) => {
    if (!issued[i]) return;
    const asset = JSON.parse(issued[i]!) as AssetDef;
    const key = [
      'written=' + (writtenDesignFootprint(order.prompt)?.join('x') ?? 'unspecified'),
      'order=' + (order.lot?.join('x') ?? 'unsized'), 'site=' + (site ? site.w + 'x' + site.d : 'none'),
      'issued=' + asset.footprint.join('x'),
    ].join(' ');
    sizes[key] = (sizes[key] ?? 0) + 1;
  });
  console.log('Private island latest Studio receipts', JSON.stringify({ ...totals, sizes }));
  await inspectPlacedMuseums(kv, island);
  await inspectFootfall(kv, island);
};

/** Replay today's books in memory and print why each place is or is not visited. No player names leave the check. */
async function inspectFootfall(kv: KeyValueStore, island: IslandDTO) {
  const sample = createMemoryKv();
  const copy = async (keys: string[]) => {
    const values = await kv.getMany(keys);
    for (const [i, raw] of values.entries()) if (raw) await sample.set(keys[i], raw);
  };
  await copy([
    islandKey(island.id), `eco:${island.id}`, BENCHMARK_KEY,
    ...new Set(island.objects.map(o => o.assetId).filter(id => id.startsWith('gen:')).map(id => 'asset:' + id)),
    ...island.objects.map(o => businessRecordKey(island.id, o.id)),
  ]);
  const economy = await settleIsland(sample, island, Date.now());
  const businesses = await collectBusinesses(sample, island);
  console.log('Private island footfall', JSON.stringify({ population: economy.population, day: economy.event, places: economy.places.length }));
  for (const place of economy.places) {
    const object = island.objects.find(o => o.id === place.objectId);
    const asset = object && getBuiltinAsset(object.assetId);
    const sim = businesses.find(b => b.objectId === place.objectId);
    if (!object || !asset || (!object.owner && !place.visitorsToday)) continue;
    console.log('  place', JSON.stringify({
      name: place.label ?? place.name, kind: asset.category, lot: asset.footprint.join('x'), owned: !!place.operatorId,
      ...(asset.marine ? { vessel: asset.marine.kind, moored: !!asset.onWater } : {}),
      open: place.licensed, attraction: place.attraction, quality: place.quality, visitors: place.visitorsToday, sales: place.salesToday,
      revenue: place.revenueToday, homesInReach: place.reachableHomes, access: sim?.environment?.access ?? null,
      boost: place.boost, offers: place.offers.map(o => `${o.name} ${o.mode} ${o.price} sold ${o.soldToday}/${o.dailyLimit}`),
      ranges: sim?.offers.map(o => o.priceRange.join('..')), feedback: place.customerFeedback.map(f => `${f.reason} ${f.count}`),
    }));
    if (place.reachableHomes < 100 && object.owner) for (const row of groundAround(island, object)) console.log('    ' + row);
  }
}

/** The tiles around a place: ~ sea, # the place, B another building, t nature, d decor, . ground a resident can reach from a home, _ ground they cannot. */
function groundAround(island: IslandDTO, place: IslandDTO['objects'][number]): string[] {
  const { tiles, width, height } = decodeGrid(island.grid);
  const mark = new Array<string>(tiles.length).fill('');
  for (let i = 0; i < tiles.length; i++) if (tiles[i] === Terrain.Sea) mark[i] = '~';
  const homes: number[] = [];
  const fill = (object: IslandDTO['objects'][number], sign: string, around?: number[]) => {
    const asset = getBuiltinAsset(object.assetId);
    if (!asset || (asset.walkable && sign !== '#') || asset.onWater) return;
    const r = rectOf(object, asset);
    for (let y = r.y0 - 1; y <= r.y0 + r.d; y++) for (let x = r.x0 - 1; x <= r.x0 + r.w; x++) {
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const within = x >= r.x0 && y >= r.y0 && x < r.x0 + r.w && y < r.y0 + r.d;
      if (within) mark[y * width + x] = sign;
      else if (around && (x >= r.x0 && x < r.x0 + r.w) !== (y >= r.y0 && y < r.y0 + r.d)) around.push(y * width + x);
    }
  };
  for (const object of island.objects) {
    const asset = getBuiltinAsset(object.assetId);
    if (!asset) continue;
    const home = asset.id === 'builtin:cottage' || asset.id === 'builtin:townhouse' || !!asset.community;
    fill(object, object.id === place.id ? '#' : asset.category === 'nature' ? 't' : asset.category === 'decor' ? 'd' : 'B', home ? homes : undefined);
  }
  const reached = new Uint8Array(tiles.length);
  const queue = homes.filter(i => !mark[i]);
  for (const i of queue) reached[i] = 1;
  for (let head = 0; head < queue.length; head++) {
    const x = queue[head] % width, y = Math.floor(queue[head] / width);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy, next = ny * width + nx;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height || mark[next] || reached[next]) continue;
      reached[next] = 1;
      queue.push(next);
    }
  }
  const asset = getBuiltinAsset(place.assetId)!;
  const r = rectOf(place, asset);
  const rows: string[] = [];
  for (let y = Math.max(0, r.y0 - 4); y < Math.min(height, r.y0 + r.d + 4); y++) {
    let row = '';
    for (let x = Math.max(0, r.x0 - 4); x < Math.min(width, r.x0 + r.w + 4); x++) row += mark[y * width + x] || (reached[y * width + x] ? '.' : '_');
    rows.push(row);
  }
  return rows;
}

/** Replay existing museum records in memory. Only the number of usable venues leaves the check. */
async function inspectPlacedMuseums(kv: KeyValueStore, island: IslandDTO) {
  const ids = [...new Set(island.objects.map(o => o.assetId).filter(id => id.startsWith('gen:')))];
  const designs = await kv.getMany(ids.map(id => 'asset:' + id));
  const sample = createMemoryKv();
  const museumIds = new Set<string>();
  for (const raw of designs) {
    if (!raw) continue;
    const asset = JSON.parse(raw) as AssetDef;
    if (!isMuseumDesign(asset)) continue;
    await sample.set('asset:' + asset.id, raw);
    museumIds.add(asset.id);
  }
  const museums = island.objects.filter(o => museumIds.has(o.assetId));
  let editable = 0;
  if (museums.length) {
    const copy = { ...island, objects: museums };
    await sample.set(islandKey(island.id), JSON.stringify(copy));
    const keys = museums.map(o => businessRecordKey(copy.id, o.id));
    const records = await kv.getMany(keys);
    for (const [i, raw] of records.entries()) if (raw) await sample.set(keys[i], raw);
    const economy = await settleIsland(sample, copy, Date.now());
    for (const place of economy.places) {
      if (!place.operatorId || !place.offers.some(o => o.mode === 'admission')) continue;
      const r = await getBusiness(sample, copy, place.objectId, place.operatorId);
      if (r.ok && r.business.canOperate && r.business.maxStaff > 0 &&
          r.business.report.approved.some(o => o.mode === 'admission' && o.priceRange[0] === 0 && o.priceRange[1] > 0)) editable++;
    }
  }
  console.log('Private island museum snapshot', JSON.stringify({ placed: museums.length, ticketsAndStaff: editable }));
}

export const startStudioCheck = async (jobs: StudioJobs, receipt: string): Promise<void> => {
  const ornament = receipt.startsWith('qa_ornament_');
  const job = await jobs.enqueue(tester, {
    requestId: receipt,
    prompt: ornament ? ornamentPrompt : '산호색 굴뚝이 달린 흰색 이층 유람선',
    footprint: ornament ? [5, 5] : [4, 2],
  });
  console.log('Studio release check accepted:', job.status, job.status === 'error' ? job.code : job.id);
};

/** Show the real reviewer a known wrong object for the same request. This check creates no design or payment. */
export const checkStudioReviewControl = async (kv: KeyValueStore, generator: AssetGenerator, receipt: string): Promise<void> => {
  const cafe = getBuiltinAsset('builtin:cafe');
  if (!cafe || generator.isMock || !generator.review) throw new Error('Visual review control requires a café and a live reviewer');
  const key = 'selftest:studio:visual-control:' + receipt;
  if (!await kv.setIfAbsent(key, 'running')) return;
  let verdict = 'ERROR';
  try {
    const result = await generator.review(ornamentPrompt, cafe);
    verdict = result.matches ? 'FAIL' : 'PASS';
  } finally {
    await kv.set(key, verdict);
    console.log('Studio visual review control', verdict, 'cafe for charm, reviewer', generator.name);
  }
};

const verifySave = async (kv: KeyValueStore, receipt: string, asset: AssetDef): Promise<boolean> => {
  const postId = 'selftest_' + receipt;
  const island = await loadIsland(kv, postId) ?? createIsland(postId, Date.now());
  if (island.objects.some(o => o.assetId === asset.id && o.owner === tester.id)) return true;
  await kv.setIfAbsent(islandKey(postId), JSON.stringify(island));
  const api = createApi({ kv, getContext: () => ({ postId, userId: tester.id, username: tester.name, subredditName: 'selftest' }) });
  const post = (path: string, body: object) => api.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const grid = decodeGrid(island.grid);
  const state = { grid, objects: island.objects };
  const [w, d] = asset.footprint;
  for (let y0 = 2; y0 < grid.height - d; y0++) for (let x0 = 2; x0 < grid.width - w; x0++) {
    const rect = { x0, y0, w, d };
    const saved = placeObject(state, { id: 'qa-object', assetId: asset.id, x0, y0, quarterTurns: 0 });
    if (!saved || !canClaim(grid.width, island.objects, island.claims ?? [], rect, tester.id).ok) continue;
    const claim = await post('/land/buy', { revision: island.revision, ...rect });
    if (!claim.ok) return false;
    const claimed = await claim.json();
    const result = await post('/island/save', { revision: claimed.island.revision, grid: island.grid, objects: saved.objects });
    return result.ok && !!(await loadIsland(kv, postId))?.objects.some(o => o.assetId === asset.id && o.owner === tester.id);
  }
  return false;
};

export const reportStudioCheck = async (jobs: StudioJobs, kv: KeyValueStore, receipt: string): Promise<void> => {
  const job = await jobs.get(tester.id, receipt);
  if (job?.status !== 'ready') {
    console.log('Studio release check:', job?.status ?? 'missing', job?.phase ?? '', job?.error?.code ?? '');
    return;
  }
  const asset = job.result?.asset;
  const owned = !!asset && (await ownedAssetIds(kv, tester.id)).includes(asset.id);
  const model = asset?.marine;
  const saved = owned && asset ? await verifySave(kv, receipt, asset) : false;
  if (receipt.startsWith('qa_ornament_')) {
    const parts = asset?.recipe?.parts ?? [];
    const ornament = asset?.category === 'decor' && asset.amenity === 'art' && !asset.blueprint &&
      asset.footprint.every(n => n === 1) && parts.filter(p => p.shape === 'extrude').length >= 2 &&
      parts.some(p => p.shape === 'torus') && parts.some(p => p.shape === 'tube' && (p.points?.length ?? 0) >= 6);
    const reviewed = !receipt.startsWith('qa_ornament_review_') || !!asset?.visualReview?.model;
    console.log('Studio ornament check', saved && ornament && reviewed ? 'PASS' : 'FAIL', JSON.stringify({
      id: asset?.id, category: asset?.category, footprint: asset?.footprint, parts: parts.length, owned, saved, visualReviewer: asset?.visualReview?.model, charged: job.result?.charged,
    }));
    // Only the isolated release sample is exported so its exact Reddit geometry can be rendered for review.
    if (ornament && saved) parts.forEach((part, i) => console.log('Studio QA ornament part', i, JSON.stringify(part)));
    return;
  }
  const passed = saved && model?.kind === 'liner' && model.decks >= 2 && model.sections.length === 5;
  console.log('Studio release check', passed ? 'PASS' : 'FAIL',
    JSON.stringify({ id: asset?.id, owned, saved, kind: model?.kind, decks: model?.kind === 'liner' ? model.decks : null, footprint: asset?.footprint, charged: job.result?.charged }));
};
