import { expect, it } from 'vitest';
import { getBuiltinAsset } from '../assets/catalog';
import { createGrid, encodeGrid, setTile, Terrain } from '../world/terrain';
import { islandEnvironment } from './environment';
import { meetingSquares, neighborhoodMeeting, recommendationPreference, TIP_SLICES } from './meetings';
import { advance, newEcoState, simulateSlice, type SimBusiness } from './sim';


const site = { id: 'fountain', corners: [{ x: 4, z: 4, homes: new Set([0]), shops: new Set(['mill']) }] };
const idle = new Set<number>();
it('requires two available neighbours on the same accessible side and a real regular introducing a new shop', () => {
  const home = (id: number) => id > 2 ? 1 : 0;
  const history = { 0: ['closed', 'closed', 'mill', 'mill'], 2: ['mill'] };
  const meet = neighborhoodMeeting(22, 8, 100, [site], home, history, new Set([2]))!;
  expect(meet).toMatchObject({ speaker: 0, listener: 1, shopId: 'mill', siteId: 'fountain' });
  expect(neighborhoodMeeting(22, 9, 2, [site], home, history, idle, {1:{shopId:'mill',slice:8}})?.shopId).toBeUndefined();
  expect(neighborhoodMeeting(22, 8, 100, [site], home, history, new Set([0,2]))).toBeUndefined();
  expect(neighborhoodMeeting(22, 8, 2, [site], home, { 0:['mill'], 1:['elsewhere','elsewhere'] }, idle)?.shopId).toBeUndefined();
  expect(neighborhoodMeeting(22, 8, 2, [site], home, { ...history, 1:['mill'] }, idle)?.shopId).toBeUndefined();
  expect(neighborhoodMeeting(22, 8, 2, [], home, history, idle)).toBeUndefined();
});

it('checks street access to the exact conversation spot across water and excludes a removed landmark', () => {
  const grid = createGrid(16,16,Terrain.Grass);
  for (let y=0; y<16; y++) setTile(grid,7,y,Terrain.Sea);
  const object = (id: string, assetId: string, x: number, z: number) => ({ id, assetId:'builtin:'+assetId, x, z, rot:0, scale:1 });
  const home = object('home','cottage',3,3), far = object('far','cottage',12,3), fountain = object('f','well',5.5,6.5), mill = object('mill','cafe',10,7);
  const objects = [home, far, fountain, mill];
  const env = islandEnvironment({ grid:encodeGrid(grid), objects });
  const venues = [{ objectId:'mill', environment:env.forObject(mill) }];
  const squares = meetingSquares(objects,getBuiltinAsset,env.homeRoutes,16,venues);
  expect(squares).toHaveLength(1);
  expect(squares[0].corners.length).toBeGreaterThan(0);
  for (const c of squares[0].corners) {
    expect(c.homes).toEqual(new Set([0]));
    expect(c.shops.size).toBe(0);
  }
  expect(meetingSquares([home,far,mill],getBuiltinAsset,env.homeRoutes,16,venues)).toEqual([]);
});

it('remembers only the listener and leaves the current sale, visit history and wallet untouched; catch-up and replay agree', () => {
  const shop: SimBusiness = { objectId:'mill', name:'Mill', x:4, z:5, quality:.7, attraction:60, operatorId:'owner', operatorName:'Owner',
    dailyUpkeep:0, offers:[{ id:'entry',name:'Entry',mode:'admission',price:2,priceRange:[1,5],unitCost:0,dailyLimit:50,satisfies:{fun:1} }] };
  const start = { ...newEcoState(0), patronage: { 0:['mill','mill'], 1:['mill','mill'], 2:['mill','mill'] } };
  const next = advance(start,15,[shop],1,undefined,undefined,[site]);
  const ordinary = advance(start,15,[shop],1);
  const event = next.state.meeting!;
  expect(event.shopId).toBe('mill');
  expect(next.payouts).toEqual(ordinary.payouts);
  expect(next.state.today).toEqual(ordinary.state.today);
  expect(next.state.patronage).toEqual(ordinary.state.patronage);
  expect(recommendationPreference(next.state.recommendations!,event.listener,'mill',2)).toBeGreaterThan(0);
  expect(recommendationPreference(next.state.recommendations!,event.speaker,'mill',2)).toBe(0);
  expect(recommendationPreference(next.state.recommendations!,event.listener,'mill',1+TIP_SLICES)).toBe(0);
  expect(advance(next.state,15,[shop],1,undefined,undefined,[site]).slicesRun).toBe(0);
  expect(advance(next.state,15,[shop],30,undefined,undefined,[site]).state)
    .toEqual(advance(start,15,[shop],30,undefined,undefined,[site]).state);
  const closed = advance(next.state,15,[],2);
  expect(closed.state.recommendations).toEqual({});
  expect(closed.state.meeting).toBeUndefined();
});

it('a tip can redirect an existing outing without overriding prices, remaining stock or other residents', () => {
  const shop: SimBusiness = { objectId:'a',name:'A',x:4,z:5,operatorId:'a',operatorName:'A',attraction:80,quality:.7,dailyUpkeep:0,
    offers:[{ id:'entry',name:'Entry',mode:'admission',price:2,priceRange:[1,5],unitCost:0,dailyLimit:1000,satisfies:{fun:.9} }] };
  const shops = [shop,{ ...shop, objectId:'b', x:5 }];
  const history = Object.fromEntries(Array.from({length:220}, (_,id) => [id, id % 2 ? ['a'] : ['a','a']]));
  const trips = Array.from({length:20}, (_,slice) =>
    simulateSlice(29,slice,180,shops,{},undefined,undefined,undefined,null,undefined,history).visits).flat();
  const regulars = trips.filter(v => !v.stayedHome && v.objectId === 'a' && history[v.resident]?.length === 2);
  expect(regulars.length).toBeGreaterThan(0);
  expect(trips.filter(v => v.likesShop)).toEqual(regulars);
  let redirected=0;
  for(let slice=1;slice<=350;slice++) {
    const tips = Object.fromEntries(Array.from({length:200},(_,id)=>[id,{shopId:'a',slice:slice-1}]).filter((_,id)=>id%2===0));
    const normal=simulateSlice(29,slice,180,shops,{}).visits;
    const influenced=simulateSlice(29,slice,180,shops,{},undefined,undefined,undefined,null,undefined,{}, {},tips).visits;
    expect(influenced.map(v=>v.resident)).toEqual(normal.map(v=>v.resident));
    expect(influenced.filter(v => v.likesShop)).toEqual(influenced.filter(v =>
      !v.stayedHome && v.objectId === 'a' && v.resident < 200 && v.resident % 2 === 0));
    for(let j=0;j<normal.length;j++) {
      if(normal[j].objectId===influenced[j].objectId) continue;
      expect(influenced[j].resident%2).toBe(0);
      expect(influenced[j].objectId).toBe('a');
      redirected++;
    }
  }
  expect(redirected).toBeGreaterThan(0);
  const everyone = Object.fromEntries(Array.from({length:180},(_,id)=>[id,{shopId:'a',slice:0}]));
  for (const unavailable of [{dailyLimit:0},{price:1_000_000}]) {
    const impossible = {...shop,offers:[{...shop.offers[0],...unavailable}]};
    for (let slice=1;slice<30;slice++) {
      const sales=simulateSlice(29,slice,180,[impossible,shops[1]],{},undefined,undefined,undefined,null,undefined,{}, {},everyone);
      expect(sales.stats.a?.sales ?? 0).toBe(0);
    }
  }
});
