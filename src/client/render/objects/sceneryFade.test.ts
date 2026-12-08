import * as THREE from 'three';
import { expect, it } from 'vitest';
import { createSceneryFade } from './sceneryFade';

it('fades just the obstructing copy and its glass, then restores their solid surfaces', () => {
  const group = new THREE.Group();
  const box = new THREE.BoxGeometry(1, 1, 1);
  const makeMaterial = () => new THREE.MeshStandardMaterial();
  const body = new THREE.InstancedMesh(box, makeMaterial(), 3);
  const glass = new THREE.InstancedMesh(box, makeMaterial(), 3);
  group.add(body, glass);
  const slots = new Map([[0, 2], [0, -2], [3, 2]].map(([x, z], index) => {
    const matrix = new THREE.Matrix4().makeTranslation(x, 0, z);
    body.setMatrixAt(index, matrix);
    glass.setMatrixAt(index, matrix);
    return [String(index), { body, glow: glass, index }];
  }));
  group.updateMatrixWorld(true);
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, .1, 20);
  camera.position.z = 10;
  camera.updateMatrixWorld();
  const fade = createSceneryFade(group, slots, makeMaterial);
  const target = new THREE.Vector3();
  const tint = new THREE.Color();
  const verifyOriginal = (mesh: THREE.InstancedMesh, i: number, visible: boolean) => {
    mesh.getColorAt(i, tint);
    expect(tint.r > 0).toBe(visible);
  };
  try {
    fade.update(target, camera, .02);
    const overlays = group.children.slice(2) as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
    const painted = overlays.filter(m => m.material.colorWrite);
    expect(painted.length).toBe(2);
    const firstOpacity = painted[0].material.opacity;
    for (let i = 0; i < 40; i++) fade.update(target, camera, .02);
    for (const m of [body, glass]) {
      verifyOriginal(m, 0, false);
      verifyOriginal(m, 1, true);
      verifyOriginal(m, 2, true);
    }
    for (const m of painted) {
      expect(m.material.opacity).toBeLessThan(firstOpacity);
      expect(m.material.opacity).toBeGreaterThan(.35);
      expect(m.material.opacity).toBeLessThan(.7);
    }
    const faded = painted[0].material.opacity;
    fade.update(null, camera, .02);
    expect(painted[0].material.opacity).toBeGreaterThan(faded);
    expect(painted[0].material.opacity).toBeLessThan(1);
    for (let i = 0; i < 40; i++) fade.update(null, camera, .02);
    expect(group.children).toEqual([body, glass]);
    for (const m of [body, glass]) verifyOriginal(m, 0, true);
    // Follow across the street into a second instance of the same building, then into open space.
    fade.update(target, camera, .1);
    target.x = 3;
    for (let i = 0; i < 50; i++) fade.update(target, camera, .02);
    for (const m of [body, glass]) {
      verifyOriginal(m, 0, true);
      verifyOriginal(m, 2, false);
    }
    target.x = 5;
    for (let i = 0; i < 50; i++) fade.update(target, camera, .02);
    expect(group.children.length).toBe(2);
  } finally {
    fade.dispose();
    box.dispose();
    for (const m of [body, glass]) { m.dispose(); m.material.dispose(); }
  }
});
