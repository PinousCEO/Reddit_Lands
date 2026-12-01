import * as THREE from 'three';

/**
 * Effects for the lot a player marked for a new creation:
 *  - a glowing, marching outline with lit tile seams on the ground
 *  - a column of light over the lot while the piece is being made
 *  - motes that drift up when idle and spiral inward in a flurry while working
 *  - a shockwave ring and an outward burst when the piece lands
 * Everything is additive and computed on the GPU; colors go above 1 so the
 * bloom pass makes them glow. The surrounding darkening ("spotlight") lives in
 * the shared material patch (shader/common.ts), driven by Engine.
 */

export type LotRect = { x0: number; y0: number; w: number; d: number };

export type LotFx = {
  group: THREE.Group;
  /** Shows the effect on a lot (world-space center and size in tiles), or hides it. */
  set: (lot: { cx: number; cz: number; w: number; d: number; ground: number } | null, busy: boolean) => void;
  /** Plays the landing burst at the last lot. */
  burst: () => void;
  update: (dt: number, time: number, pixelRatio: number) => void;
  dispose: () => void;
};

const MOTES = 320;
const GOLD = new THREE.Color('#ffd76a');

const GROUND_FRAG = /* glsl */ `
uniform vec2 uHalf;
uniform float uTime;
uniform float uBusy;
uniform float uBurst;
uniform float uShow;
varying vec2 vP;

void main() {
  vec2 p = vP;
  vec2 q = abs(p) - uHalf;
  float sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
  float inside = step(sd, 0.0);

  // Outline with dashes that march around the lot (faster while working).
  float along = q.x > q.y ? p.y * sign(p.x) : -p.x * sign(p.y);
  float dash = smoothstep(0.2, 0.55, abs(fract(along * 1.1 - uTime * (0.5 + uBusy * 2.2)) - 0.5) * 2.0);
  float line = smoothstep(0.075, 0.0, abs(sd - 0.03));
  float halo = exp(-max(sd, 0.0) * 5.5) * (1.0 - inside) * 0.22;

  // Tile seams light up inside the lot, and a soft wash fills it.
  vec2 g = abs(fract(p + uHalf) - 0.5);
  float seams = smoothstep(0.45, 0.5, max(g.x, g.y)) * inside * 0.22;
  float wash = inside * (0.035 + 0.025 * sin(uTime * 3.0));

  // While working: a beam sweeps around the center and rings pulse outward.
  // atan(0, 0) is undefined; one bad pixel would spread through the bloom blur.
  float ang = atan(p.y, p.x + 1e-4);
  float sweep = pow(max(0.0, sin(ang - uTime * 3.4)), 8.0) * inside * uBusy * 0.28;
  float rings = pow(max(0.0, sin(length(p) * 5.0 - uTime * 6.0)), 6.0) * inside * uBusy * 0.12;

  // Landing shockwave.
  float r = uBurst * 5.5;
  float wave = smoothstep(0.45, 0.0, abs(length(p) - r)) * (1.0 - uBurst) * step(0.001, uBurst);

  vec3 gold = vec3(1.0, 0.82, 0.38);
  vec3 col = gold * (line * (0.5 + 0.6 * dash) * 1.15 + halo + seams + wash + sweep + rings) * uShow;
  col += vec3(1.0, 0.95, 0.8) * wave * 0.9;
  gl_FragColor = vec4(clamp(col, 0.0, 6.0), 1.0);
}
`;

const PILLAR_FRAG = /* glsl */ `
uniform float uTime;
uniform float uBusy;
varying vec3 vN;
varying vec2 vUv2;

void main() {
  // Side walls only.
  if (abs(vN.y) > 0.5) discard;
  float h = vUv2.y;
  float fade = pow(clamp(1.0 - h, 0.0, 1.0), 2.2);
  float streaks = 0.55 + 0.45 * sin(vUv2.x * 38.0 + sin(h * 7.0 - uTime * 2.0) * 2.0);
  float rise = 0.6 + 0.4 * sin(h * 16.0 - uTime * 7.0);
  vec3 col = vec3(1.0, 0.84, 0.45) * fade * streaks * rise * uBusy * 0.26;
  gl_FragColor = vec4(clamp(col, 0.0, 6.0), 1.0);
}
`;

const MOTE_VERT = /* glsl */ `
attribute vec3 aSeed;
uniform vec2 uHalf;
uniform float uTime;
uniform float uBusy;
uniform float uBurst;
uniform float uShow;
uniform float uPx;
varying float vAlpha;
varying float vHue;

void main() {
  float speed = mix(0.22, 0.75, uBusy) * (0.5 + aSeed.x);
  float life = fract(aSeed.y + uTime * speed);
  // Fewer motes when idle.
  float on = step(aSeed.z, mix(0.3, 1.0, max(uBusy, step(0.001, uBurst))));

  // Idle: drift straight up. Working: spiral inward and up, like being drawn into the build.
  float ang = aSeed.z * 6.2832 + uTime * (0.4 + uBusy * 3.2) * (0.4 + aSeed.x) + life * uBusy * 4.0;
  float reach = mix(1.0, mix(1.25, 0.12, life), uBusy);
  vec2 ring = vec2(cos(ang), sin(ang)) * (0.25 + 0.85 * aSeed.x) * reach;
  vec2 idle = (vec2(aSeed.x, fract(aSeed.z * 7.31)) * 2.0 - 1.0);
  vec2 xz = mix(idle, ring, uBusy) * (uHalf + 0.15);
  float top = mix(1.5, 3.6, uBusy);
  float y = 0.08 + life * top;

  // Landing burst: everything flies outward in an arc.
  if (uBurst > 0.001) {
    float b = uBurst;
    vec2 dir = vec2(cos(aSeed.z * 6.2832), sin(aSeed.z * 6.2832));
    xz = dir * (0.2 + b * (1.5 + 3.5 * aSeed.x));
    y = 0.2 + (b * (2.2 + aSeed.y * 2.0) - b * b * 3.0) * (0.6 + aSeed.x);
    life = b;
  }

  vec4 mv = modelViewMatrix * vec4(xz.x, y, xz.y, 1.0);
  gl_Position = projectionMatrix * mv;
  float twinkle = 0.6 + 0.4 * sin(uTime * 9.0 * (0.5 + aSeed.y) + aSeed.z * 40.0);
  float fade = max(0.0, sin(clamp(life, 0.0, 1.0) * 3.14159));
  gl_PointSize = (4.0 + 11.0 * aSeed.x) * (0.4 + 0.6 * fade) * twinkle * uPx * on * max(uShow, step(0.001, uBurst));
  vAlpha = fade * on;
  vHue = aSeed.y;
}
`;

const MOTE_FRAG = /* glsl */ `
varying float vAlpha;
varying float vHue;

void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  // Soft dot with a four-point glint.
  float dot = smoothstep(0.5, 0.0, d);
  float glint = max(0.0, 1.0 - abs(c.x) * 14.0) * max(0.0, 1.0 - abs(c.y) * 2.2) + max(0.0, 1.0 - abs(c.y) * 14.0) * max(0.0, 1.0 - abs(c.x) * 2.2);
  vec3 col = mix(vec3(1.0, 0.8, 0.36), vec3(1.0, 0.98, 0.9), step(0.6, vHue));
  col = mix(col, vec3(1.0, 0.56, 0.44), step(0.88, vHue));
  gl_FragColor = vec4(clamp(col * (dot * dot * 1.2 + glint * 0.6) * vAlpha * 0.95, 0.0, 3.0), 1.0);
}
`;

const VERT = /* glsl */ `
varying vec2 vP;
varying vec3 vN;
varying vec2 vUv2;
void main() {
  // Tile-space offset from the lot center, whatever the mesh is scaled to.
  vP = (modelMatrix * vec4(position, 1.0)).xz - (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xz;
  vN = normal;
  vUv2 = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const createLotFx = (): LotFx => {
  const group = new THREE.Group();
  group.name = 'lot-fx';
  group.visible = false;

  const shared = { uHalf: { value: new THREE.Vector2(1, 1) }, uTime: { value: 0 }, uBusy: { value: 0 }, uBurst: { value: 0 }, uShow: { value: 0 } };
  const additive = { transparent: true, blending: THREE.AdditiveBlending, depthWrite: false } as const;

  const groundGeo = new THREE.PlaneGeometry(1, 1);
  groundGeo.rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(groundGeo, new THREE.ShaderMaterial({ uniforms: shared, vertexShader: VERT, fragmentShader: GROUND_FRAG, depthTest: false, ...additive }));
  ground.renderOrder = 8;
  ground.frustumCulled = false;

  const pillarGeo = new THREE.BoxGeometry(1, 1, 1);
  pillarGeo.translate(0, 0.5, 0);
  const pillar = new THREE.Mesh(pillarGeo, new THREE.ShaderMaterial({ uniforms: shared, vertexShader: VERT, fragmentShader: PILLAR_FRAG, side: THREE.DoubleSide, ...additive }));
  pillar.renderOrder = 9;
  pillar.frustumCulled = false;

  const moteGeo = new THREE.BufferGeometry();
  const seeds = new Float32Array(MOTES * 3);
  for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MOTES * 3), 3));
  moteGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));
  const moteUniforms = { ...shared, uPx: { value: 1 } };
  const motes = new THREE.Points(moteGeo, new THREE.ShaderMaterial({ uniforms: moteUniforms, vertexShader: MOTE_VERT, fragmentShader: MOTE_FRAG, depthTest: false, ...additive }));
  motes.renderOrder = 10;
  motes.frustumCulled = false;

  group.add(ground, pillar, motes);

  let shown = false;
  let busyTarget = 0;
  let burstT = -1;

  return {
    group,
    set: (lot, busy) => {
      busyTarget = busy ? 1 : 0;
      shown = lot !== null;
      if (!lot) return;
      group.visible = true;
      group.position.set(lot.cx, lot.ground + 0.05, lot.cz);
      shared.uHalf.value.set(lot.w / 2, lot.d / 2);
      // The ground quad is larger than the lot so the halo and the shockwave have room.
      ground.scale.set(lot.w + 12, 1, lot.d + 12);
      pillar.scale.set(lot.w + 0.1, 5.5, lot.d + 0.1);
    },
    burst: () => {
      burstT = 0;
      group.visible = true;
    },
    update: (dt, time, pixelRatio) => {
      if (!group.visible) return;
      shared.uTime.value = time;
      moteUniforms.uPx.value = pixelRatio;
      const k = Math.min(1, dt * 5);
      shared.uBusy.value += (busyTarget - shared.uBusy.value) * k;
      shared.uShow.value += ((shown ? 1 : 0) - shared.uShow.value) * Math.min(1, dt * 7);
      if (burstT >= 0) {
        burstT += dt / 1.1;
        shared.uBurst.value = Math.min(1, burstT);
        if (burstT >= 1) {
          burstT = -1;
          shared.uBurst.value = 0;
        }
      }
      if (!shown && burstT < 0 && shared.uShow.value < 0.01) group.visible = false;
    },
    dispose: () => {
      groundGeo.dispose();
      pillarGeo.dispose();
      moteGeo.dispose();
      (ground.material as THREE.Material).dispose();
      (pillar.material as THREE.Material).dispose();
      (motes.material as THREE.Material).dispose();
    },
  };
};

export { GOLD as LOT_GOLD };
