import type { KeyValueStore } from '../../src/server/ports/kv';
import type { IslandDTO } from '../../src/shared/api/contracts';
import { getBuiltinAsset } from '../../src/shared/assets/catalog';
import { isShoreHarbor, passengerCrossing } from '../../src/shared/economy/coast';
import { islandEnvironment } from '../../src/shared/economy/environment';
import { placeObject, rectOf, validateEdit } from '../../src/shared/world/editor';
import { overlaps } from '../../src/shared/world/land';
import { decodeGrid, Terrain } from '../../src/shared/world/terrain';
import { loadAssets } from '../../src/server/services/marketService';
import { islandKey, ISLAND_COUNT_KEY } from '../../src/server/services/islandService';
import { settleIsland } from '../../src/server/services/ecoService';
import { validateBusiness } from '../../src/server/services/businessService';
import { noteGrowth } from '../../src/server/services/boardService';
import { mockInterpreter } from '../../src/shared/validation/business';
import { writeBook } from '../../src/server/services/parcelSocialService';
import { tidewaterIsland, tideDesigns } from './tidewater';

export const TWINWATER_POST = 'twinwater-bay';

// Each shop belongs to the actual creator in the seeded community market.
const sites: [string, number, number][] = [
  ['tideclock', 12, 13], ['sailcloth', 26, 19], ['nightglass', 12, 20],
  ['emberware', 7, 16], ['flukefountain', 29, 17], ['meridianorrery', 10, 19],
  ['tinsmithloft', 8, 12], ['netmender', 30, 20], ['beehivehouse', 14, 22],
  ['folioarcade', 30, 16], ['windwardkoi', 13, 11], ['glassfern', 10, 23],
];

export async function seedTwinwater(kv: KeyValueStore, now: number) {
  if (await kv.get(islandKey(TWINWATER_POST))) return;
  const start = now - 22 * 60_000;
  const island: IslandDTO = { ...tidewaterIsland(start), id: TWINWATER_POST, name: 'Twinwater Bay' };
  const grid = decodeGrid(island.grid);
  const lots = island.claims!;
  lots.find(l => l.id === 'lot-otter-quay')!.askingPrice = 1200;
  const west = island.objects.find(o => o.id === 'otter-quay')!;
  // Find a berth with a real walking entrance on the eastern shore and a navigable channel.
  const pier = getBuiltinAsset(west.assetId)!;
  for (let z = 11; z < 24 && !island.passengerTerminals; z++) {
    for (let x = 24; x <= 32 && !island.passengerTerminals; x++) {
      for (const quarterTurns of [1, 0]) {
        const next = placeObject({ grid, objects: island.objects }, { id:'east-quay', assetId:pier.id, x0:x, y0:z, quarterTurns });
        if (!next) continue;
        const boat = next.objects.at(-1)!;
        Object.assign(boat, { owner:'t2_AzureHeron', ownerName:'AzureHeron' });
        const rect = rectOf(boat, pier);
        if (lots.some(l => overlaps(l, rect))) continue;
        const test = { ...island, objects: next.objects };
        if (!isShoreHarbor(test, boat) || !islandEnvironment(test).forObject(boat).travel.slice(3).some(n => n >= 0)) continue;
        test.passengerTerminals = [west.id, boat.id];
        if (!passengerCrossing(test)) continue;
        island.objects = test.objects;
        island.passengerTerminals = test.passengerTerminals;
        lots.push({ id:'east-terminal', ...rect, owner:boat.owner!, ownerName:boat.ownerName! });
        break;
      }
    }
  }
  if (!island.passengerTerminals) throw Error('Twinwater has no eastern ferry landing');
  const assets = await loadAssets(kv, sites.map(([id]) => 'gen:' + id));
  for (const [slug, cx, cz] of sites) {
    const asset = assets.find(a => a.id === 'gen:' + slug);
    if (!asset?.creatorId || !asset.creatorName) throw Error('Missing community design ' + slug);
    const [w, d] = asset.footprint;
    const candidates = Array.from({ length: grid.tiles.length }, (_, i) => ({ x:i % grid.width, z:Math.floor(i / grid.width) }))
      .filter(p => cx < 20 ? p.x < 19 : p.x > 23)
      .sort((a,b) => Math.hypot(a.x+w/2-cx,a.z+d/2-cz) - Math.hypot(b.x+w/2-cx,b.z+d/2-cz));
    let built = false;
    for (const {x,z} of candidates) {
      const rect = { x0:x, y0:z, w, d };
      if (lots.some(l => overlaps(l,rect))) continue;
      if (grid.tiles.some((t,i) => t === Terrain.Road && i%grid.width >= x && i%grid.width < x+w && Math.floor(i/grid.width) >= z && Math.floor(i/grid.width) < z+d)) continue;
      const next = placeObject({ grid, objects:island.objects }, { id:slug, assetId:asset.id, x0:x, y0:z, quarterTurns:0 });
      if (!next) continue;
      const object = next.objects.at(-1)!;
      object.owner = asset.creatorId; object.ownerName = asset.creatorName;
      island.objects = next.objects;
      lots.push({ id:'plot-'+slug, ...rect, owner:asset.creatorId, ownerName:asset.creatorName,
        ...(slug === 'netmender' ? { askingPrice:2200 } : {}) });
      if (slug === 'emberware') object.sale = { sellerId:asset.creatorId, price:1400, listedRevision:1 };
      built = true;
      break;
    }
    if (!built) throw Error('No lot for ' + slug);
  }
  const lodge = island.objects.find(o => o.id === 'overwater-inn')!;
  island.rental = { objectId:lodge.id, landlord:lodge.owner!, landlordName:lodge.ownerName!, price:180 };
  // Title belongs to the deed; the operating license can belong to its daily tenant.
  delete lodge.owner; delete lodge.ownerName;
  const problems = validateEdit({ grid,objects:[] },{ grid,objects:island.objects });
  if (problems.length) throw Error(problems.join(', '));
  await kv.set(islandKey(island.id), JSON.stringify(island));
  const license = await validateBusiness(kv, mockInterpreter, island,
    { id:island.rental.landlord, name:island.rental.landlordName }, { objectId:lodge.id, description:tideDesigns[1].prompt }, () => start);
  if (!license.ok) throw Error(license.message);
  await writeBook(kv, island.id, { id:island.rental.landlord,name:island.rental.landlordName }, 'land','intro',
    { claimId:'lot-overwater-inn', requestId:'twinwater-inn-intro', text:'Run Tideglass Lodge for a day. The ferry brings guests across the bay.' }, start);
  await kv.incrBy(ISLAND_COUNT_KEY,1);
  await settleIsland(kv,island,start);
  await noteGrowth(kv,island.id,await settleIsland(kv,island,now));
}
