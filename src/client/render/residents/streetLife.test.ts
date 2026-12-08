import { expect, it } from 'vitest';
import type { TerrainField } from '../terrain/terrainField';
import { streetLight } from './lamplight';
import { createResidents, type Place, type Residents } from './residents';

const size = 10;
const field = { size, heightAt: () => 0 } as TerrainField;
const square: Place = { id:'square',kind:'landmark',weight:0,x0:4,y0:4,w:1,d:1 };
const shop: Place = { id:'shop',kind:'shop',weight:0,x0:7,y0:5,w:1,d:1 };
const sign: Place = { ...square, id:'sign', advertises:'shop', weight:20 };
function until(p: Residents, detect: () => boolean, frames = 2000) {
  for (let f=0; f<frames; f++) { p.update(.05,f*.05); if (detect()) return true; }
  return false;
}
const plan = { slice:3, siteId:'square', x:4, z:5, speaker:5, listener:4, shopId:'shop' };

it('walks together and faces a real neighbour before talking; a purchase interrupts and a duplicate does not replay', () => {
  const p = createResidents(field,21,2);
  try {
    p.setWorld({size, blocked:new Uint8Array(100), road:new Uint8Array(100)});
    p.setCount(8); p.setPlaces([square,shop]);
    p.spotlight(5); p.setMeeting(plan);
    expect(p.residentAt(5)?.activity).toBeUndefined();
    expect(until(p,()=>!!p.residentAt(5)?.activity)).toBe(true);
    const a=p.residentAt(5)!, b=p.residentAt(4)!;
    expect(a.activity).toEqual({kind:'recommending',peer:4,shopId:'shop'});
    expect(b.activity).toEqual({kind:'listening',peer:5,shopId:'shop'});
    expect(a.visible && b.visible).toBe(true);
    expect(Math.hypot(a.x-b.x,a.z-b.z)).toBeLessThan(.75);
    for(let i=0;i<22;i++) p.update(.05,i*.05);
    expect(Math.sin(p.residentAt(5)!.yaw)).toBeGreaterThan(.9);
    expect(Math.sin(p.residentAt(4)!.yaw)).toBeLessThan(-.9);
    let served=0;
    expect(p.sendTo(4,'shop',true,(_id,at)=>{if(at) served++;})).toBe(4);
    p.setMeeting(plan);
    expect(p.residentAt(5)?.activity).toBeUndefined();
    expect(p.residentAt(4)?.goal).toBe('shop');
    expect(until(p,()=>served===1)).toBe(true);
    p.setPlaces([square]);
    p.setMeeting({...plan,slice:4});
    expect(p.residentAt(5)?.activity).toBeUndefined();
  } finally { p.dispose(); }
});

it('reads a sign, walks to that storefront and looks in without entering the buying queue', () => {
  const p = createResidents(field,42,12);
  try {
    p.setWorld({size,blocked:new Uint8Array(100),road:new Uint8Array(100)});
    p.setCount(12); p.setPlaces([shop,sign]);
    let reader=-1;
    expect(until(p,()=>{reader=p.snapshot().findIndex(w=>w.activity?.kind==='reading');return reader>=0;})).toBe(true);
    expect(p.residentAt(reader)?.goal).toBe('sign');
    expect(until(p,()=>p.residentAt(reader)?.activity?.kind==='following')).toBe(true);
    expect(until(p,()=>p.residentAt(reader)?.activity?.kind==='browsing')).toBe(true);
    expect(p.residentAt(reader)?.goal).toBe('shop');
    expect(p.queueLength('shop')).toBe(0);
    p.setPlaces([{...sign,advertises:undefined}]);
    expect(p.snapshot().some(w=>w.activity?.shopId==='shop')).toBe(false);
  } finally { p.dispose(); }
});

it('keeps an unreachable shop out of the sign itinerary and cancels a meeting when its square disappears', () => {
  const p = createResidents(field,42,12);
  const blocked=new Uint8Array(100);
  for(let z=0;z<size;z++) blocked[z*size+6]=1;
  try {
    p.setWorld({size,blocked,road:new Uint8Array(100)});
    p.setPlaces([shop,sign,square]); p.setCount(12);
    const locals=p.snapshot().flatMap((w,i)=>w.x<6?[i]:[]);
    expect(locals.length).toBeGreaterThan(1);
    const m={...plan,speaker:locals[0],listener:locals[1],shopId:undefined};
    p.setMeeting(m);
    expect(until(p,()=>p.residentAt(m.listener)?.activity?.kind==='greeting')).toBe(true);
    p.setPlaces([shop,sign]);
    expect(p.residentAt(m.speaker)?.activity).toBeUndefined();
    expect(until(p,()=>p.snapshot().some(w=>w.activity?.shopId==='shop'),700)).toBe(false);
  } finally { p.dispose(); }
});

it('takes the better-lit of two equal street routes at night, and light cannot cross a sealed wall', () => {
  const blocked=new Uint8Array(100).fill(1);
  for(let x=1;x<=7;x++) for(const z of [2,4]) blocked[z*size+x]=0;
  blocked[31]=blocked[37]=0;
  const route = (night:boolean,light:Uint8Array) => {
    const p=createResidents(field,14,1);
    try {
      const start=new Uint8Array(100).fill(1); start[31]=0;
      const road=new Uint8Array(100).fill(1);
      p.setWorld({size,blocked:start,road}); p.setCount(1);
      p.setWorld({size,blocked,road,light}); p.setNight(night);
      p.setPlaces([{...shop,x0:8,y0:3}]);
      expect(p.sendTo(0,'shop',true)).toBe(0);
      expect(until(p,()=>p.residentAt(0)!.x>3)).toBe(true);
      return Math.floor(p.residentAt(0)!.z);
    } finally { p.dispose(); }
  };
  const day=route(false,new Uint8Array(100));
  expect([2,4]).toContain(day);
  const opposite=day===2?4:2;
  const light=streetLight(size,blocked,[opposite*size+4],3);
  expect(light[day*size+4]).toBe(0);
  expect(route(false,light)).toBe(day);
  expect(route(true,light)).toBe(opposite);
});
