import { expect, it } from 'vitest';
import { InstancedMesh } from 'three';
import { chibiLook } from '../kit/chibiKit';
import type { TerrainField } from '../terrain/terrainField';
import { createResidents } from './residents';

it('walks the assigned resident onto the rotated seat once and releases it when furniture leaves', async () => {
  const size = 9;
  const people = createResidents({ size, heightAt: () => .4 } as TerrainField, 17, 2);
  const seat = { x: 4.58, z: 4.5, baseX: 4.5, baseZ: 4.5, height: .235, yaw: Math.PI / 2 };
  const furniture = { id: 'custom-chair', kind: 'landmark' as const, weight: 0, x0: 4, y0: 4, w: 1, d: 1, seat };
  const rest = { seatId: furniture.id, x: 4.5, z: 4.5, shopId: 'bakery', slice: 10, resident: 5 };
  try {
    await people.ready;
    people.setWorld({ size, road: new Uint8Array(size*size), blocked: new Uint8Array(size*size) });
    people.setPlaces([furniture]);
    people.setCount(9);
    const before = people.residentAt(5)!;
    people.setRests([rest, { ...rest, resident: 4 }]);
    people.update(.05, 0);
    expect(people.residentAt(5)?.mode).toEqual('walk');
    expect(Math.hypot(people.residentAt(5)!.x-before.x,people.residentAt(5)!.z-before.z)).toBeLessThan(.1);
    for (let f=0;f<750 && people.residentAt(5)?.mode !== 'sit';f++) people.update(.04, f*.04);
    expect(people.residentAt(5)).toMatchObject({ x:seat.x, z:seat.z, yaw:seat.yaw, mode:'sit', likedShop:'bakery', visible:true });
    expect(people.snapshot().filter(p=>p.mode==='sit')).toHaveLength(1);
    const mesh = people.group.getObjectByName('chibi-'+chibiLook(17,5).outfit) as InstancedMesh;
    const index = mesh.userData.characters.findIndex((look: {id:number})=>look.id===5);
    const pose = { morphTargetInfluences: Array(9).fill(0) };
    mesh.getMorphAt(index,pose as Parameters<typeof mesh.getMorphAt>[1]);
    expect(pose.morphTargetInfluences[8]).toBe(1);
    people.setPlaces([]);
    expect(people.residentAt(5)?.mode).toBe('idle');
    people.setPlaces([furniture]);
    people.setRests([rest]);
    for (let f=0;f<300;f++) people.update(.05,f*.05);
    expect(people.snapshot().every(p=>p.mode!=='sit')).toBe(true);
    people.setRests([{...rest,slice:11}]);
    for (let f=0;f<1200;f++) people.update(.05,f*.05);
    expect(people.snapshot().every(p=>p.mode!=='sit')).toBe(true);
  } finally { people.dispose(); }
});

it('locates one named resident by ID even beyond a two-person drawing budget', async () => {
  const seed = 31, size = 5, visitor = 97;
  const people = createResidents({ size, heightAt: () => 0 } as TerrainField, seed, 2);
  try {
    await people.ready;
    people.setWorld({ size, road: new Uint8Array(25), blocked: new Uint8Array(25) });
    people.setPlaces([{ id: 'shop', kind: 'shop', x0: 2, y0: 2, w: 1, d: 1, weight: 1 }]);
    people.setCount(100);
    const original = people.residentAt(visitor);
    people.spotlight(visitor);
    expect(people.residentAt(visitor)).toEqual(original);
    expect(people.sendTo(visitor, 'shop', true)).toBe(visitor);
    expect(people.sendTo(visitor, 'shop', true)).toBeNull();
    people.update(1/60, 0);
    const look = chibiLook(seed, visitor);
    const body = people.group.getObjectByName('chibi-' + look.outfit) as InstancedMesh;
    const drawn = people.group.children as InstancedMesh[];
    expect(drawn.reduce((n,m) => n+m.count,0)).toBe(2);
    expect(people.residentAt(visitor)?.visible).toBe(true);
    const index = people.snapshot().slice(0,visitor).filter((p,i) => p.visible && chibiLook(seed,i).outfit===look.outfit).length;
    const palette = ['firstDyes', 'lastDyes'].flatMap(name => {
      const attr = body.geometry.getAttribute(name);
      return Array.from({ length: attr.itemSize }, (_, channel) => attr.getComponent(index, channel));
    });
    expect(palette).toEqual(look.colors.map(hex => Number.parseInt(hex.slice(1), 16)));
  } finally { people.dispose(); }
});

it('places pending residents on the single free tile even after the walkable area moves', () => {
  const size = 40;
  const people = createResidents({ size, heightAt: () => 0 } as TerrainField, 31);
  const road = new Uint8Array(size * size);
  const blocked = new Uint8Array(road.length).fill(1);
  try {
    people.setCount(12);
    expect(people.snapshot()).toHaveLength(0);
    for (const [x, z] of [[3, 4], [32, 9]]) {
      blocked.fill(1);
      people.setWorld({ size, blocked, road });
      expect(people.snapshot()).toHaveLength(0);
      blocked[z * size + x] = 0;
      people.setWorld({ size, blocked, road });
      expect(people.snapshot()).toHaveLength(12);
      for (const person of people.snapshot()) {
        expect([Math.floor(person.x), Math.floor(person.z)]).toEqual([x, z]);
      }
    }
  } finally {
    people.dispose();
  }
});

it('serves shoppers at a connected entrance when the camera-facing road cannot be reached', () => {
  const size = 12;
  const blocked = new Uint8Array(size * size).fill(1);
  const road = new Uint8Array(blocked.length);
  // A village street west of a 2x2 store, with a single isolated road tile south.
  for (let y = 1; y <= 9; y++) for (let x = 1; x <= 4; x++) blocked[y * size + x] = 0;
  blocked[7 * size + 6] = 0;
  road[7 * size + 6] = 1;
  const people = createResidents({ size, heightAt: () => 0 } as TerrainField, 31);
  try {
    people.setWorld({ size, blocked, road });
    people.setPlaces([{ id: 'shop', kind: 'shop', weight: 1, x0: 5, y0: 5, w: 2, d: 2 }]);
    people.setCount(16);
    const neighbors = people.snapshot().map((p, i) => ({ p, i })).filter(({ p }) => p.x < 5);
    expect(neighbors.length).toBeGreaterThan(5);
    const served = new Set<number>();
    for (const { i } of neighbors) expect(people.sendTo(i, 'shop', true, (actor, at) => { if (at) served.add(actor); })).toBe(i);
    let longest = 0;
    for (let frame = 0; frame < 30 * 90; frame++) {
      people.update(1 / 30, frame / 30);
      longest = Math.max(longest, people.queueLength('shop'));
    }
    expect(longest).toBeGreaterThanOrEqual(2);
    expect(people.queueLength('shop')).toBe(0);
    expect(served.size).toBe(neighbors.length);
  } finally {
    people.dispose();
  }
});

it('releases queued and travelling buyers when the population shrinks or their shop closes', () => {
  const size = 5;
  const people = createResidents({ size, heightAt: () => 0 } as TerrainField, 31);
  const shop = { id: 'shop', kind: 'shop' as const, weight: 1, x0: 2, y0: 2, w: 1, d: 1 };
  try {
    people.setWorld({ size, blocked: new Uint8Array(size * size), road: new Uint8Array(size * size) });
    people.setPlaces([shop]);
    people.setCount(6);
    for (let i = 0; i < 6; i++) expect(people.sendTo(i, shop.id, true)).toBe(i);
    for (let frame = 0; frame < 300 && people.queueLength(shop.id) < 2; frame++) people.update(1 / 30, frame / 30);
    expect(people.queueLength(shop.id)).toBeGreaterThanOrEqual(2);
    people.setCount(0);
    expect(people.queueLength(shop.id)).toBe(0);
    people.setCount(2);
    for (let i = 0; i < 2; i++) expect(people.sendTo(i, shop.id, true)).toBe(i);
    people.setPlaces([{ ...shop, id: 'bookshop' }]);
    expect(people.snapshot().every(w => w.goal === null)).toBe(true);
    for (let i = 0; i < 2; i++) expect(people.sendTo(i, 'bookshop', true)).toBe(i);
  } finally {
    people.dispose();
  }
});

it('keeps paid receipts until each actor reaches the front, including long walks on a small mobile actor pool', () => {
  const size = 40;
  const blocked = new Uint8Array(size * size).fill(1);
  const road = new Uint8Array(blocked.length);
  const people = createResidents({ size, heightAt: () => 0 } as TerrainField, 31);
  const shop = { id: 'shop', kind: 'shop' as const, weight: 1, x0: 34, y0: 20, w: 2, d: 2 };
  try {
    blocked[20 * size + 2] = 0;
    people.setWorld({ size, blocked, road });
    people.setCount(10);
    for (let x = 1; x <= 34; x++) blocked[20 * size + x] = 0;
    people.setWorld({ size, blocked, road });
    people.setPlaces([shop]);
    const line: number[] = [], served: number[] = [];
    let clock = 0;
    for (let n = 0; n < 10; n++) {
      const actor = people.sendTo(n, shop.id, true, (id, at) => {
        expect(at).not.toBeNull();
        expect(people.serving(shop.id, id)).toBe(true);
        expect(clock).toBeGreaterThan(16);
        served.push(id);
      });
      expect(actor).toBe(n);
    }
    expect(people.sendTo(0, shop.id, true)).toBeNull();
    for (let frame = 0; frame < 3600 && served.length < 10; frame++) {
      clock = frame / 30;
      people.update(1 / 30, clock);
      people.snapshot().forEach((w, i) => {
        if (w.mode === 'queue' && !line.includes(i)) line.push(i);
      });
    }
    expect(served).toHaveLength(10);
    expect(served).toEqual(line);
    // Another sale that is interrupted by a closing gets exactly one cancellation.
    for (let frame = 0; frame < 120 && people.queueLength(shop.id); frame++) people.update(1/30,clock += 1/30);
    const cancelled: (number | null)[] = [];
    const actor = people.sendTo(0, shop.id, true, (id, at) => cancelled.push(at ? null : id));
    expect(actor).not.toBeNull();
    people.setPlaces([]);
    people.setCount(0);
    expect(cancelled).toEqual([actor]);
  } finally {
    people.dispose();
  }
});

it('recognizes checkout only while the front shopper is being served at its own counter', () => {
  const size = 9;
  const people = createResidents({ size, heightAt: () => 0 } as TerrainField, 31);
  try {
    people.setWorld({ size, blocked: new Uint8Array(size * size), road: new Uint8Array(size * size) });
    people.setPlaces([{ id: 'cafe', kind: 'shop', x0: 4, y0: 4, w: 3, d: 2, weight: 1 }]);
    people.setCount(3);
    for (let i = 0; i < 3; i++) {
      expect(people.sendTo(i, 'cafe', true)).toBe(i);
      expect(people.serving('cafe', i)).toBe(false);
    }
    const served = new Set<number>();
    for (let frame = 0; frame < 900 && served.size < 3; frame++) {
      people.update(1 / 30, frame / 30);
      const serving = [0, 1, 2].filter(i => people.serving('cafe', i));
      expect(serving.length).toBeLessThanOrEqual(1);
      for (const i of serving) {
        expect(people.residentAt(i)?.mode).toBe('queue');
        expect(people.serving('another-shop', i)).toBe(false);
        served.add(i);
      }
    }
    expect(served.size).toBe(3);
  } finally {
    people.dispose();
  }
});
