import type { IslandDTO } from '../../src/shared/api/contracts';
import { getBuiltinAsset, registerAssets, type AssetDef } from '../../src/shared/assets/catalog';
import type { Prim } from '../../src/shared/assets/recipe';
import { TIDEWATER_POST } from '../../src/shared/economy/coast';
import { encodeGrid, createGrid, setTile, Terrain } from '../../src/shared/world/terrain';
import { validateEdit, rectOf } from '../../src/shared/world/editor';
import type { PlacedObject } from '../../src/shared/world/islandGenerator';
import { GAME_CONFIG } from '../../src/shared/config/gameConfig';
import { mockInterpreter } from '../../src/shared/validation/business';
import { businessRecordKey, validateBusiness } from '../../src/server/services/businessService';
import { islandKey, ISLAND_COUNT_KEY } from '../../src/server/services/islandService';
import type { KeyValueStore } from '../../src/server/ports/kv';
import { recordDailyVisit } from '../../src/server/services/dailyService';

import { netPen, tideglassLodge } from './tidewaterModels';

const brass = '#f0b853', jade = '#409c97';
const beam = (pos: Prim['pos'], size: Prim['size'], color: string): Prim => ({ shape: 'box', pos, size, color });
const fin: Prim[] = [beam([0,.14,0],[1.6,.28,1.2],'#758d91')];
for (let i=0;i<3;i++) fin.push({ shape:'tube', size:[1,1,1], pos:[-.5+i*.48,.2,0],
  points:[[0,0,0],[-.12,.53,0],[.13,1.12+i*.2,0],[.44,1.35+i*.21,0],[.55,1.1+i*.24,0]], radius:.13,
  color: [jade,brass,'#73b8bf'][i] });
const model = (id:string, name:string, role: AssetDef['coastalUse'], footprint: [number,number], geometry:Prim[]): AssetDef => ({
  id:'gen:'+id, name, coastalUse:role, category:'infrastructure', footprint, onWater:true, fitModelToFootprint:true,
  cost:1200, walkable:false, scaleRange:[1,1], recipe:{version:1,footprint,parts:geometry},
});
export const tideDesigns: AssetDef[] = [
  model('tidalnetpen','Tidal net pen','fishery',[3,2],netPen()),
  { id:'gen:tidewaterinn', name:'Tideglass Water Lodge', category:'building', footprint:[3,3],
    cost:2600,scaleRange:[.9,1.15],walkable:false,fitModelToFootprint:true,blueprint:tideglassLodge(),
    onWater:true, coastalUse:'lodging', prompt:'An overwater inn with guest rooms for overnight stays.' },
  model('wavechoir','The Wave Choir','sculpture',[2,2],fin),
];

const me = {owner:'t2_dev', ownerName:'dev_builder'};
const neighbor = {owner:'t2_CoralOtter', ownerName:'CoralOtter'};
export function tidewaterIsland(now:number): IslandDTO {
  registerAssets(tideDesigns);
  const grid = createGrid(40,40);
  for (let z=1;z<39;z++) for (let x=1;x<39;x++) {
    const d = Math.min(Math.hypot((x-11)/8,(z-17)/11),Math.hypot((x-29)/6,(z-19)/8));
    if (d<=1) setTile(grid,x,z,d>.83?Terrain.Sand:Terrain.Grass);
  }
  for (let z=11;z<=23;z++) { setTile(grid,11,z,Terrain.Road); setTile(grid,29,z,Terrain.Road); }
  const objects: PlacedObject[] = [];
  function put(id:string, assetId:string,x:number,z:number, owner?:typeof me,rot=0) {
    objects.push({id,assetId,x,z,rot,scale:1,...owner});
  }
  put('net-pen',tideDesigns[0].id,22.5,22,me);
  put('overwater-inn',tideDesigns[1].id,28.5,28.5,neighbor);
  put('wave-choir',tideDesigns[2].id,35,24,me);
  put('otter-quay','builtin:pier',20,14.5,neighbor,Math.PI/2);
  for (const [i,[x,z]] of [[8,13],[14,16],[9,22],[27,15],[32,19],[27,22]].entries())
    put('home-'+i,'builtin:cottage',x,z);
  for (const [i,[x,z]] of [[7,17],[12,9],[15,21],[7,23],[31,13],[25,18],[31,24],[11,25]].entries())
    put('grove-'+i,'builtin:tree_round',x+.5,z+.5);
  const errors=validateEdit({grid,objects:[]},{grid,objects});
  if(errors.length) throw new Error('Tidewater lots: '+errors.join(', '));
  const claims = objects.filter(o=>o.owner).map(o=>({
    id:'lot-'+o.id,...rectOf(o,getBuiltinAsset(o.assetId)!),owner:o.owner!,ownerName:o.ownerName!,
  }));
  claims.push({id:'lot-west-quay',x0:19,y0:17,w:4,d:1,...me});
  return { id:TIDEWATER_POST,name:'Tidewater Inlet',seed:38492,grid:encodeGrid(grid),objects,claims,revision:1,
    createdAt:now,rulesVersion:GAME_CONFIG.rulesVersion,coastalTrade:true };
}

async function nameSeededLodge(kv:KeyValueStore) {
  const key = businessRecordKey(TIDEWATER_POST,'overwater-inn');
  const raw = await kv.get(key);
  if (!raw) return;
  const license = JSON.parse(raw);
  if (license.operatorId !== neighbor.owner || license.description !== tideDesigns[1].prompt ||
      license.report?.label?.toLowerCase() !== 'inn') return;
  const label = tideDesigns[1].name;
  license.report.label = label;
  license.proposal = { ...license.proposal,label };
  await kv.compareAndSet({[key]:raw},{[key]:JSON.stringify(license)});
}

export async function seedTidewater(kv:KeyValueStore,now:number) {
  registerAssets(tideDesigns);
  for (const design of tideDesigns) {
    const key = 'asset:'+design.id, encoded = JSON.stringify(design);
    if (await kv.get(key) !== encoded) await kv.set(key,encoded);
  }
  if(await kv.get(islandKey(TIDEWATER_POST))) return nameSeededLodge(kv);
  const start=now-75_000;
  const island=tidewaterIsland(start);
  // Seed the same licenses a builder would find under My Designs.
  const owned = 'owned:'+me.owner;
  const prior:string[] = JSON.parse(await kv.get(owned) ?? '[]');
  await kv.set(owned,JSON.stringify([...new Set([...prior,...tideDesigns.map(d=>d.id)])]));
  await kv.set(islandKey(island.id),JSON.stringify(island));
  const result=await validateBusiness(kv,mockInterpreter,island,{id:neighbor.owner,name:neighbor.ownerName},
    {objectId:'overwater-inn',description:tideDesigns[1].prompt},()=>start);
  if(!result.ok || !result.business.report.approved.some(o=>o.kind==='lodging')) throw new Error('Could not open the coastal inn');
  await nameSeededLodge(kv);
  await kv.incrBy(ISLAND_COUNT_KEY,1);
  await recordDailyVisit(kv,me.owner,now);
}

