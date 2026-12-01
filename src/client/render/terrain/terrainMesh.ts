import * as THREE from 'three';
import { GLSL_GRASS_TINT, grassUniforms, patchMaterial } from '../shader/common';
import type { TerrainField } from './terrainField';

export type TerrainMesh = {
  mesh: THREE.Mesh;
  /** 0..1 visibility of the tile grid overlay (editor mode). */
  grid: { value: number };
  /** Re-reads heights from the field after it was updated. */
  refresh: () => void;
  dispose: () => void;
};

const FRAGMENT_PARS = /* glsl */ `
uniform sampler2D uSplatA;
uniform sampler2D uSplatB;
uniform float uTiles;
uniform float uGrid;
${GLSL_GRASS_TINT}
float gOcc;
`;

const FRAGMENT_COLOR = /* glsl */ `
{
  vec2 xz = vWorldPos.xz;
  vec2 tuv = (xz + uTiles * 0.5) / uTiles;
  // Fine painterly warp so blended borders are never a clean gradient.
  vec2 wv = vec2(vnoise(xz * 2.6 + 3.1), vnoise(xz * 2.6 + 41.7)) - 0.5;
  vec2 suv = tuv + wv * (0.16 / uTiles);
  vec4 sa = texture2D(uSplatA, suv);
  vec4 sb = texture2D(uSplatB, suv);
  float n1 = fbm2o(xz * 1.9);
  float n2 = vnoise(xz * 7.5);
  float n3 = vnoise(xz * 23.0);

  // Height-style sharpening: soft data, crisp but organic transitions.
  float wG = sa.r + (n1 - 0.5) * 0.22;
  float wD = sa.g + (n2 - 0.5) * 0.16;
  float wS = sa.b;
  float wT = sa.a + (n1 - 0.5) * 0.12;
  float wR = sb.r * 1.12 + (n2 - 0.5) * 0.08;
  float wW = sb.g;
  float k = 7.0;
  wG = pow(max(wG, 0.0), k); wD = pow(max(wD, 0.0), k); wS = pow(max(wS, 0.0), k);
  wT = pow(max(wT, 0.0), k); wR = pow(max(wR, 0.0), k); wW = pow(max(wW, 0.0), k);
  float sum = wG + wD + wS + wT + wR + wW + 1e-5;

  vec3 grass = grassTint(xz) * (0.93 + 0.14 * n2);
  vec3 dirt = mix(vec3(0.640, 0.470, 0.330), vec3(0.760, 0.600, 0.440), n1) * (0.94 + 0.12 * n3);
  vec3 sand = mix(vec3(0.925, 0.845, 0.640), vec3(0.975, 0.915, 0.740), n1) * (0.97 + 0.06 * n3);
  vec3 stone = mix(vec3(0.640, 0.640, 0.625), vec3(0.780, 0.770, 0.735), n1);
  stone *= 0.9 + 0.2 * smoothstep(0.35, 0.65, vnoise(xz * 3.3 + 7.0));
  vec3 road = mix(vec3(0.840, 0.755, 0.585), vec3(0.905, 0.835, 0.675), n1);
  // Rounded cobbles: cheap cellular pattern, only evaluated on paths.
  if (sb.r > 0.04) {
    vec2 cp = xz * 3.4;
    vec2 ci = floor(cp);
    vec2 cf = fract(cp);
    float d1 = 9.0;
    float cid = 0.0;
    for (int oy = -1; oy <= 1; oy++) {
      for (int ox = -1; ox <= 1; ox++) {
        vec2 o = vec2(float(ox), float(oy));
        float hsh = hash12(ci + o);
        vec2 pt = o + 0.5 + (vec2(hsh, fract(hsh * 57.3)) - 0.5) * 0.7 - cf;
        float dd = dot(pt, pt);
        if (dd < d1) { d1 = dd; cid = hsh; }
      }
    }
    float stone = 1.0 - smoothstep(0.1, 0.34, d1);
    vec3 cobble = road * (0.97 + 0.16 * cid) + vec3(0.02, 0.012, 0.0) * (cid - 0.5);
    road = mix(road * 0.86, cobble * 1.05, stone);
  }
  road *= 0.97 + 0.06 * n3;
  vec3 bed = mix(vec3(0.800, 0.760, 0.580), vec3(0.700, 0.740, 0.620), n1);

  vec3 c = (grass * wG + dirt * wD + sand * wS + stone * wT + road * wR + bed * wW) / sum;

  // Worn edge where grass meets path or sand.
  float edge = (wG / sum) * (1.0 - wG / sum) * 4.0;
  c = mix(c, c * vec3(0.90, 0.86, 0.74), edge * 0.38);

  // Wet sand near the water line, cooler and deeper below it.
  float wet = smoothstep(0.075, -0.01, vWorldPos.y);
  c = mix(c, c * vec3(0.76, 0.74, 0.70), wet * 0.75);
  float deep = smoothstep(-0.05, -0.55, vWorldPos.y);
  c = mix(c, vec3(0.42, 0.66, 0.68), deep * 0.55);

  // Slopes read slightly earthier.
  float slope = 1.0 - clamp(vTerrainN.y, 0.0, 1.0);
  c = mix(c, c * vec3(0.84, 0.80, 0.72), smoothstep(0.08, 0.4, slope) * (1.0 - wet));

  gOcc = sb.b;
  c *= 1.0 - 0.34 * gOcc;

  if (uGrid > 0.001) {
    vec2 g = abs(fract(xz) - 0.5);
    float d = 0.5 - max(g.x, g.y);
    float aa = fwidth(xz.x) + fwidth(xz.y);
    float line = 1.0 - smoothstep(0.012, 0.012 + aa * 1.5, d);
    c = mix(c, vec3(1.0, 0.98, 0.92), line * uGrid * 0.55 * (1.0 - deep));
  }
  diffuseColor.rgb = c;
}
`;

export const buildTerrainMesh = (field: TerrainField, subdivisions = 4): TerrainMesh => {
  const n = field.size * subdivisions;
  const half = field.size / 2;
  const verts = (n + 1) * (n + 1);
  const pos = new Float32Array(verts * 3);
  const idx = new Uint32Array(n * n * 6);
  const fill = (): void => {
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const k = (j * (n + 1) + i) * 3;
        const wx = i / subdivisions - half;
        const wz = j / subdivisions - half;
        pos[k] = wx;
        pos[k + 1] = field.heightAt(wx, wz);
        pos[k + 2] = wz;
      }
    }
  };
  fill();
  let t = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      const b = a + 1;
      const c = a + n + 1;
      const d = c + 1;
      idx[t++] = a;
      idx[t++] = c;
      idx[t++] = b;
      idx[t++] = b;
      idx[t++] = c;
      idx[t++] = d;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();

  const grid = { value: 0 };
  const material = patchMaterial(new THREE.MeshStandardMaterial({ roughness: 0.96, metalness: 0 }), {
    key: 'terrain',
    uniforms: {
      uSplatA: { value: field.splatA },
      uSplatB: { value: field.splatB },
      uTiles: { value: field.size },
      uHeightTex: { value: field.heightTex },
      uGrid: grid,
      ...grassUniforms,
    },
    // Heights and normals are read from the field's height texture, so an
    // edited field shows up without touching the mesh on the CPU.
    vertexPars: `varying vec3 vTerrainN;
uniform sampler2D uHeightTex;
uniform float uTiles;
float terrainH(vec2 xz) { return texture2D(uHeightTex, (xz + uTiles * 0.5) / uTiles).r; }`,
    vertexNormal: `{
  float e = 0.22;
  float hl = terrainH(position.xz - vec2(e, 0.0));
  float hr = terrainH(position.xz + vec2(e, 0.0));
  float hu = terrainH(position.xz - vec2(0.0, e));
  float hd = terrainH(position.xz + vec2(0.0, e));
  objectNormal = normalize(vec3(hl - hr, 2.0 * e, hu - hd));
  vTerrainN = objectNormal;
}`,
    vertexTransform: 'transformed.y = terrainH(position.xz);',
    fragmentPars: `varying vec3 vTerrainN;\n${FRAGMENT_PARS}`,
    fragmentColor: FRAGMENT_COLOR,
    fragmentLight: 'outgoingLight *= cloudShade(vWorldPos.xz);',
  });

  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.name = 'terrain';
  return {
    mesh,
    grid,
    // Nothing to do on the CPU: the shader reads the updated height texture.
    refresh: () => undefined,
    dispose: () => {
      geo.dispose();
      material.dispose();
    },
  };
};
