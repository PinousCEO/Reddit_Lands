import { describe, expect, it } from 'vitest';
import { seedTidewater, tidewaterIsland } from '../../tools/harborPreview/tidewater';
import { createMemoryKv } from './adapters/memoryKv';
import { islandKey, loadIsland } from './services/islandService';
import { readCoast, harborMarket, freightKey, fishUnitCost } from './services/freightService';
import { collectBusinesses, settleIsland } from './services/ecoService';
import { mockInterpreter } from '../shared/validation/business';
import { businessRecordKey, validateBusiness } from './services/businessService';
import { getOrCreateWallet } from './services/walletService';
import { populationFor } from '../shared/economy/sim';
import { coastalHomeDraw, freightRoutes, TIDEWATER_POST } from '../shared/economy/coast';
import { createMockGenerator } from './adapters/providers';
import { designPurpose, generateDesign, type DesignOrder } from './services/marketService';
import { coastalSubject } from '../shared/assets/coastalPurpose';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { islandEnvironment } from '../shared/economy/environment';
import type { IslandDTO } from '../shared/api/contracts';
import type { PlacedObject } from '../shared/world/islandGenerator';

const farmer='t2_dev', neighbor='t2_CoralOtter';
const homePier: PlacedObject={id:'my-pier',assetId:'builtin:pier',x:21,z:17.5,rot:Math.PI/2,scale:1,owner:farmer,ownerName:'dev_builder'};
const rival = (o:PlacedObject) => o.id==='otter-quay';
async function setup(ports:'own'|'neighbor'|'none'='neighbor') {
  const kv=createMemoryKv(), island=tidewaterIsland(0);
  if(ports!=='neighbor') island.objects=island.objects.filter(o=>!rival(o));
  if(ports==='own') island.objects.push(homePier);
  const save=()=>kv.set(islandKey(island.id),JSON.stringify(island));
  await save();
  const visit=async(at:number)=>{
    await settleIsland(kv,island,at);
    return (await readCoast(kv,island,at)).farms[0];
  };
  await visit(0);
  const balances=async()=>Promise.all([farmer,neighbor].map(async id=>(await getOrCreateWallet(kv,id)).balance));
  const edit=async(at:number, change:(o:PlacedObject[])=>PlacedObject[])=>{
    await visit(at); island.objects=change(island.objects); island.revision++; island.coastChangedAt=at; await save();
  };
  return {kv,island,visit,edit,balances};
}
describe('coastal shipping',()=>{
  it('grows a capped stock without a port and never credits past shipments when one opens',async()=>{
    const w=await setup('none'), before=await w.balances();
    expect(await w.visit(180000)).toMatchObject({stock:30,delivered:0,next:null});
    expect(await w.balances()).toEqual(before);
    await w.edit(190000,os=>[...os,homePier]);
    expect(await w.visit(207999)).toMatchObject({delivered:0,trip:{start:190000}});
    expect(await w.balances()).toEqual(before);
    expect(await w.visit(208000)).toMatchObject({last:{gross:100,fee:0}});
    expect(await w.balances()).toEqual(before);
  });
  it('finishes the booked neighbor shipment after an own pier opens, then books new loads at its own pier',async()=>{
    const w=await setup(), before=await w.balances();
    expect((await w.visit(30000)).trip?.operator).toBe(neighbor);
    await w.edit(33000,os=>[...os,homePier]);
    const crossing=await w.visit(34000);
    expect(crossing.trip?.operator).toBe(neighbor);
    expect(crossing.next?.operator).toBe(farmer);
    expect(await w.balances()).toEqual(before);
    await w.visit(48000);
    await Promise.all(Array.from({length:5},()=>readCoast(w.kv,w.island,48000)));
    expect(await w.balances()).toEqual(before);
    expect((await w.visit(60000)).trip?.operator).toBe(farmer);
    expect((await w.visit(78000)).last).toMatchObject({operator:farmer,fee:0});
  });
  it('keeps its own pier when a nearer neighbor appears, and falls back when the owned pier closes',async()=>{
    const w=await setup('own'), before=await w.balances();
    const close={...homePier,id:'nearby',owner:neighbor,x:23.5,z:20,rot:0};
    await w.edit(32000,os=>[...os,close]);
    expect((await w.visit(35000)).next?.operator).toBe(farmer);
    await w.visit(48000);
    expect(await w.balances()).toEqual(before);
    await w.edit(62000,os=>os.filter(o=>o.id!==homePier.id));
    const changed=await w.visit(62001);
    expect(changed.trip).toMatchObject({operator:neighbor,start:62000});
    expect((await w.visit(80000)).last).toMatchObject({operator:neighbor,fee:10});
  });
  it('cancels a lost berth and preserves the harvest without payment',async()=>{
    const w=await setup(), before=await w.balances();
    expect((await w.visit(30000)).stock).toBe(0);
    await w.edit(33000,os=>os.filter(o=>!rival(o)));
    const stranded=await w.visit(48000);
    expect(stranded).toMatchObject({delivered:0,next:null,stock:16});
    expect(stranded.trip).toBeUndefined();
    expect(await w.balances()).toEqual(before);
  });
  it('honors the booked operator on a port sale and uses the buyer for the following shipment',async()=>{
    const w=await setup();
    await w.edit(33000,os=>os.map(o=>rival(o)?{...o,owner:farmer,ownerName:'dev_builder'}:o));
    await w.visit(48000); await w.visit(78000);
    const market=harborMarket(w.island,await w.kv.get(freightKey(w.island.id)),78000);
    const lots=market.ledger.farms['net-pen'].landed!;
    expect(lots.map(l=>l.operator)).toEqual([neighbor,farmer]);
  });
  it('settles the same voyages and balances offline and with irregular polling',async()=>{
    const offline=await setup(),online=await setup();
    for(let t=7199;t<200000;t+=7199) await online.visit(t);
    const a=await online.visit(200000),b=await offline.visit(200000);
    expect(a).toEqual(b);
    expect(await online.balances()).toEqual(await offline.balances());
    for(let t=726113;t<21600000;t+=726113) await online.visit(t);
    expect(await online.visit(21600000)).toEqual(await offline.visit(21600000));
    expect(await online.balances()).toEqual(await offline.balances());
    const end=await offline.visit(30*86400000);
    expect(end.delivered).toBeLessThanOrEqual(30 + 2 * 300);
  });
  it('will not book a ferry through a land barrier, a floating dock without shore access, a pension or a sculpture',async()=>{
    const w=await setup('none'), farm=w.island.objects.find(o=>o.id==='net-pen')!;
    w.island.objects.push({...homePier,x:4,z:3.5});
    expect(freightRoutes(w.island,farm)).toEqual([]);
    w.island.objects.push(homePier);
    const tiles=w.island.grid.t.split('');
    for(let x=0;x<40;x++) tiles[19*40+x]='1';
    w.island.grid={...w.island.grid,t:tiles.join('')};
    expect(freightRoutes(w.island,farm)).toEqual([]);
  });
  it('does not share cargo or income between two operators using the same harbor',async()=>{
    const w=await setup(), before=await w.balances();
    const second={...w.island.objects.find(o=>o.id==='net-pen')!,id:'second-pen',x:21.5,z:25,owner:neighbor};
    await w.edit(0,os=>[...os,second]);
    await w.visit(30000);
    await w.visit(48000);
    const {farms}=await readCoast(w.kv,w.island,48000);
    expect(farms.map(f=>[f.delivered,f.last!.fee])).toEqual([[10,10],[10,0]]);
    expect(await w.balances()).toEqual(before);
    const market=harborMarket(w.island,await w.kv.get(freightKey(w.island.id)),48000);
    const credited: Record<string,number>={};
    market.sell('otter-quay',20,(id,_name,net)=>{ credited[id]=(credited[id]??0)+net; });
    expect(credited).toEqual({[farmer]:50,[neighbor]:70});
  });
  it('earns only from resident purchases and splits the single sale margin with the booked pier',async()=>{
    const w=await setup(), before=await w.balances();
    await w.visit(48000);
    expect(await w.balances()).toEqual(before);
    const at=12*3600000;
    const eco=await settleIsland(w.kv,w.island,at);
    const pier=eco.places.find(p=>p.objectId==='otter-quay')!;
    const sold=pier.offers.find(o=>o.id==='landed-fish')!.soldToday;
    expect(sold).toBeGreaterThan(0);
    expect(sold).toBeLessThanOrEqual(pier.visitorsToday);
    expect(pier.netToday).toBe(sold);
    // Each row shows only its own earnings: the pier its handling fee, the farm the catch it sold.
    expect(pier.revenueToday).toBe(sold);
    const farm=eco.places.find(p=>p.objectId==='net-pen')!;
    expect(farm.revenueToday).toBe(sold*9);
    expect(farm.netToday).toBe(sold*(10-fishUnitCost-1));
    expect(eco.ownerNet[neighbor]).toMatchObject({revenue:sold,today:sold});
    expect(eco.ownerNet[farmer].today).toBe(sold*(10-fishUnitCost-1));
    expect(await w.balances()).toEqual([before[0]+sold*5,before[1]+sold]);
    const beforeRetry=await w.balances();
    await settleIsland(w.kv,w.island,at);
    await readCoast(w.kv,w.island,at+86400000);
    expect(await w.balances()).toEqual(beforeRetry);
  });
  it('retries a failed settlement without losing inventory or paying either owner twice',async()=>{
    const w=await setup(), reference=await setup();
    const at=12*3600000, initial=await w.balances();
    const key=freightKey(w.island.id), cargo=await w.kv.get(key);
    const interrupted={...w.kv,compareAndSet: ((expected,writes,deletes)=>{
      if(key in writes && ('eco:'+w.island.id) in writes) return Promise.resolve(false);
      return w.kv.compareAndSet(expected,writes,deletes);
    }) satisfies typeof w.kv.compareAndSet};
    await expect(settleIsland(interrupted,w.island,at)).rejects.toThrow('before commit');
    expect(await w.kv.get(key)).toBe(cargo);
    expect(await w.balances()).toEqual(initial);
    await w.visit(at); await w.visit(at);
    await reference.visit(at);
    expect(await w.kv.get(key)).toBe(await reference.kv.get(key));
    expect(await w.balances()).toEqual(await reference.balances());
  });
  it('keeps already-paid deliveries out of saleable stock when opening a legacy ledger',async()=>{
    const w=await setup();
    const first=await w.visit(48000);
    const old={at:48000,farms:{'net-pen':{id:first.id,stock:first.stock,grownAt:first.grownAt,delivered:first.delivered,last:first.last}}};
    await w.kv.set(freightKey(w.island.id),JSON.stringify(old));
    const before=await w.balances();
    await w.visit(48001);
    const market=harborMarket(w.island,await w.kv.get(freightKey(w.island.id)),48001);
    expect(market.stock('otter-quay')).toBe(0);
    expect(await w.balances()).toEqual(before);
  });
  it('credits the farmer the entire margin at their own pier and books the same income once',async()=>{
    const w=await setup('own'), before=await w.balances();
    const eco=await settleIsland(w.kv,w.island,12*3600000);
    const pier=eco.places.find(p=>p.objectId===homePier.id)!;
    expect(pier.salesToday).toBeGreaterThan(0);
    const net=pier.salesToday*(10-fishUnitCost);
    expect(pier.netToday).toBe(0);
    // The catch is booked once, at the farm: the farmer's own pier shows none of it.
    expect(pier.revenueToday).toBe(0);
    expect(eco.places.find(p=>p.objectId==='net-pen')!.revenueToday).toBe(pier.salesToday*10);
    expect(eco.places.find(p=>p.objectId==='net-pen')!.netToday).toBe(net);
    expect(eco.ownerNet[farmer].today).toBe(net);
    expect(await w.balances()).toEqual([before[0]+net,before[1]]);
  });
  it('uses the new owned pier even when the neighboring pier is full of unsold fish',async()=>{
    const w=await setup();
    await w.edit(0,os=>os.filter(o=>o.assetId!=='builtin:cottage'||o.x>20));
    await w.visit(180000);
    await w.edit(180000,os=>[...os,homePier]);
    expect((await w.visit(180001)).trip).toMatchObject({dock:homePier.id,operator:farmer});
    await w.visit(198000);
    const market=harborMarket(w.island,await w.kv.get(freightKey(w.island.id)),198000);
    expect(market.stock('otter-quay')).toBe(30);
    expect(market.stock(homePier.id)).toBe(10);
  });
  it('keeps supply boats moving without sales when the pier is full and every resident lives across the sea',async()=>{
    const w=await setup(), before=await w.balances();
    await w.edit(0,os=>os.filter(o=>o.assetId!=='builtin:cottage'||o.x>20));
    const eco=await settleIsland(w.kv,w.island,12*3600000);
    const pier=eco.places.find(p=>p.objectId==='otter-quay')!;
    expect(eco.population).toBeGreaterThan(0);
    expect(pier).toMatchObject({visitorsToday:0,salesToday:0,netToday:0});
    const boat=await w.visit(12*3600000);
    expect(boat.delivered).toBe(30);
    expect(boat.trip).toMatchObject({service:true,gross:0,fee:0});
    const next=await w.visit(boat.trip!.end+1);
    expect(next.trip?.start).toBe(boat.trip!.end);
    expect(next).toMatchObject({delivered:30,stock:30,last:boat.last});
    expect(next.trip).toMatchObject({service:true,gross:0,fee:0});
    expect(await w.balances()).toEqual(before);
  });
  it.each([38492,199,997])('shares local shopping demand with a land shop over a full day (island %i)',async(seed)=>{
    const w=await setup();
    const grocer='t2_grocer';
    w.island.seed=seed;
    await w.edit(0,os=>[...os,{id:'village-grocer',assetId:'builtin:cafe',x:15,z:15,rot:0,scale:1,owner:grocer,ownerName:'Grocer'}]);
    const opened=await validateBusiness(w.kv,mockInterpreter,w.island,{id:grocer,name:'Grocer'},
      {objectId:'village-grocer',description:'I sell potatoes.'},()=>0);
    expect(opened.ok).toBe(true);
    const eco=await settleIsland(w.kv,w.island,86400000);
    const pier=eco.places.find(p=>p.objectId==='otter-quay')!, shop=eco.places.find(p=>p.objectId==='village-grocer')!;
    const farm=eco.ownerNet[farmer]?.yesterday ?? 0;
    expect(eco.places.find(p=>p.objectId==='net-pen')!.netYesterday).toBe(farm);
    expect(farm).toBe(pier.salesYesterday*5);
    expect(pier.netYesterday).toBe(pier.salesYesterday);
    expect(pier.salesYesterday).toBeGreaterThan(0);
    expect(shop.netYesterday).toBeGreaterThan(0);
    expect(shop.salesYesterday).toBeLessThanOrEqual(shop.visitorsYesterday);
    expect(pier.salesYesterday).toBeLessThanOrEqual(pier.visitorsYesterday);
  });
  it('does not pay for a farm demolished before delivery',async()=>{
    const w=await setup(),before=await w.balances();
    await w.edit(35000,os=>os.filter(o=>o.id!=='net-pen'));
    expect((await readCoast(w.kv,w.island,50000)).farms).toEqual([]);
    expect(await w.balances()).toEqual(before);
  });
});

describe('coastal lodging and village-wide art',()=>{
  it('brings real residents to the entire nearest landmass without a pier, including its farthest home',async()=>{
    const w=await setup('none');
    const homes=w.island.objects.filter(o=>o.assetId==='builtin:cottage');
    const draw=coastalHomeDraw(w.island,homes);
    expect(draw).toEqual([0,0,0,6,6,6]);
    const coastal=await collectBusinesses(w.kv,w.island);
    const without={...w.island,objects:w.island.objects.filter(o=>o.id!=='wave-choir')};
    const baseline = populationFor(await collectBusinesses(w.kv,without));
    expect([0,29999,30000,90000,180000,86400000].map(at=>populationFor(coastal,null,at)-baseline)).toEqual([0,0,3,9,18,18]);
    const landArt={...without,objects:[...without.objects,{...homes[0],id:'fountain',assetId:'builtin:fountain'}]};
    expect(coastalHomeDraw(landArt,homes)).toEqual(homes.map(()=>0));
    const secondArt={...w.island.objects.find(o=>o.id==='wave-choir')!,id:'second',x:35,z:22};
    const three={...w.island,objects:[...w.island.objects,secondArt,{...secondArt,id:'third',z:20}]};
    expect(coastalHomeDraw(three,homes).reduce((sum,x)=>sum+x,0)).toBe(24);
  });
  it('refreshes the preview models and old inn sign without resetting its lot or business',async()=>{
    const kv=createMemoryKv();
    await seedTidewater(kv,100000);
    const island=(await loadIsland(kv,TIDEWATER_POST))!;
    island.name='Edited inlet'; island.revision++;
    await kv.set(islandKey(island.id),JSON.stringify(island));
    const key=businessRecordKey(island.id,'overwater-inn');
    const license=JSON.parse((await kv.get(key))!);
    license.report.label='Inn'; license.proposal.label='inn'; license.staff=2;
    await kv.set(key,JSON.stringify(license));
    await kv.set('asset:gen:tidewaterinn',JSON.stringify(getBuiltinAsset('builtin:cafe')));
    await seedTidewater(kv,200000);
    expect(await loadIsland(kv,TIDEWATER_POST)).toEqual(island);
    const model=JSON.parse((await kv.get('asset:gen:tidewaterinn'))!);
    expect(model).toMatchObject({id:'gen:tidewaterinn',coastalUse:'lodging',onWater:true});
    expect(JSON.parse((await kv.get(key))!)).toEqual({...license,proposal:{...license.proposal,label:model.name},
      report:{...license.report,label:model.name}});
  });

  it('keeps lodging bookable and revenue-generating when every harbor is removed',async()=>{
    const kv=createMemoryKv(),at=86400000;
    await seedTidewater(kv,at);
    const island=(await loadIsland(kv,TIDEWATER_POST)) as IslandDTO;
    island.objects=island.objects.filter(o=>!rival(o));
    island.revision++; island.coastChangedAt=at;
    await kv.set(islandKey(island.id),JSON.stringify(island));
    expect(islandEnvironment(island).forObject(island.objects.find(o=>o.id==='overwater-inn')!).travel.some(n=>n>=0)).toBe(true);
    const eco=await settleIsland(kv,island,at+6*3600000);
    const inn=eco.places.find(p=>p.objectId==='overwater-inn')!;
    expect(inn.licensed).toBe(true);
    expect(inn.offers.find(o=>o.id==='lodging')!.soldToday).toBeGreaterThan(0);
    expect(inn.revenueToday).toBeGreaterThan(0);
    expect((await readCoast(kv,island,at+6*3600000)).farms[0].next).toBeNull();
    expect(getBuiltinAsset('gen:wavechoir')?.coastalUse).toBe('sculpture');
  });
});

describe('Studio coastal designs',()=>{
  it.each([
    ['Floating fish farm','fishery','infrastructure'],['수상 펜션','lodging','building'],['해양 조형물','sculpture','infrastructure'],
  ] as const)('preserves the water role for %s from classification through generated design',async(prompt,role,category)=>{
    const order: DesignOrder = {prompt,lot:[3,3],daily:true,price:0};
    const generator=createMockGenerator(), kv=createMemoryKv();
    const purpose=await designPurpose(generator,order);
    expect(purpose.coastalUse).toBe(role);
    const asset=await generateDesign(kv,generator,{id:farmer,name:'Builder'},order,purpose);
    expect(asset).toMatchObject({coastalUse:role,onWater:true,category});
  });
  it('leaves land attractions and ocean-themed souvenirs on dry land',()=>{
    for (const subject of ['a hotel beside a fish farm','a seaside hotel','a miniature floating monument','a city statue']) expect(coastalSubject(subject)).toBeUndefined();
  });
});

