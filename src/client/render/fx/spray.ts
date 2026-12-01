import * as THREE from 'three';
import { patchMaterial } from '../shader/common';

/**
 * Fountain water, drawn as flowing sheets rather than beads: a small dome
 * rising from the spout into the upper bowl, a curtain spilling from the
 * bowl's rim into the basin, and rings spreading on the basin's surface.
 * The motion is all in the shader (streaks of white running down pale
 * aqua glass); the geometry never changes. One draw call for every fountain.
 *
 * Vertex colours carry data, not colour: r = distance along the flow (0 at
 * the source, 1 where it lands), g = angle around the fountain, b = 1 for the
 * rings on the basin.
 */

export type Spray = {
  mesh: THREE.InstancedMesh;
  /** Where each fountain stands (its base) and how big it is. */
  setEmitters: (points: readonly { at: THREE.Vector3; scale: number }[]) => void;
  update: (time: number) => void;
  readonly emitters: number;
  dispose: () => void;
};

const MAX_EMITTERS = 24;
const AROUND = 36;

/** A surface of revolution through profile(t) -> [radius, height], t in 0..1. */
const sheet = (positions: number[], colors: number[], index: number[], along: number, profile: (t: number) => [number, number], ring = 0): void => {
  const base = positions.length / 3;
  for (let j = 0; j <= along; j++) {
    const t = j / along;
    const [r, y] = profile(t);
    for (let i = 0; i <= AROUND; i++) {
      const a = (i / AROUND) * Math.PI * 2;
      positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
      colors.push(t, i / AROUND, ring);
    }
  }
  for (let j = 0; j < along; j++)
    for (let i = 0; i < AROUND; i++) {
      const a = base + j * (AROUND + 1) + i;
      const b = a + AROUND + 1;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
};

const buildGeometry = (): THREE.BufferGeometry => {
  const positions: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  // From the spout: up a little, then over and down into the upper bowl.
  sheet(positions, colors, index, 10, (t) => [0.02 + 0.27 * t, 1.1 + 0.34 * t - 0.68 * t * t]);
  // From the upper bowl's rim: out and down into the basin.
  sheet(positions, colors, index, 12, (t) => [0.35 + 0.27 * t, 0.77 + 0.14 * t - 0.69 * t * t]);
  // Rings spreading on the basin and on the upper bowl.
  sheet(positions, colors, index, 6, (t) => [0.5 + 0.27 * t, 0.226], 1);
  sheet(positions, colors, index, 3, (t) => [0.12 + 0.2 * t, 0.772], 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
};

export const createSpray = (): Spray => {
  const geometry = buildGeometry();
  const material = patchMaterial(
    new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, emissive: '#bfeef5', emissiveIntensity: 0.5 }),
    {
      key: 'spray',
      fragmentColor: `{
  float along = vColor.r;
  float around = vColor.g;
  if (vColor.b > 0.5) {
    // Rings running outward over the still water, fading as they go.
    float ring = sin(along * 22.0 - uTime * 3.4 + sin(around * 25.0) * 0.6) * 0.5 + 0.5;
    diffuseColor = vec4(0.93, 1.0, 1.0, ring * ring * ring * (1.0 - along) * 0.6);
  } else {
    // Falling water: broad strands with fine threads inside them, sliding down faster as they fall.
    float fall = along * (1.0 + along) * 3.2 - uTime * 2.4;
    float strand = vnoise(vec2(around * 30.0, fall * 0.7));
    float thread = vnoise(vec2(around * 120.0 + 7.0, fall * 2.3));
    // Separate streams with clear air between them, not one glassy sheet.
    float body = smoothstep(0.5, 0.78, strand * 0.72 + thread * 0.28);
    float ends = smoothstep(0.0, 0.1, along) * (1.0 - smoothstep(0.84, 1.0, along));
    diffuseColor = vec4(mix(vec3(0.72, 0.93, 0.97), vec3(1.0), body), (0.04 + 0.86 * body) * ends);
  }
}`,
    }
  );
  const mesh = new THREE.InstancedMesh(geometry, material, MAX_EMITTERS);
  mesh.name = 'spray';
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  let count = 0;
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();

  return {
    mesh,
    get emitters() {
      return count;
    },
    setEmitters: (list) => {
      count = Math.min(list.length, MAX_EMITTERS);
      for (let i = 0; i < count; i++) {
        m.compose(list[i].at, q, s.setScalar(list[i].scale));
        mesh.setMatrixAt(i, m);
      }
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    },
    // The flow is animated in the shader from the shared clock.
    update: () => undefined,
    dispose: () => {
      mesh.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
};
