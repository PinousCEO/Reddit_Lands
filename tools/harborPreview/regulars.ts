import type { KeyValueStore } from '../../src/server/ports/kv';
import { islandKey, loadIsland } from '../../src/server/services/islandService';
import { settleIsland } from '../../src/server/services/ecoService';
import { getBuiltinAsset, registerAssets } from '../../src/shared/assets/catalog';
import { makeCustomAsset } from '../../src/shared/assets/custom';
import { lanternSail } from './sculptures';
import type { IslandDTO } from '../../src/shared/api/contracts';
import { loadAssets } from '../../src/server/services/marketService';
import { canPlace, rectOf, validateEdit } from '../../src/shared/world/editor';
import { overlaps } from '../../src/shared/world/land';
import { decodeGrid, getTile, Terrain } from '../../src/shared/world/terrain';
import { HARBOR_POST } from './town';

export const REGULARS_POST = 'locals-harbor';

/** Give the demonstration's two trading neighbours a readable street sign, including on an older preview. */
async function addPreviewSign(kv: KeyValueStore, island: IslandDTO) {
  const key = 'preview:locals-sign';
  if (await kv.get(key)) return;
  await loadAssets(kv, island.objects.map(o => o.assetId));
  const sign = getBuiltinAsset('builtin:signpost')!;
  const grid = decodeGrid(island.grid);
  const candidates = [[31,23], [31,19], [32,22], [30,19]];
  for (const [x, z] of candidates) {
    const o = { id: 'workshop-directions', assetId: sign.id, x: x+.5, z: z+.5, scale: 1, rot: 0 };
    const r = rectOf(o, sign);
    if (island.objects.some(p => overlaps(r, rectOf(p, getBuiltinAsset(p.assetId)!)))) continue;
    if (!canPlace({ grid, objects: island.objects }, sign, r).ok) continue;
    island.objects.push(o);
    island.revision++;
    await kv.set(islandKey(island.id), JSON.stringify(island));
    break;
  }
  await kv.set(key, '1');
}

/** Place the public artwork on a vacant plaza lot, including on an existing local test island. */
async function furnishPlaza(kv: KeyValueStore, island: IslandDTO) {
  await addPreviewSign(kv, island);
  const art = makeCustomAsset('gen:' + lanternSail.slug, 'landmark', lanternSail.geometry, {
    ...lanternSail, creatorId: 't2_AmberHeron', creatorName: 'AmberHeron',
  }, undefined, true);
  registerAssets([art]);
  const designKey = 'asset:' + art.id;
  const encoded = JSON.stringify(art);
  if (await kv.get(designKey) !== encoded) await kv.set(designKey, encoded);
  if (island.objects.some(o => o.id === 'lantern-sail-square')) return;
  await loadAssets(kv, island.objects.map(o => o.assetId));
  const grid = decodeGrid(island.grid);
  for (const [x, z] of [[33,22],[34,22],[33,17],[35,22],[33,16],[36,22]]) {
    const lot = { x0:x, y0:z, w:2, d:2 };
    if (island.claims?.some(c => overlaps(lot, c)) ||
        island.objects.some(o => overlaps(lot, rectOf(o, getBuiltinAsset(o.assetId)!))) ||
        [0,1,2,3].some(i => getTile(grid, x + i % 2, z + Math.floor(i/2)) === Terrain.Road) ||
        !canPlace({grid, objects:island.objects}, art, lot).ok) continue;
    island.objects.push({ id:'lantern-sail-square', assetId:art.id, x:x+1, z:z+1, rot:0, scale:1 });
    island.revision++;
    await kv.set(islandKey(island.id), JSON.stringify(island));
    break;
  }
}

/** Stage two actual trading periods on an isolated copy of the harbor. */
export async function seedRegulars(kv: KeyValueStore, now: number) {
  const previous = await loadIsland(kv, REGULARS_POST);
  if (previous) { await furnishPlaza(kv, previous); return; }
  const base = await loadIsland(kv,HARBOR_POST);
  if (!base) throw Error('Missing harbor');
  await loadAssets(kv,base.objects.map(o => o.assetId));
  const shop = base.objects.find(o => o.id === 'your-workshop')!;
  const near = base.objects.filter(o => o.owner && o.owner !== shop.owner && getBuiltinAsset(o.assetId)?.category === 'building' && !getBuiltinAsset(o.assetId)?.community)
    .sort((a,b) => Math.hypot(a.x-shop.x,a.z-shop.z)-Math.hypot(b.x-shop.x,b.z-shop.z))[0];
  if (!near) throw Error('Missing neighboring storefront');
  const start = now - 19*3_600_000, opened = now - 3*3_600_000;
  const island = {...base, id:REGULARS_POST, name:'Locals Harbor', createdAt:start,
    objects:base.objects.filter(o => o.id !== near.id).filter(o =>
      o.id === shop.id || getBuiltinAsset(o.assetId)?.category !== 'building' || !!getBuiltinAsset(o.assetId)?.community)};
  // Turn the remaining commercial lots into real two-tile townhouses. Population
  // comes from the housing formula, just like homes that players build.
  const housing = base.objects.find(o => getBuiltinAsset(o.assetId)?.community === 'housing');
  if (housing) {
    const def = getBuiltinAsset(housing.assetId)!;
    for (const o of base.objects) {
      if (o === near || island.objects.includes(o)) continue;
      const lot = rectOf(o,getBuiltinAsset(o.assetId)!);
      const [w,d] = def.footprint;
      if (w > lot.w || d > lot.d) continue;
      island.objects.push({ ...o, assetId:def.id, rot:0, scale:1, x:lot.x0+w/2, z:lot.y0+d/2 });
    }
  }
  const grid = decodeGrid(island.grid);
  const issues = validateEdit({grid,objects:[]},{grid,objects:[...island.objects,near]});
  if (issues.length) throw Error(issues.join(', '));
  await kv.set(islandKey(island.id),JSON.stringify(island));
  await settleIsland(kv,island,start);
  await settleIsland(kv,island,opened);
  island.objects.push(near);
  island.revision++;
  await kv.set(islandKey(island.id),JSON.stringify(island));
  await settleIsland(kv,island,opened);
  await furnishPlaza(kv, island);
  const economy = await settleIsland(kv,island,now);
  console.log('[locals preview]',economy.population,'residents; neighboring shops',shop.id,near.id);
}
