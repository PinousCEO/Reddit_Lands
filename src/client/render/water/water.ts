import * as THREE from 'three';
import { patchMaterial } from '../shader/common';
import type { TerrainField } from '../terrain/terrainField';

export type Water = {
  mesh: THREE.Mesh;
  uniforms: {
    uShallow: { value: THREE.Color };
    uMid: { value: THREE.Color };
    uDeep: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uFoam: { value: THREE.Color };
    uSparkle: { value: number };
  };
  dispose: () => void;
};

const FRAGMENT_PARS = /* glsl */ `
uniform sampler2D uHeightTex;
uniform float uTiles;
uniform vec3 uShallow;
uniform vec3 uMid;
uniform vec3 uDeep;
uniform vec3 uHorizon;
uniform vec3 uFoam;
uniform float uSparkle;
uniform float uFadeNear;
uniform float uFadeFar;
float gFoam;
float gFade;
float gSpark;
`;

const FRAGMENT_COLOR = /* glsl */ `
{
  vec2 xz = vWorldPos.xz;
  vec2 tuv = (xz + uTiles * 0.5) / uTiles;
  float inside = step(0.0, tuv.x) * step(tuv.x, 1.0) * step(0.0, tuv.y) * step(tuv.y, 1.0);
  float h = mix(-0.62, texture2D(uHeightTex, clamp(tuv, 0.0, 1.0)).r, inside);
  float depth = max(0.0, -h);
  float t = uTime;

  // Depth ramp: glassy shallows -> turquoise -> soft blue.
  vec3 c = mix(uShallow, uMid, smoothstep(0.02, 0.26, depth));
  c = mix(c, uDeep, smoothstep(0.22, 0.6, depth));

  // Slow painterly streaks of lighter water.
  vec2 flow = xz * 0.3 + vec2(t * 0.025, t * 0.015);
  float warp = fbm2o(flow * 1.7 - t * 0.02);
  float streak = fbm2o(flow + warp * 1.4);
  c += (smoothstep(0.38, 0.78, streak) - 0.45) * 0.05 * vec3(0.9, 1.0, 1.0);
  // Thin hand-drawn ripple lines, broken up so they never tile.
  float wn = fbm2o(xz * 0.34 + vec2(t * 0.035, -t * 0.028) + warp * 0.9);
  float ripple = 1.0 - smoothstep(0.012, 0.04, abs(fract(wn * 4.0) - 0.5));
  ripple *= smoothstep(0.5, 0.72, vnoise(xz * 0.8 + 7.0 + t * 0.05)) * smoothstep(0.12, 0.4, depth);
  c += ripple * 0.05;

  // Shore foam: a wobbly lip right at the edge plus bands that roll in.
  float wob = vnoise(xz * 3.1 + t * 0.25) * 0.5 + vnoise(xz * 7.3 - t * 0.2) * 0.25;
  float lip = 1.0 - smoothstep(0.012, 0.045 + wob * 0.05, depth);
  float phase = depth * 26.0 + t * 1.15 + wob * 4.5;
  float band = smoothstep(0.80, 0.96, sin(phase) * 0.5 + 0.5);
  band *= smoothstep(0.3, 0.05, depth) * smoothstep(0.35, 0.6, vnoise(xz * 2.2 + t * 0.12) + 0.25);
  gFoam = clamp(lip + band * 0.75, 0.0, 1.0) * step(0.0005, depth);
  c = mix(c, uFoam, gFoam);

  // Twinkling sun sparkles, away from shore.
  vec2 sp = xz * 3.4 + vec2(t * 0.22, -t * 0.15);
  float tw = vnoise(sp) * vnoise(sp * 2.3 + 13.0 - t * 0.45);
  gSpark = smoothstep(0.64, 0.71, tw) * smoothstep(0.1, 0.35, depth) * uSparkle;

  float alpha = smoothstep(0.0, 0.05, depth) * mix(0.5, 1.0, smoothstep(0.03, 0.4, depth));
  alpha = max(alpha, gFoam * 0.95);

  gFade = smoothstep(uFadeNear, uFadeFar, length(xz));
  diffuseColor.rgb = c;
  diffuseColor.a = mix(alpha, 1.0, gFade);
}
`;

const FRAGMENT_LIGHT = /* glsl */ `
outgoingLight *= mix(cloudShade(vWorldPos.xz), 1.0, gFoam * 0.5);
outgoingLight += vec3(1.0, 0.97, 0.88) * gSpark * 0.55 * (1.0 - gFade);
outgoingLight = mix(outgoingLight, uHorizon, gFade);
`;

export const buildWater = (field: TerrainField): Water => {
  const uniforms = {
    uHeightTex: { value: field.heightTex },
    uTiles: { value: field.size },
    uShallow: { value: new THREE.Color('#b9ece0') },
    uMid: { value: new THREE.Color('#6fd0d2') },
    uDeep: { value: new THREE.Color('#58b4d8') },
    uHorizon: { value: new THREE.Color('#d6ecf0') },
    uFoam: { value: new THREE.Color('#ffffff') },
    uSparkle: { value: 1 },
    uFadeNear: { value: field.size * 0.4 },
    uFadeFar: { value: field.size * 0.86 },
  };
  const material = patchMaterial(
    new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false, color: '#ffffff' }),
    {
      key: 'water',
      uniforms,
      fragmentPars: FRAGMENT_PARS,
      fragmentColor: FRAGMENT_COLOR,
      fragmentLight: FRAGMENT_LIGHT,
    }
  );
  const geo = new THREE.CircleGeometry(field.size * 4, 64);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, material);
  // Shadows fall on the sea bed seen through the shallows; shadowing the
  // surface itself reads as hard dark streaks at low sun.
  mesh.receiveShadow = false;
  mesh.renderOrder = 2;
  mesh.name = 'water';
  // Where the sea starts to fade into the horizon colour (world units from the centre). A view that looks far out
  // to sea, like fishing on a phone, can push it back for a while.
  mesh.userData.fade = { near: uniforms.uFadeNear, far: uniforms.uFadeFar };
  return {
    mesh,
    uniforms,
    dispose: () => {
      geo.dispose();
      material.dispose();
    },
  };
};
