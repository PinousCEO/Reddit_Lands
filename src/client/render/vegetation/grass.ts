import * as THREE from 'three';
import { fbm2, valueNoise2 } from '../../../shared/core/noise';
import { hash2 } from '../../../shared/core/rng';
import { Terrain } from '../../../shared/world/terrain';
import { GLSL_GRASS_TINT, grassUniforms, patchMaterial } from '../shader/common';
import { GeoBuilder, ball, cyl, xf } from '../kit/builder';
import type { TerrainField, TileRect } from '../terrain/terrainField';

/**
 * Grass tufts and flowers.
 *
 * Every blade's position comes from a per-cell hash, never from a running
 * random sequence, so editing one tile cannot reshuffle the rest of the meadow.
 * Blades do not store their height or whether they are "alive": the vertex
 * shader reads the terrain's shown height and grass weight at the blade's
 * root. That is what makes grass grow in (with a little overshoot) and shrink
 * away in step with the animated terrain, with no frame of delay.
 */

export type Vegetation = {
  group: THREE.Group;
  readonly tuftCount: number;
  readonly flowerCount: number;
  /** Re-scatters the given tiles (null = everything) after the field changed. */
  refresh: (tiles: TileRect | null) => void;
  dispose: () => void;
};

/** A fan of tapered blades. uv.y = height fraction along the blade. */
const tuftGeometry = (blades: number): THREE.BufferGeometry => {
  const pos: number[] = [];
  const uv: number[] = [];
  const nor: number[] = [];
  for (let b = 0; b < blades; b++) {
    const yaw = (b / blades) * Math.PI * 2 + b * 0.9;
    const lean = 0.18 + (b % 3) * 0.12;
    const ox = Math.cos(yaw * 1.7) * 0.05;
    const oz = Math.sin(yaw * 2.3) * 0.05;
    const h = 0.8 + ((b * 37) % 10) * 0.04;
    const w = 0.055;
    const cx = Math.cos(yaw);
    const sz = Math.sin(yaw);
    const lx = -sz * lean;
    const lz = cx * lean;
    const P = (side: number, t: number, width: number): [number, number, number] => [
      ox + cx * side * width + lx * t * t,
      h * t,
      oz + sz * side * width + lz * t * t,
    ];
    const v = [P(-1, 0, w), P(1, 0, w), P(-1, 0.5, w * 0.72), P(1, 0.5, w * 0.72), P(0, 1, 0)];
    const tv = [0, 0, 0.5, 0.5, 1];
    for (const tri of [
      [0, 1, 2],
      [1, 3, 2],
      [2, 3, 4],
    ]) {
      for (const i of tri) {
        pos.push(...v[i]);
        uv.push(0, tv[i]);
        nor.push(0, 1, 0);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return g;
};

/**
 * Around a resident the camera follows, blades and flowers lie down so the person stays in sight:
 * xy = the resident's ground position, z = radius in tiles, w = 0..1 how far they lie down (eased by the engine).
 */
export const vegetationFollow = { value: new THREE.Vector4(0, 0, 0.95, 0) };

const ROOT_PARS = /* glsl */ `
uniform vec4 uFollow;
uniform sampler2D uSplatA;
uniform sampler2D uHeightTex;
uniform float uTiles;
varying vec2 vRoot;
float gGround;
`;

/** Shared by grass and flowers: find the root, grow/shrink with the ground's grass weight. */
const rootTransform = (lo: number, hi: number): string => /* glsl */ `
#ifdef USE_INSTANCING
  vRoot = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xz;
#else
  vRoot = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xz;
#endif
{
  vec2 ruv = (vRoot + uTiles * 0.5) / uTiles;
  gGround = texture2D(uHeightTex, ruv).r;
  float grow = smoothstep(${lo.toFixed(2)}, ${hi.toFixed(2)}, texture2D(uSplatA, ruv).r);
  // Overshoot on the way up: blades spring out, then settle.
  transformed *= grow * (1.0 + 0.4 * sin(grow * 3.14159));
  float aside = smoothstep(uFollow.z * 0.4, uFollow.z, distance(vRoot, uFollow.xy));
  transformed *= mix(1.0, 0.18 + 0.82 * aside, uFollow.w);
}
`;

const wind = (strength: number): string => /* glsl */ `
{
  mvPosition.y += gGround - 0.01;
  float hgt = uv.y;
  vec2 wp = mvPosition.xz;
  float gust = vnoise(wp * 0.3 - uTime * 0.55 * uWind.xy) - 0.42;
  float flutter = sin(uTime * 3.1 + wp.x * 2.3 + wp.y * 1.7) * 0.18;
  mvPosition.xz += uWind.xy * (gust * 1.7 + flutter) * hgt * hgt * ${strength.toFixed(3)} * uWind.z;
  vGust = gust;
}
`;

const flowerGeometry = (petal: string, center: string): THREE.BufferGeometry => {
  const b = new GeoBuilder();
  b.add(cyl(0.008, 0.01, 0.2, 3), '#7fb56b', xf(0, 0.1, 0), { sway: (y) => y / 0.25 });
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    // Flat 5-gon petals: flowers are dots at game scale, so keep them cheap.
    b.add(new THREE.CircleGeometry(0.032, 5), petal, xf(Math.cos(a) * 0.036, 0.215, Math.sin(a) * 0.036, -Math.PI / 2, 0, 0), { sway: 1 });
  }
  b.add(ball(0.022, 0), center, xf(0, 0.225, 0), { sway: 1 });
  const g = b.build();
  // Light flowers as if they were flat on the ground: no dark undersides.
  const n = g.getAttribute('normal');
  for (let i = 0; i < n.count; i++) n.setXYZ(i, n.getX(i) * 0.35, 1, n.getZ(i) * 0.35);
  g.normalizeNormals();
  return g;
};

export type VegetationOptions = {
  seed: number;
  /** Distance between tuft candidates in tiles. Smaller = denser. */
  spacing: number;
  flowers: number;
  /** Shared tile-grid visibility uniform (owned by the terrain). */
  grid: { value: number };
};

const FLOWER_CELLS = 3;
const VARIANTS: [string, string][] = [
  ['#fffaf0', '#f7c948'],
  ['#f9d45c', '#e59a3a'],
  ['#f6a9c0', '#fff1c9'],
  ['#c9b0ec', '#fff1c9'],
  ['#ff9f8a', '#ffe9a8'],
];

/** Writes a Y-rotation + scale + translation matrix (column-major) into `out` at `o`. */
const writeMatrix = (out: Float32Array, o: number, x: number, z: number, yaw: number, sx: number, sy: number): void => {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  out[o] = c * sx;
  out[o + 1] = 0;
  out[o + 2] = -s * sx;
  out[o + 3] = 0;
  out[o + 4] = 0;
  out[o + 5] = sy;
  out[o + 6] = 0;
  out[o + 7] = 0;
  out[o + 8] = s * sx;
  out[o + 9] = 0;
  out[o + 10] = c * sx;
  out[o + 11] = 0;
  out[o + 12] = x;
  out[o + 13] = 0;
  out[o + 14] = z;
  out[o + 15] = 1;
};

export const buildVegetation = (field: TerrainField, opts: VegetationOptions): Vegetation => {
  const group = new THREE.Group();
  group.name = 'vegetation';
  const size = field.size;
  const half = size / 2;
  const seed = opts.seed;
  const cells = Math.max(2, Math.round(1 / opts.spacing));
  const perTile = cells * cells;

  const shared = { uSplatA: { value: field.splatA }, uHeightTex: { value: field.heightTex }, uTiles: { value: field.size }, uFollow: vegetationFollow };

  // ---------------------------------------------------------------- grass
  /** Per-tile packed matrices and how many are in use. */
  const bucket = new Float32Array(size * size * perTile * 16);
  const bucketCount = new Uint16Array(size * size);

  const scatterTile = (tx: number, ty: number): void => {
    const tile = ty * size + tx;
    const start = tile * perTile * 16;
    let n = 0;
    for (let cj = 0; cj < cells; cj++) {
      for (let ci = 0; ci < cells; ci++) {
        const gi = tx * cells + ci;
        const gj = ty * cells + cj;
        const wx = tx + (ci + hash2(gi, gj, seed + 1)) / cells - half;
        const wz = ty + (cj + hash2(gi, gj, seed + 2)) / cells - half;
        const need = 0.5 + hash2(gi, gj, seed + 3) * 0.3;
        // Keep blades that are still visibly shrinking away.
        if (field.weightAt(Terrain.Grass, wx, wz) < need && field.shownGrassAt(wx, wz) < 0.3) continue;
        if (field.occlusionAt(wx, wz) > 0.55) continue;
        // Meadow patches: tall clumps and mown-looking clearings.
        const patch = fbm2(wx * 0.33 + 50, wz * 0.33 + 50, seed + 5, 3);
        const fine = valueNoise2(wx * 1.9, wz * 1.9, seed + 6);
        const tall = (0.13 + Math.max(0, patch - 0.36) * 0.62 + fine * 0.07) * (0.8 + hash2(gi, gj, seed + 4) * 0.45);
        const width = 0.85 + hash2(gi, gj, seed + 7) * 0.5;
        writeMatrix(bucket, start + n * 16, wx, wz, hash2(gi, gj, seed + 8) * Math.PI * 2, width, tall);
        n++;
      }
    }
    bucketCount[tile] = n;
  };

  const tuftGeo = tuftGeometry(4);
  const grassMat = patchMaterial(new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }), {
    key: 'grass',
    uniforms: { ...grassUniforms, ...shared, uSplatB: { value: field.splatB }, uGrid: opts.grid },
    vertexPars: `varying float vH; varying float vGust;\n${ROOT_PARS}`,
    vertexTransform: `vH = uv.y;\n${rootTransform(0.3, 0.52)}`,
    vertexWorld: wind(0.13),
    fragmentPars: `varying float vH; varying vec2 vRoot; varying float vGust;
uniform sampler2D uSplatB; uniform float uTiles; uniform float uGrid;
${GLSL_GRASS_TINT}`,
    // Always light blades with an up-facing normal so both sides match the ground.
    replaceFragment: [
      [
        '#include <normal_fragment_begin>',
        'vec3 normal = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ); vec3 nonPerturbedNormal = normal;',
      ],
    ],
    fragmentColor: `{
  vec3 base = grassTint(vRoot);
  float occ = texture2D(uSplatB, (vRoot + uTiles * 0.5) / uTiles).b;
  vec3 tip = base * 1.2 + vec3(0.05, 0.055, 0.0);
  vec3 c = mix(base * 0.84, tip, smoothstep(0.0, 1.0, vH));
  // Gusts flash the lighter underside of the blades.
  c += vec3(0.05, 0.06, 0.02) * max(0.0, vGust) * vH * 2.0;
  c *= 1.0 - 0.3 * occ;
  // Editor grid: tint blades rooted on a tile border.
  vec2 gq = abs(fract(vRoot) - 0.5);
  c = mix(c, vec3(1.0, 0.98, 0.92), step(0.455, max(gq.x, gq.y)) * uGrid * 0.5);
  diffuseColor.rgb = c;
}`,
    fragmentLight: 'outgoingLight *= cloudShade(vWorldPos.xz);',
  });
  const tufts = new THREE.InstancedMesh(tuftGeo, grassMat, size * size * perTile);
  tufts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  tufts.receiveShadow = true;
  tufts.castShadow = false;
  tufts.frustumCulled = false;
  tufts.name = 'grass';
  group.add(tufts);

  let tuftCount = 0;
  const packGrass = (): void => {
    const out = tufts.instanceMatrix.array as Float32Array;
    let n = 0;
    for (let tile = 0; tile < size * size; tile++) {
      const c = bucketCount[tile];
      if (c === 0) continue;
      const s = tile * perTile * 16;
      out.set(bucket.subarray(s, s + c * 16), n * 16);
      n += c;
    }
    tuftCount = n;
    tufts.count = n;
    tufts.instanceMatrix.clearUpdateRanges();
    tufts.instanceMatrix.addUpdateRange(0, Math.max(16, n * 16));
    tufts.instanceMatrix.needsUpdate = true;
  };

  // -------------------------------------------------------------- flowers
  const flowerMat = patchMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }), {
    key: 'flower',
    uniforms: shared,
    vertexPars: `varying float vGust;\n${ROOT_PARS}`,
    vertexTransform: rootTransform(0.55, 0.8),
    vertexWorld: wind(0.05),
    fragmentLight: 'outgoingLight *= cloudShade(vWorldPos.xz);',
  });
  // Density is expressed as a chance per candidate cell inside a flower bed.
  const flowerChance = Math.min(0.9, (opts.flowers / 1800) * 0.62);
  const flowerCap = Math.max(64, Math.ceil(opts.flowers * 1.2));
  const flowerGeos = VARIANTS.map(([petal, center]) => flowerGeometry(petal, center));
  const flowerMeshes = flowerGeos.map((geo, vi) => {
    const mesh = new THREE.InstancedMesh(geo, flowerMat, flowerCap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.name = `flowers-${vi}`;
    mesh.count = 0;
    group.add(mesh);
    return mesh;
  });

  let flowerCount = 0;
  const scatterFlowers = (): void => {
    const counts = VARIANTS.map(() => 0);
    const n = size * FLOWER_CELLS;
    for (let gj = 0; gj < n; gj++) {
      for (let gi = 0; gi < n; gi++) {
        if (hash2(gi, gj, seed + 21) > flowerChance) continue;
        const wx = (gi + hash2(gi, gj, seed + 22)) / FLOWER_CELLS - half;
        const wz = (gj + hash2(gi, gj, seed + 23)) / FLOWER_CELLS - half;
        if (fbm2(wx * 0.5 + 200, wz * 0.5 + 200, seed + 11, 2) < 0.56) continue;
        if (field.weightAt(Terrain.Grass, wx, wz) < 0.8 && field.shownGrassAt(wx, wz) < 0.55) continue;
        if (field.occlusionAt(wx, wz) > 0.4) continue;
        // Each bed leans toward one color.
        const hue = valueNoise2(wx * 0.22 + 7, wz * 0.22 + 7, seed + 12);
        const pick = hash2(gi, gj, seed + 24);
        const vi = pick < 0.72 ? Math.floor(hue * VARIANTS.length) % VARIANTS.length : Math.floor(hash2(gi, gj, seed + 25) * VARIANTS.length) % VARIANTS.length;
        if (counts[vi] >= flowerCap) continue;
        const sc = 0.85 + hash2(gi, gj, seed + 26) * 0.65;
        writeMatrix(flowerMeshes[vi].instanceMatrix.array as Float32Array, counts[vi] * 16, wx, wz, hash2(gi, gj, seed + 27) * Math.PI * 2, sc, sc * (0.9 + hash2(gi, gj, seed + 28) * 0.5));
        counts[vi]++;
      }
    }
    flowerCount = 0;
    flowerMeshes.forEach((mesh, vi) => {
      mesh.count = counts[vi];
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, Math.max(16, counts[vi] * 16));
      mesh.instanceMatrix.needsUpdate = true;
      flowerCount += counts[vi];
    });
  };

  const refresh = (tiles: TileRect | null): void => {
    const x0 = tiles ? Math.max(0, tiles.x0) : 0;
    const y0 = tiles ? Math.max(0, tiles.y0) : 0;
    const x1 = tiles ? Math.min(size - 1, tiles.x1) : size - 1;
    const y1 = tiles ? Math.min(size - 1, tiles.y1) : size - 1;
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) scatterTile(tx, ty);
    packGrass();
    scatterFlowers();
  };
  refresh(null);

  return {
    group,
    get tuftCount() {
      return tuftCount;
    },
    get flowerCount() {
      return flowerCount;
    },
    refresh,
    dispose: () => {
      tuftGeo.dispose();
      grassMat.dispose();
      flowerMat.dispose();
      flowerGeos.forEach((g) => g.dispose());
      tufts.dispose();
      flowerMeshes.forEach((m) => m.dispose());
    },
  };
};
