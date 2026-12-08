import { describe, expect, it } from 'vitest';
import { Mesh, Scene } from 'three';
import type { CoastView, Crossing } from '../../shared/economy/coast';
import { coastalFerries } from './coastalFerry';

function sailing(path: number[], passengerPath?: number[]) {
  const scene = new Scene();
  const trip: Crossing = { path, dock: 'quay', operator: 'neighbor', name: 'Quay', farmer: 'farmer', start: 0, end: 18_000, gross: 100, fee: 10 };
  const view: CoastView = { at: 0, farms: [{ id: 'pen', owner: trip.farmer, stock: 12, grownAt: 0, delivered: 0, trip, next: trip }] };
  let frame: (() => void) | undefined;
  const close = coastalFerries({ scene, lampGlow: {value: 0}, addFrameListener(fn) { frame = fn; return () => { frame = undefined; }; } },
    { w: 10, h: 10, t: '0'.repeat(100) }, [], () => ({ view, received: performance.now() }), passengerPath);
  function render(progress: number) {
    view.at = trip.end * progress;
    frame!();
    return scene.getObjectByName('harbor-launch')!;
  }
  return { view, render, close, scene };
}

describe('fish carrier', () => {
  it('keeps lit panes and navigation lamps attached to both moving hulls', () => {
    const s = sailing([22, 32, 42, 52, 62], [15, 16, 17, 18]);
    try {
      const carrier = s.render(.1).getObjectByName('fish-carrier') as Mesh;
      const passenger = s.scene.getObjectByName('passenger-ferry') as Mesh;
      const panes = carrier.getObjectByName('vessel-lights') as Mesh;
      const windows = passenger.getObjectByName('vessel-lights') as Mesh;
      expect(panes.parent).toBe(carrier);
      expect(windows.parent).toBe(passenger);
      expect(panes.material).toBe(windows.material);
      expect(panes.material).not.toBe(carrier.material);
      for (const part of [panes, windows]) expect(part.geometry.getAttribute('position').count).toBeGreaterThan(0);
      s.render(.7);
      s.scene.updateMatrixWorld(true);
      expect(panes.matrixWorld.equals(carrier.matrixWorld)).toBe(true);
      expect(windows.matrixWorld.equals(passenger.matrixWorld)).toBe(true);
    } finally { s.close(); }
  });

  it('keeps its loaded deck and turns at the pen before returning to its berth', () => {
    const s = sailing([22, 32, 42, 52, 62]);
    try {
      const boat = s.render(0);
      const berth = boat.position.clone();
      const body = boat.getObjectByName('fish-carrier') as Mesh;
      const wake = boat.getObjectByName('stern-wash')!;
      expect(boat.children).toHaveLength(2);
      expect(body.visible).toBe(true);
      s.render(.24);
      expect(wake.visible).toBe(true);
      const leaving = boat.rotation.y;
      s.render(.45);
      const pen = boat.position.clone();
      s.render(.5);
      expect(wake.visible).toBe(false);
      expect(boat.position.distanceTo(pen)).toBeLessThan(.001);
      expect(boat.rotation.y).toBeCloseTo(leaving);
      s.render(.5499);
      expect(boat.rotation.y).toBeCloseTo(leaving);
      s.render(.5501);
      expect(boat.position.distanceTo(pen)).toBeLessThan(.001);
      expect(Math.cos(boat.rotation.y - leaving)).toBeCloseTo(-1);
      s.render(.74);
      expect(Math.cos(boat.rotation.y - leaving)).toBeCloseTo(-1, 2);
      expect(boat.getObjectByName('fish-carrier')).toBe(body);
      expect(boat.children.filter(child => child.visible)).toEqual([body, wake]);
      delete s.view.farms[0].trip;
      s.render(1);
      expect(boat.position.distanceTo(berth)).toBeLessThan(.001);
      expect(boat.getObjectByName('fish-carrier')).toBe(body);
      expect(wake.visible).toBe(false);
    } finally { s.close(); }
    expect(s.scene.children).toHaveLength(0);
  });

  it('handles a one-cell crossing, a reroute around a corner and a closed harbor', () => {
    const s = sailing([33]);
    try {
      const boat = s.render(.24);
      expect(boat.getObjectByName('stern-wash')!.visible).toBe(false);
      expect(boat.position.x).toBe(-1.5);
      expect(boat.position.z).toBe(-1.5);
      s.view.farms[0].trip!.path = [33, 34, 44, 54];
      const angles: number[] = [];
      for (let i = 10; i < 44; i++) {
        expect(s.render(i / 100)).toBe(boat);
        angles.push(boat.rotation.y);
      }
      expect(angles.every(Number.isFinite)).toBe(true);
      expect(angles.slice(1).every((a,i) => Math.cos(a-angles[i]) > .75)).toBe(true);
      delete s.view.farms[0].trip;
      s.view.farms[0].next = null;
      expect(s.render(1)).toBeUndefined();
    } finally { s.close(); }
  });
});
