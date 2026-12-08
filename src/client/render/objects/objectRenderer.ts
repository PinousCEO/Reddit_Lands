import * as THREE from 'three';
import type { GlowPart } from '../championGlow';
import { getBuiltinAsset, type AssetDef } from '../../../shared/assets/catalog';
import { withFloors } from '../../../shared/validation/business';
import type { PlacedObject } from '../../../shared/world/islandGenerator';
import { buildAssetModel } from '../kit/assetModel';
import type { KitModel } from '../kit/buildingKit';
import { patchMaterial } from '../shader/common';
import type { TerrainField } from '../terrain/terrainField';
import { createSceneryFade } from './sceneryFade';

/**
 * Renders every placed object. One InstancedMesh per asset (plus one for its
 * emissive parts), all sharing two materials -> a handful of draw calls for
 * the whole island regardless of how many objects are placed.
 */

export type ObjectRenderer = {
  group: THREE.Group;
  updateCover: (subject: THREE.Vector3 | null, camera: THREE.OrthographicCamera, dt: number) => void;
  /** Nearest object under the ray. `all` also hits trees, props and decor. */
  pick: (raycaster: THREE.Raycaster, all?: boolean) => PlacedObject | null;
  /** Advances pop-in animations. Returns true while something is still animating. */
  tick: (dt: number) => boolean;
  /** A quick squash-and-stretch on one object (it was just tapped). */
  bounce: (id: string) => void;
  /** Spins and shrinks one object away, then calls `done` (it is being removed). */
  vanish: (id: string, done: () => void) => void;
  worldPositionOf: (id: string) => THREE.Vector3 | null;
  projectedBounds: (id: string, camera: THREE.Camera) => THREE.Box3 | null;
  /** World-space chimney tops of everything standing on the island. */
  smokePoints: THREE.Vector3[];
  /** World-space water spouts. */
  sprayPoints: { at: THREE.Vector3; scale: number }[];
  heightOf: (id: string) => number;
  /** The shape, placement and size of each of these objects, for drawing a glow over them. */
  glowParts: (ids: readonly string[]) => GlowPart[];
  drawCalls: number;
  assetsChanged: () => boolean;
  dispose: () => void;
};

const OBJECT_WIND = /* glsl */ `
vSway = uv.y;
if (uv.y > 0.0) {
  vec2 wp = mvPosition.xz;
  float gust = vnoise(wp * 0.22 - uTime * 0.4 * uWind.xy) - 0.45;
  float flutter = sin(uTime * 2.4 + wp.x * 3.1 + mvPosition.y * 4.0 + wp.y * 2.3);
  mvPosition.xz += uWind.xy * (gust * 1.5 + flutter * 0.22) * uv.y * uv.y * 0.085 * uWind.z;
}
`;

/**
 * Nothing on the island stands perfectly still: every object breathes with a
 * slow, tiny squash and stretch, each from its own phase (taken from where it stands).
 */
const OBJECT_BREATH = /* glsl */ `
#ifdef USE_INSTANCING
{
  float bph = instanceMatrix[3].x * 1.7 + instanceMatrix[3].z * 2.3;
  float breath = sin(uTime * 1.6 + bph);
  transformed.y *= 1.0 + 0.011 * breath;
  transformed.xz *= 1.0 - 0.0055 * breath;
}
#endif
`;

// A negative tint reserves this instance for the translucent pass. Shadows and CPU picking use its real matrix.
const FADED_INSTANCE = `
#ifdef USE_INSTANCING_COLOR
  if (instanceColor.r < 0.0) mvPosition = vec4(0.0, -1.0e7, 0.0, 1.0);
#endif
`;

export const createObjectMaterial = (): THREE.MeshStandardMaterial =>
  patchMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 }), {
    key: 'object',
    vertexPars: 'varying float vSway;',
    vertexTransform: OBJECT_BREATH,
    vertexWorld: OBJECT_WIND + FADED_INSTANCE,
    fragmentPars: 'varying float vSway;',
    fragmentColor: `{
  // Hand-painted unevenness: broad mottling everywhere, leafy speckle on foliage.
  vec3 q = vWorldPos;
  float mottle = fbm2o(q.xz * 2.4 + q.y * 1.9);
  diffuseColor.rgb *= 0.94 + 0.12 * mottle;
  float leaf = vnoise(q.xz * 10.0 + q.y * 8.0) * vnoise(q.zy * 7.0 + q.x * 6.0 + 3.0);
  diffuseColor.rgb *= mix(1.0, 0.86 + 0.5 * leaf, step(0.001, vSway));
}`,
    fragmentLight: `{
  outgoingLight *= cloudShade(vWorldPos.xz);
  // Soft sky bounce on silhouettes (view-space normal; camera is orthographic).
  float rim = pow(1.0 - clamp(normal.z, 0.0, 1.0), 3.0);
  outgoingLight += uSkyTint * rim * 0.13 * diffuseColor.rgb;
}`,
  });

export const createGlowMaterial = (glow: { value: number }): THREE.MeshStandardMaterial =>
  patchMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0 }), {
    key: 'glow',
    vertexTransform: OBJECT_BREATH,
    vertexWorld: FADED_INSTANCE,
    uniforms: { uGlow: glow },
    fragmentPars: 'uniform float uGlow; vec3 gWarm;',
    fragmentColor: `{
  gWarm = diffuseColor.rgb;
  vec3 dayGlass = mix(vec3(0.36, 0.50, 0.62), vec3(0.62, 0.76, 0.86), smoothstep(-0.2, 0.3, sin(vWorldPos.y * 9.0 + vWorldPos.x * 4.0)));
  diffuseColor.rgb = mix(dayGlass, gWarm, uGlow);
}`,
    // Lamps and fires flicker a little, each to its own rhythm.
    fragmentLight: 'outgoingLight += gWarm * uGlow * 2.6 * (0.86 + 0.14 * sin(uTime * 6.3 + vWorldPos.x * 9.0 + vWorldPos.z * 7.0) * sin(uTime * 2.1 + vWorldPos.y * 5.0));',
  });

export const isViewTarget = (def: AssetDef): boolean =>
  !!def.creatorId || def.category === 'building' || def.category === 'landmark' || def.prop === 'well' || def.prop === 'pier';

type Design = { def: AssetDef; signature: string; floors: Map<number, KitModel> };
const designs = new Map<string, Design>();

/** A refreshed design can keep its id while gaining a floor plan or receiving a moderation cover. */
const designFor = (id: string): Design | undefined => {
  const def = getBuiltinAsset(id);
  if (!def) return undefined;
  const old = designs.get(id);
  if (old?.def === def) return old;
  const signature = JSON.stringify([def.blueprint, def.recipe, def.marine, def.prop, def.category, def.footprint,
    def.walkable, def.onWater, def.amenity, def.hidden, !!def.creatorId, def.fitModelToFootprint]);
  if (old?.signature === signature) {
    old.def = def;
    return old;
  }
  if (old) for (const model of old.floors.values()) {
    model.body.dispose();
    model.glow?.dispose();
  }
  const design = { def, signature, floors: new Map<number, KitModel>() };
  designs.set(id, design);
  return design;
};

/** The model of an asset; `floors` above 1 gives the built-up version of a building (see raiseBlueprint). */
export const getKitModel = (assetId: string, floors = 1): KitModel | null => {
  const design = designFor(assetId);
  if (!design) return null;
  const cached = design.floors.get(floors);
  if (cached) return cached;
  const plain = design.def;
  const def = floors > 1 ? withFloors(plain, floors) : plain;
  const model = buildAssetModel(def);
  if (!model) return null;
  // The fountain's spout: water leaps from the top bowl.
  if (def.prop === 'fountain') model.spray = [new THREE.Vector3(0, 0, 0)];
  design.floors.set(floors, model);
  return model;
};

type Spawn = { body: THREE.InstancedMesh; glow: THREE.InstancedMesh | null; index: number; x: number; y: number; z: number; rot: number; scale: number; t: number; delay: number };

const SPAWN_SECONDS = 0.5;
/** Overshooting ease: 0 -> ~1.12 -> 1. */
const easeOutBack = (p: number): number => {
  const c = 2.2;
  const q = p - 1;
  return 1 + (c + 1) * q * q * q + c * q * q;
};

/** How long a tapped object wobbles, and how long a removed one takes to go. */
const BOUNCE_SECONDS = 0.5;
const VANISH_SECONDS = 0.34;

export const buildObjects = (objects: PlacedObject[], field: TerrainField, spawned?: ReadonlySet<string>, glow = { value: 0 }): ObjectRenderer => {
  const group = new THREE.Group();
  group.name = 'objects';
  const objectMat = createObjectMaterial();
  const glowMat = createGlowMaterial(glow);
  const half = field.size / 2;

  // One instanced mesh per design and height: a cafe with two storeys is a different model from one with one.
  const byAsset = new Map<string, PlacedObject[]>();
  for (const o of objects) {
    const key = (o.floors ?? 1) > 1 ? `${o.assetId}|${o.floors}` : o.assetId;
    const list = byAsset.get(key);
    if (list) list.push(o);
    else byAsset.set(key, [o]);
  }

  const pickables: { mesh: THREE.InstancedMesh; items: PlacedObject[]; primary: boolean; hasOwner: boolean }[] = [];
  const positions = new Map<string, THREE.Vector3>();
  const projection = new THREE.Matrix4();
  const projected = new THREE.Box3();
  const heights = new Map<string, number>();
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  let drawCalls = 0;
  const spawns: Spawn[] = [];
  /** Where each object sits in its instanced mesh, for the tap and removal animations. */
  const slots = new Map<string, { body: THREE.InstancedMesh; glow: THREE.InstancedMesh | null; index: number; x: number; y: number; z: number; rot: number; scale: number }>();
  const acts: { id: string; kind: 'bounce' | 'vanish'; t: number; done?: () => void }[] = [];
  const smokePoints: THREE.Vector3[] = [];
  const sprayPoints: { at: THREE.Vector3; scale: number }[] = [];
  const shownDesigns = new Map<string, Design | undefined>();

  for (const [, items] of byAsset) {
    const assetId = items[0].assetId;
    const design = designFor(assetId);
    shownDesigns.set(assetId, design);
    const def = design?.def;
    if (!def) continue;
    const model = getKitModel(assetId, items[0].floors ?? 1);
    if (!model) continue;
    const body = new THREE.InstancedMesh(model.body, objectMat, items.length);
    const glowMesh = model.glow ? new THREE.InstancedMesh(model.glow, glowMat, items.length) : null;
    items.forEach((o, i) => {
      const wx = o.x - half;
      const wz = o.z - half;
      const y = def.onWater ? 0 : field.heightAt(wx, wz) - 0.015;
      q.setFromAxisAngle(up, o.rot);
      m.compose(p.set(wx, y, wz), q, s.setScalar(o.scale));
      if (spawned?.has(o.id)) {
        spawns.push({ body, glow: glowMesh, index: i, x: wx, y, z: wz, rot: o.rot, scale: o.scale, t: 0, delay: 0 });
        s.setScalar(0.0001);
        m.compose(p, q, s);
      }
      body.setMatrixAt(i, m);
      glowMesh?.setMatrixAt(i, m);
      positions.set(o.id, new THREE.Vector3(wx, y, wz));
      slots.set(o.id, { body, glow: glowMesh, index: i, x: wx, y, z: wz, rot: o.rot, scale: o.scale });
      for (const pt of model.spray ?? []) sprayPoints.push({ at: pt.clone().multiplyScalar(o.scale).applyQuaternion(q).add(new THREE.Vector3(wx, y, wz)), scale: o.scale });
      for (const pt of model.smoke ?? []) smokePoints.push(pt.clone().multiplyScalar(o.scale).applyQuaternion(q).add(new THREE.Vector3(wx, y, wz)));
      heights.set(o.id, model.height * o.scale);
    });
    for (const mesh of [body, glowMesh]) {
      if (!mesh) continue;
      pickables.push({ mesh, items, primary: isViewTarget(def), hasOwner: items.some(o => !!o.owner) });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      mesh.name = assetId;
      group.add(mesh);
      drawCalls++;
    }
  }

  const fade = createSceneryFade(group, slots, glass => glass ? createGlowMaterial(glow) : createObjectMaterial());
  return {
    group,
    updateCover: fade.update,
    drawCalls,
    assetsChanged: () => {
      for (const [id, design] of shownDesigns) if (designFor(id) !== design) return true;
      return false;
    },
    pick: (raycaster, all = false) => {
      let best: { d: number; o: PlacedObject } | null = null;
      for (const pk of pickables) {
        if (!all && !pk.primary && !pk.hasOwner) continue;
        const hits = raycaster.intersectObject(pk.mesh, false);
        // A placed bench or tree can share a mesh with untouched island scenery.
        const hit = all || pk.primary ? hits[0] : hits.find(h => h.instanceId !== undefined && pk.items[h.instanceId].owner);
        if (hit && hit.instanceId !== undefined && (!best || hit.distance < best.d)) {
          best = { d: hit.distance, o: pk.items[hit.instanceId] };
        }
      }
      return best ? best.o : null;
    },
    bounce: (id) => {
      if (!slots.has(id) || acts.some((a) => a.id === id) || spawns.some((sp) => slots.get(id)?.body === sp.body && slots.get(id)?.index === sp.index)) return;
      acts.push({ id, kind: 'bounce', t: 0 });
    },
    vanish: (id, done) => {
      if (!slots.has(id)) {
        done();
        return;
      }
      for (let i = acts.length - 1; i >= 0; i--) if (acts[i].id === id) acts.splice(i, 1);
      acts.push({ id, kind: 'vanish', t: 0, done });
    },
    tick: (dt) => {
      if (spawns.length === 0 && acts.length === 0) return false;
      const touched = new Set<THREE.InstancedMesh>();
      for (let i = acts.length - 1; i >= 0; i--) {
        const a = acts[i];
        const sl = slots.get(a.id);
        if (!sl) {
          acts.splice(i, 1);
          continue;
        }
        a.t += dt;
        const k = Math.min(1, a.t / (a.kind === 'bounce' ? BOUNCE_SECONDS : VANISH_SECONDS));
        if (a.kind === 'bounce') {
          // Squash down, spring up past its size, settle: a damped wobble that keeps its feet on the ground.
          const wob = Math.sin(k * Math.PI * 3) * (1 - k) * (1 - k) * 0.22;
          q.setFromAxisAngle(up, sl.rot);
          m.compose(p.set(sl.x, sl.y, sl.z), q, s.set(sl.scale * (1 - wob * 0.6), sl.scale * (1 + wob), sl.scale * (1 - wob * 0.6)));
        } else {
          // A little hop, then it spins and shrinks into the ground.
          const e = k * k;
          const hop = Math.sin(Math.min(1, k * 2.2) * Math.PI) * 0.16;
          const size = Math.max(0.0001, (1 - e) * (1 + Math.sin(Math.min(1, k * 3) * Math.PI) * 0.12));
          q.setFromAxisAngle(up, sl.rot + e * 5.5);
          m.compose(p.set(sl.x, sl.y + hop, sl.z), q, s.setScalar(sl.scale * size));
        }
        sl.body.setMatrixAt(sl.index, m);
        sl.glow?.setMatrixAt(sl.index, m);
        touched.add(sl.body);
        if (sl.glow) touched.add(sl.glow);
        if (k >= 1) {
          acts.splice(i, 1);
          a.done?.();
        }
      }
      for (let i = spawns.length - 1; i >= 0; i--) {
        const sp = spawns[i];
        sp.t += dt;
        const k = Math.min(1, sp.t / SPAWN_SECONDS);
        const grow = Math.max(0.0001, easeOutBack(k));
        // Drop in from slightly above, squash a little on the way.
        const lift = (1 - k) * (1 - k) * 0.7;
        const squash = 1 + Math.sin(k * Math.PI) * 0.12;
        q.setFromAxisAngle(up, sp.rot + (1 - k) * (1 - k) * 0.5);
        m.compose(p.set(sp.x, sp.y + lift, sp.z), q, s.set(sp.scale * grow * squash, sp.scale * grow / squash, sp.scale * grow * squash));
        sp.body.setMatrixAt(sp.index, m);
        sp.glow?.setMatrixAt(sp.index, m);
        touched.add(sp.body);
        if (sp.glow) touched.add(sp.glow);
        if (k >= 1) spawns.splice(i, 1);
      }
      touched.forEach((mesh) => {
        mesh.instanceMatrix.needsUpdate = true;
        // The bounds were measured while the newcomer was still a speck; without this
        // a freshly placed object cannot be clicked (ray casts stop at the bounds).
        mesh.boundingSphere = null;
        mesh.boundingBox = null;
      });
      return true;
    },
    worldPositionOf: (id) => positions.get(id) ?? null,
    projectedBounds: (id, camera) => {
      const slot = slots.get(id);
      if (!slot) return null;
      const geometry = slot.body.geometry;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      projected.copy(geometry.boundingBox!);
      if (slot.glow) {
        const glass = slot.glow.geometry;
        if (!glass.boundingBox) glass.computeBoundingBox();
        projected.union(glass.boundingBox!);
      }
      slot.body.getMatrixAt(slot.index, m);
      projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(slot.body.matrixWorld).multiply(m);
      return projected.applyMatrix4(projection);
    },
    smokePoints,
    sprayPoints,
    heightOf: (id) => heights.get(id) ?? 1,
    glowParts: (ids) => ids.flatMap(id => {
      const slot = slots.get(id);
      if (!slot) return [];
      const geometry = slot.body.geometry;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const box = geometry.boundingBox!;
      const matrix = new THREE.Matrix4().compose(new THREE.Vector3(slot.x, slot.y, slot.z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), slot.rot), new THREE.Vector3().setScalar(slot.scale));
      const radius = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2 * slot.scale;
      return [{ geometry, matrix, height: heights.get(id) ?? 1, radius }];
    }),
    dispose: () => {
      fade.dispose();
      for (const mesh of group.children) if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
      objectMat.dispose();
      glowMat.dispose();
    },
  };
};

/** Footprints and occlusion blobs the terrain field needs before it is built. */
export const terrainHintsFor = (
  objects: PlacedObject[]
): { flatten: { x: number; z: number; w: number; d: number }[]; occluders: { x: number; z: number; radius: number; strength: number }[] } => {
  const flatten: { x: number; z: number; w: number; d: number }[] = [];
  const occluders: { x: number; z: number; radius: number; strength: number }[] = [];
  for (const o of objects) {
    const def = getBuiltinAsset(o.assetId);
    if (!def || def.onWater) continue;
    const odd = Math.round(o.rot / (Math.PI / 2)) % 2 !== 0;
    const w = (odd ? def.footprint[1] : def.footprint[0]) * o.scale;
    const d = (odd ? def.footprint[0] : def.footprint[1]) * o.scale;
    const isStructure =
      def.blueprint !== undefined || def.prop === 'fountain' || def.prop === 'stall' || def.prop === 'well' || (def.recipe !== undefined && def.category !== 'nature');
    if (isStructure) {
      flatten.push({ x: o.x, z: o.z, w: w * 0.9, d: d * 0.9 });
      occluders.push({ x: o.x, z: o.z, radius: Math.max(w, d) * 0.72, strength: 0.95 });
    } else if (def.prop === 'tree_round' || def.prop === 'tree_blossom' || def.prop === 'tree_pine' || (def.recipe !== undefined && def.category === 'nature')) {
      occluders.push({ x: o.x, z: o.z, radius: 0.62 * o.scale, strength: 0.6 });
    } else {
      occluders.push({ x: o.x, z: o.z, radius: 0.36 * o.scale, strength: 0.45 });
    }
  }
  return { flatten, occluders };
};
