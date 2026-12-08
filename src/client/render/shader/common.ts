import * as THREE from 'three';

/** Uniforms shared by every stylized material (one object, many materials). */
export const sharedUniforms = {
  uTime: { value: 0 },
  /** xy = wind direction (normalized), z = strength, w = gust frequency. */
  uWind: { value: new THREE.Vector4(0.8, 0.6, 1, 1) },
  /** 0..1 strength of drifting cloud shadows. */
  uCloud: { value: 0.16 },
  /** World-space fill color mixed in at grazing angles (sky bounce). */
  uSkyTint: { value: new THREE.Color('#bcd6f2') },
  uSunDir: { value: new THREE.Vector3(0.5, 0.8, 0.3) },
  /** Spotlight on a lot: xy = world-space center (x, z), zw = half size. Everything else dims. */
  // Up to eight lit rectangles: a lot, the player's land, or the buildings in a spotlight.
  uSpotRects: { value: [new THREE.Vector4(0, 0, 1, 1), ...Array.from({ length: 7 }, () => new THREE.Vector4())] },
  /** How many of the rectangles are in use (0 = everything is dim). */
  uSpotCount: { value: 0 },
  /** 0 = no spotlight, 1 = surroundings fully dimmed. */
  uSpotAmount: { value: 0 },
};

export const GLSL_NOISE = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec2(17.1, -9.7);
    a *= 0.5;
  }
  return s / 0.9375;
}
float fbm2o(vec2 p) {
  return (vnoise(p) * 0.6667 + vnoise(p * 2.03 + vec2(17.1, -9.7)) * 0.3333);
}
`;

/** Drifting cloud shadow factor in [1 - uCloud, 1]. */
export const GLSL_CLOUDS = /* glsl */ `
uniform float uTime;
uniform float uCloud;
float cloudShade(vec2 worldXZ) {
  vec2 p = worldXZ * 0.055 + vec2(uTime * 0.012, uTime * 0.007);
  float n = fbm2o(p);
  return 1.0 - uCloud * smoothstep(0.48, 0.74, n);
}
`;

/** Macro grass tint shared by terrain and grass blades so they match exactly. */
export const GLSL_GRASS_TINT = /* glsl */ `
uniform vec3 uGrassA;
uniform vec3 uGrassB;
uniform vec3 uGrassC;
vec3 grassTint(vec2 worldXZ) {
  float m = fbm2o(worldXZ * 0.16 + 3.7);
  float d = vnoise(worldXZ * 0.62 - 11.3);
  vec3 c = mix(uGrassA, uGrassB, smoothstep(0.28, 0.72, m));
  return mix(c, uGrassC, smoothstep(0.55, 0.9, d) * 0.55);
}
`;

export const grassUniforms = {
  uGrassA: { value: new THREE.Color('#86b866') },
  uGrassB: { value: new THREE.Color('#a8cb72') },
  uGrassC: { value: new THREE.Color('#68a56c') },
};

type Patch = {
  uniforms?: Record<string, THREE.IUniform>;
  vertexPars?: string;
  /** Runs after beginnormal_vertex; may modify `objectNormal`. */
  vertexNormal?: string;
  /** Runs after begin_vertex; may modify `transformed` (object space). */
  vertexTransform?: string;
  /**
   * Runs on the instanced, model-space position `mvPosition` (vec4) before the
   * view transform. Use for world-space effects such as wind.
   */
  vertexWorld?: string;
  fragmentPars?: string;
  /** Runs after color_fragment; may modify `diffuseColor`. */
  fragmentColor?: string;
  /** Runs right before output; may modify `outgoingLight`. */
  fragmentLight?: string;
  /** Raw chunk replacements applied to the fragment shader first. */
  replaceFragment?: [string, string][];
  key: string;
};

/**
 * Injects stylization code into a built-in Three material while keeping its
 * lighting, shadow and fog paths. All patched materials expose `vWorldPos`.
 */
export const patchMaterial = <T extends THREE.Material>(material: T, patch: Patch): T => {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, sharedUniforms, patch.uniforms ?? {});
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vWorldPos;
uniform float uTime;
uniform vec4 uWind;
${GLSL_NOISE}
${patch.vertexPars ?? ''}`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
${patch.vertexNormal ?? ''}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
${patch.vertexTransform ?? ''}`
      )
      .replace(
        '#include <project_vertex>',
        `vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  mvPosition = batchingMatrix * mvPosition;
#endif
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
mvPosition = modelMatrix * mvPosition;
${patch.vertexWorld ?? ''}
vWorldPos = mvPosition.xyz;
mvPosition = viewMatrix * mvPosition;
gl_Position = projectionMatrix * mvPosition;`
      );
    for (const [from, to] of patch.replaceFragment ?? []) {
      shader.fragmentShader = shader.fragmentShader.replace(from, to);
    }
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vWorldPos;
uniform vec3 uSkyTint;
uniform vec4 uSpotRects[8];
uniform float uSpotCount;
uniform float uSpotAmount;
${GLSL_NOISE}
${GLSL_CLOUDS}
${patch.fragmentPars ?? ''}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
${patch.fragmentColor ?? ''}`
      )
      .replace(
        '#include <opaque_fragment>',
        `${patch.fragmentLight ?? ''}
if (uSpotAmount > 0.001) {
  // Rounded-rectangle spotlight: full light on the lot, dusk-blue shade around it.
  float sd = 1.0e4;
  for (int i = 0; i < 8; i++) {
    if (float(i) >= uSpotCount) break;
    vec2 sq = abs(vWorldPos.xz - uSpotRects[i].xy) - uSpotRects[i].zw;
    sd = min(sd, length(max(sq, 0.0)) + min(max(sq.x, sq.y), 0.0));
  }
  float lit = 1.0 - smoothstep(0.0, 1.9, sd);
  vec3 shade = outgoingLight * vec3(0.15, 0.18, 0.34);
  outgoingLight = mix(outgoingLight, mix(shade, outgoingLight, lit), uSpotAmount);
}
#include <opaque_fragment>`
      );
  };
  material.customProgramCacheKey = () => patch.key;
  return material;
};
