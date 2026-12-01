import * as THREE from 'three';
import { patchMaterial } from '../shader/common';

/**
 * Chimney smoke: a few soft puffs per chimney that rise, swell, drift with the
 * wind and shrink away. Opaque little clouds (no blending), so they sit in the
 * same lighting, shadows and spotlight dimming as everything else.
 */

export type Smoke = {
  mesh: THREE.InstancedMesh;
  /** World-space chimney tops. */
  setEmitters: (points: readonly THREE.Vector3[]) => void;
  update: (time: number) => void;
  readonly emitters: number;
  dispose: () => void;
};

const PUFFS = 6;
const MAX_EMITTERS = 80;
const LIFE = 3.6;

/** Stable 0..1 value for an emitter/puff pair, so every chimney puffs to its own rhythm. */
const hash = (a: number, b: number): number => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

export const createSmoke = (): Smoke => {
  const geometry = new THREE.IcosahedronGeometry(1, 2);
  const material = patchMaterial(new THREE.MeshLambertMaterial({ color: '#f6f1ea', emissive: '#8b8f9c', emissiveIntensity: 0.32 }), { key: 'smoke' });
  const mesh = new THREE.InstancedMesh(geometry, material, MAX_EMITTERS * PUFFS);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.name = 'smoke';
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  let points: THREE.Vector3[] = [];
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();

  return {
    mesh,
    get emitters() {
      return points.length;
    },
    setEmitters: (list) => {
      points = list.slice(0, MAX_EMITTERS).map((v) => v.clone());
      mesh.count = points.length * PUFFS;
    },
    update: (time) => {
      if (points.length === 0) return;
      let i = 0;
      for (let e = 0; e < points.length; e++) {
        const base = points[e];
        for (let k = 0; k < PUFFS; k++) {
          const seed = hash(e + 1, k + 1);
          // Age 0..1; puffs are evenly staggered with a little jitter.
          const age = (((time + e * 0.37) / LIFE + k / PUFFS + seed * 0.12) % 1 + 1) % 1;
          const rise = age * (0.95 + seed * 0.35);
          const drift = age * 0.22 + age * age * 0.42;
          const sway = Math.sin(time * 1.3 + seed * 20 + age * 5) * 0.045 * age;
          p.set(base.x + drift * 0.8 + sway, base.y + rise, base.z + drift * 0.45 - sway * 0.6);
          // Swell quickly, hold, then thin out to nothing.
          const grow = Math.min(1, age / 0.22);
          const fade = 1 - Math.max(0, (age - 0.55) / 0.45);
          const size = (0.055 + 0.105 * grow * (0.75 + seed * 0.5)) * fade * fade * (3 - 2 * fade);
          s.set(size, size * 0.9, size);
          m.compose(p, q, s);
          mesh.setMatrixAt(i++, m);
        }
      }
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16);
      mesh.instanceMatrix.needsUpdate = true;
    },
    dispose: () => {
      mesh.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
};
