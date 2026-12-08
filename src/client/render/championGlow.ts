import * as THREE from 'three';
import { sharedUniforms } from './shader/common';

/** One building to light up: its own shape where it stands, how tall it is and how wide. */
export type GlowPart = { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4; height: number; radius: number };
/** What the spotlight came from (the island trophy, the golf flag): it glows too, and a line of light runs from it to each building. */
export type GlowSource = { parts: GlowPart[]; foot: THREE.Vector3; height: number; radius: number };

/** Gold for a champion; other spotlights pass their own colour (silver, bronze, coral, sky). */
export const GLOW_GOLD = '#ffc53a';

/**
 * A champion's buildings shine: a gold rim traced around each one's own silhouette, a warm sheen on its walls,
 * a column of light rising from it (readable even from the whole-island view) and a ring rippling out at its
 * foot. Everything breathes on the island clock; it grows in when shown.
 */
export const buildChampionGlow = (parts: readonly GlowPart[], color: string = GLOW_GOLD, source?: GlowSource) => {
  const GOLD = new THREE.Color(color);
  // The sheen and the beam's core: the same hue, much paler.
  const WARM = GOLD.clone().lerp(new THREE.Color('#ffffff'), 0.72);
  const group = new THREE.Group();
  group.name = 'champion-glow';
  const grow = { value: 0 };
  /** The lines from the source draw themselves out a little slower than the glow grows. */
  const draw = { value: 0 };
  const common = { uTime: sharedUniforms.uTime, uGrow: grow, uGold: { value: GOLD }, uWarm: { value: WARM } };

  // The rim: the building's own surfaces pushed out along their normals and drawn from behind.
  const rim = new THREE.ShaderMaterial({
    uniforms: { ...common, uWidth: { value: 0.075 } },
    vertexShader: /* glsl */ `
      uniform float uWidth; uniform float uGrow;
      void main() {
        float len = length(normal);
        vec3 p = position + (len > 1e-4 ? normal / len : vec3(0.0)) * uWidth * uGrow;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uGrow; uniform vec3 uGold;
      void main() {
        float pulse = 0.8 + 0.2 * sin(uTime * 3.2);
        gl_FragColor = vec4(uGold * (1.05 + 0.25 * pulse), 0.95 * uGrow);
      }`,
    // A solid gold outline reads on a bright day; added light would vanish against pale walls.
    side: THREE.BackSide, transparent: true, depthWrite: false,
  });
  // The sheen: bright at the silhouette's edges, faint in the middle, like low sun on the walls.
  const sheen = new THREE.ShaderMaterial({
    uniforms: common,
    vertexShader: /* glsl */ `
      varying float vEdge;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        // Kit models have a few faces without a usable normal: no sheen there rather than NaN, which the
        // post-processing blur would spread across the whole frame.
        vec3 n = mat3(modelMatrix) * normal;
        float len = length(n);
        vec3 toEye = normalize(cameraPosition - world.xyz);
        vEdge = len > 1e-4 ? 1.0 - abs(dot(n / len, toEye)) : 0.0;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uGrow; uniform vec3 uWarm; varying float vEdge;
      void main() {
        float pulse = 0.8 + 0.2 * sin(uTime * 3.2 + 1.2);
        float a = (0.2 + 0.8 * pow(clamp(vEdge, 0.0, 1.0), 1.8)) * pulse * uGrow;
        gl_FragColor = vec4(uWarm, a == a ? clamp(a, 0.0, 1.0) : 0.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  // The column of light: open-ended, brightest at the roof, gone well above it.
  const beam = new THREE.ShaderMaterial({
    uniforms: common,
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uGrow; uniform vec3 uGold; varying vec2 vUv;
      void main() {
        float fade = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 1.6);
        float shimmer = 0.75 + 0.25 * sin(vUv.y * 14.0 - uTime * 4.0);
        float edge = 0.35 + 0.65 * sqrt(abs(sin(vUv.x * 3.14159 * 2.0)));
        float a = 0.5 * fade * shimmer * edge * uGrow;
        gl_FragColor = vec4(uGold, a == a ? clamp(a, 0.0, 1.0) : 0.0);
      }`,
    side: THREE.DoubleSide, transparent: true, depthWrite: false,
  });
  // Its bright core, added on top.
  const core = new THREE.ShaderMaterial({
    uniforms: common,
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uGrow; uniform vec3 uWarm; varying vec2 vUv;
      void main() {
        float fade = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 2.2);
        float a = 0.75 * fade * (0.8 + 0.2 * sin(uTime * 5.0 - vUv.y * 9.0)) * uGrow;
        gl_FragColor = vec4(uWarm, a == a ? clamp(a, 0.0, 1.0) : 0.0);
      }`,
    side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  // The ring at its foot, rippling outwards.
  const ring = new THREE.ShaderMaterial({
    uniforms: common,
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uGrow; uniform vec3 uGold; varying vec2 vUv;
      void main() {
        float r = length(vUv - 0.5) * 2.0;
        float wave = fract(uTime * 0.55);
        float band = smoothstep(0.09, 0.0, abs(r - mix(0.45, 1.0, wave))) * (1.0 - wave);
        float base = smoothstep(0.5, 0.42, abs(r - 0.42)) * 0.25;
        gl_FragColor = vec4(uGold, (band * 0.9 + base * 1.6) * step(r, 1.0) * uGrow);
      }`,
    transparent: true, depthWrite: false,
  });

  // The line from the source: pulses of light run along it, from the trophy to the shop.
  const link = new THREE.ShaderMaterial({
    uniforms: { ...common, uDraw: draw, uSoft: { value: 1 } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uDraw; uniform float uSoft; uniform vec3 uGold; uniform vec3 uWarm; varying vec2 vUv;
      void main() {
        float travel = fract(vUv.x * 3.0 - uTime * 0.8);
        float pulse = smoothstep(0.0, 0.06, travel) * smoothstep(0.32, 0.08, travel);
        float drawn = smoothstep(uDraw * 1.05, uDraw * 1.05 - 0.04, vUv.x);
        float a = (0.45 + 0.55 * pulse) * drawn * uSoft;
        gl_FragColor = vec4(mix(uGold, uWarm, pulse), a == a ? clamp(a, 0.0, 1.0) : 0.0);
      }`,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  });
  // A wide, faint halo around each line so it reads even from the whole-island view.
  const linkHalo = link.clone();
  linkHalo.uniforms = { ...link.uniforms, uSoft: { value: 0.3 } };
  const linkGeos: THREE.BufferGeometry[] = [];

  const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 24, 1, true);
  beamGeo.translate(0, 0.5, 0);
  const ringGeo = new THREE.PlaneGeometry(1, 1);
  ringGeo.rotateX(-Math.PI / 2);
  const foot = new THREE.Vector3(), turn = new THREE.Quaternion(), size = new THREE.Vector3();
  /** A building gets the full treatment; the source only a gold outline, so it stays plainly itself. */
  const lightUp = (part: GlowPart, column: boolean): void => {
    for (const material of column ? [rim, sheen] : [rim]) {
      const mesh = new THREE.Mesh(part.geometry, material);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(part.matrix);
      mesh.renderOrder = 5;
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    if (!column) return;
    part.matrix.decompose(foot, turn, size);
    standing(foot, part.height, part.radius);
  };
  const standing = (at: THREE.Vector3, height: number, radius: number, column = true): void => {
    const foot = at;
    const part = { height, radius };
    const width = Math.max(0.45, part.radius * 0.75);
    for (const [material, across] of column ? [[beam, width], [core, width * 0.38]] as const : []) {
      const column = new THREE.Mesh(beamGeo, material);
      column.position.set(foot.x, foot.y + part.height * 0.6, foot.z);
      column.scale.set(across, part.height * 2 + 3.2, across);
      column.renderOrder = 6;
      group.add(column);
    }
    const halo = new THREE.Mesh(ringGeo, ring);
    halo.position.set(foot.x, foot.y + 0.04, foot.z);
    halo.scale.setScalar(part.radius * 2.6 + 0.8);
    halo.renderOrder = 4;
    group.add(halo);
  };
  for (const part of parts) lightUp(part, true);
  if (source) {
    for (const part of source.parts) lightUp(part, false);
    // No column of light over the source: it would wash the trophy out. Just the ring at its foot.
    standing(source.foot.clone(), source.height, source.radius, false);
    // A line of light arcs from the top of the source to the top of each building.
    const from = source.foot.clone().add(new THREE.Vector3(0, source.height + 0.15, 0));
    for (const part of parts) {
      part.matrix.decompose(foot, turn, size);
      const to = foot.clone().add(new THREE.Vector3(0, part.height + 0.1, 0));
      const lift = from.distanceTo(to) * 0.28 + 1.2;
      const mid = from.clone().lerp(to, 0.5).add(new THREE.Vector3(0, lift, 0));
      const curve = new THREE.QuadraticBezierCurve3(from, mid, to);
      for (const [radius, material] of [[0.11, link], [0.3, linkHalo]] as const) {
        const geo = new THREE.TubeGeometry(curve, 64, radius, 8, false);
        linkGeos.push(geo);
        const line = new THREE.Mesh(geo, material);
        line.name = material === link ? 'glow-link' : 'glow-link-halo';
        line.renderOrder = 8;
        line.frustumCulled = false;
        group.add(line);
      }
    }
  }
  return {
    group,
    tick(dt: number): void {
      grow.value = Math.min(1, grow.value + dt * 2.2);
      draw.value = Math.min(1, draw.value + dt * 0.85);
    },
    dispose(): void {
      beamGeo.dispose();
      ringGeo.dispose();
      for (const geo of linkGeos) geo.dispose();
      for (const material of [rim, sheen, beam, core, ring, link, linkHalo]) material.dispose();
    },
  };
};
export type ChampionGlow = ReturnType<typeof buildChampionGlow>;
