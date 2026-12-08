import * as T from 'three';
import type { Engine } from './Engine';
import type { FishingSpot } from './fishingSpot';
import { fishingShoal } from './fishingShoal';
import { shoreFish } from './water/shoreFish';
import { anglingWater } from './water/anglingWater';
import { chibiCrowd } from './residents/chibiCrowd';
import { anglerLook } from './kit/chibiKit';
import { fishingSleeve, spinningReel } from './kit/anglingKit';
import type { CastPlan } from '../../shared/world/fishing';

export type FishingPhase = 'ready' | 'waiting' | 'bite' | 'landing' | 'caught' | 'releasing' | 'missed';
export type FishingFrame = {
  phase: FishingPhase;
  elapsed: number;
  phaseTime: number;
  interested: boolean;
  noticedAt: number;
  plan: CastPlan;
};
export function fishingScene(engine: Engine, spot: FishingSpot, player: string, onSplash: (strength: number) => void) {
  const root = new T.Group(),
    deck = spot.deck ?? engine.groundHeight(spot.x, spot.z);
  root.name = 'shore-angling';
  root.position.set(spot.x, 0, spot.z);
  root.rotation.y = spot.yaw;
  engine.scene.add(root);
  root.updateMatrixWorld();
  const water = anglingWater(root, onSplash);
  const v = (x: number, y: number, z: number) => new T.Vector3(x, y, z);
  function part(parent: T.Object3D, geo: T.BufferGeometry, color: string, x = 0, y = 0, z = 0) {
    const m = new T.Mesh(geo, new T.MeshStandardMaterial({ color, roughness: 0.74 }));
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
    return m;
  }
  const cyl = (a: number, b: number, h: number) => new T.CylinderGeometry(a, b, h, 16);
  const up = v(0, 1, 0);
  const gear = new T.Group();
  gear.name = 'angler-deck';
  gear.position.y = deck;
  root.add(gear);
  const bucket = part(
    gear,
    new T.LatheGeometry(
      [
        [0.006, 0],
        [0.09, 0],
        [0.123, 0.17],
        [0.122, 0.19],
        [0.11, 0.19],
        [0.1, 0.16],
        [0.077, 0.02],
        [0.006, 0.02],
      ].map(([x, y]) => new T.Vector2(x, y)),
      24
    ),
    '#548484',
    -0.16,
    0,
    -0.52
  );
  const handle = part(bucket, new T.TorusGeometry(0.117, 0.009, 6, 24, Math.PI), '#efd7ae', 0, 0.17, 0);
  handle.rotation.y = 0.3;
  part(bucket, cyl(0.1, 0.1, 0.007), '#688f98', 0, 0.135, 0);
  const actor = new T.Group();
  gear.add(actor);
  const look = anglerLook(player);
  const crowd = chibiCrowd(actor, 1, 0, ['angler']);
  // The distant island figures have their arms tucked inside the coat. Give the angler articulated sleeves.
  const arms = [-1, 1].map((side) => {
    const shoulder = new T.Group();
    shoulder.position.set(side * 0.107, 0.353, 0.012);
    actor.add(shoulder);
    const elbow = new T.CatmullRomCurve3([
      v(0, 0, 0),
      v(side * 0.031, -0.041, 0.029),
      v(side * 0.041, -0.083, 0.066),
      v(side * 0.021, -0.075, 0.109),
    ]);
    const sleeve = part(shoulder, fishingSleeve(elbow, look.colors[0]), '#ffffff');
    sleeve.material.vertexColors = true;
    const cuff = part(shoulder, cyl(0.038, 0.04, 0.021), look.colors[6], side * 0.02, -0.074, 0.11);
    cuff.quaternion.setFromUnitVectors(up, elbow.getTangent(1));
    const hand = part(shoulder, new T.SphereGeometry(0.034, 24, 16), look.colors[3], side * 0.014, -0.07, 0.132);
    hand.scale.set(0.92, 0.93, 1.16);
    return { shoulder, hand };
  });
  let alive = true;
  void crowd.ready.then(() => {
    if (alive) {
      crowd.draw(look, 0, 0, 0, 0, null);
      crowd.upload();
    }
  });
  const lantern = part(gear, cyl(0.061, 0.074, 0.045), '#5c655d', 0.18, 0.023, -0.37);
  const glass = part(lantern, cyl(0.047, 0.052, 0.096), '#fff2bc', 0, 0.068, 0);
  glass.material.emissive.set('#ffd082');
  part(lantern, cyl(0.04, 0.067, 0.028), '#657466', 0, 0.128, 0);
  const loop = part(lantern, new T.TorusGeometry(0.038, 0.005, 6, 16, Math.PI), '#796749', 0, 0.143, 0);
  loop.rotation.y = 0.52;
  // Carbon blank, cork grip and coral guide wraps with a pale sight tip.
  const rodGeo = new T.BufferGeometry();
  const rings = 50,
    sides = 12;
  const rodVertices = new T.Float32BufferAttribute(new Float32Array((rings + 1) * sides * 3), 3);
  rodVertices.setUsage(T.DynamicDrawUsage);
  const rodNormals = new T.Float32BufferAttribute(new Float32Array(rodVertices.count * 3), 3).setUsage(
    T.DynamicDrawUsage
  );
  const rodColors = [],
    rodIndices = [],
    dye = new T.Color();
  for (let ring = 0; ring <= rings; ring++) {
    const u = ring / rings;
    dye.set(
      u < 0.14 ? '#d99b65' : ring === 8 || ring === 28 || ring === 42 ? '#ff7146' : u > 0.90 ? '#ffcf6e' : '#395365'
    );
    for (let j = 0; j < sides; j++) {
      rodColors.push(dye.r, dye.g, dye.b);
      const here = ring * sides + j,
        next = ring * sides + ((j + 1) % sides);
      if (ring < rings) rodIndices.push(here, next, here + sides, next, next + sides, here + sides);
    }
  }
  rodGeo
    .setAttribute('position', rodVertices)
    .setAttribute('normal', rodNormals)
    .setAttribute('color', new T.Float32BufferAttribute(rodColors, 3));
  rodGeo.setIndex(rodIndices);
  const rod = new T.Mesh(
    rodGeo,
    new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, side: T.DoubleSide })
  );
  rod.frustumCulled = false;
  rod.castShadow = true;
  root.add(rod);
  const cross = v(0, 0, 0),
    tangent = v(0, 0, 0),
    radial = v(0, 0, 0);
  const reel = spinningReel();
  const reelBasis = new T.Matrix4();
  root.add(reel.root);
  const lineGeo = new T.BufferGeometry(),
    positions = new T.Float32BufferAttribute(new Float32Array(3 * 28), 3);
  lineGeo.setAttribute('position', positions);
  const line = new T.Line(lineGeo, new T.LineBasicMaterial({ color: '#fbf0cc', transparent: true, opacity: 0.85 }));
  line.name = 'angler-line';
  line.frustumCulled = false;
  line.renderOrder = 4;
  root.add(line);
  const bob = new T.Group();
  bob.name = 'angler-float';
  root.add(bob);
  const cap = part(bob, new T.SphereGeometry(0.077, 24, 16, 0, Math.PI * 2, 0, Math.PI / 2), '#ee5943', 0, 0.055, 0);
  part(bob, new T.SphereGeometry(0.077, 24, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), '#fff3cf', 0, 0.055, 0);
  const collar = part(bob, new T.TorusGeometry(.077,.008,8,32), '#edb85e', 0,.06,0);
  collar.rotation.x = Math.PI/2;
  collar.name = 'pearl-float-collar';
  collar.visible = false;
  const marker = part(bob, cyl(0.012, 0.017, 0.105), '#e87c4b', 0, 0.175, 0);
  marker.material.emissive.set('#ff9d61');
  const swimmer = shoreFish();
  const fish = swimmer.group;
  fish.name = 'angler-catch';
  fish.visible = false;
  root.add(fish);
  const school = fishingShoal(root, spot);
  const { shoal, deep } = school;
  let selected: (typeof shoal)[number] | null = null;
  let castYaw = 0;
  const target = v(0, 0, spot.distance);
  const course = v(0, 0, 0),
    grip = v(0, 0, 0),
    tip = v(0, 0, 0),
    float = v(0, 0, 0);
  const a = v(0, 0, 0),
    b = v(0, 0, 0),
    mouth = v(0, 0.013 * Math.sin(1.2 * Math.PI), 0.31);
  const ease = T.MathUtils.smootherstep,
    lerp = T.MathUtils.lerp;
  const ray = new T.Raycaster();
  const sea = engine.scene.getObjectByName('water');
  const ground = engine.scene.getObjectByName('terrain');
  function initialAim() {
    const p = root.localToWorld(v(0, 0, spot.distance)).project(engine.rig.camera);
    const rect = engine.renderer.domElement.getBoundingClientRect();
    return { x: rect.left + (p.x + 1) * rect.width / 2, y: rect.top + (1 - p.y) * rect.height / 2 };
  }
  function castPoint(screen: { x: number; y: number }) {
    if (!sea) return null;
    const rect = engine.renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(
      new T.Vector2(((screen.x - rect.left) * 2) / rect.width - 1, 1 - ((screen.y - rect.top) * 2) / rect.height),
      engine.rig.camera
    );
    const waterHit = ray.intersectObject(sea, false)[0];
    if (!waterHit || engine.pickAt(screen.x, screen.y)) return null;
    for (const obstacle of [ground, engine.scene.getObjectByName('angling-fleet'), engine.scene.getObjectByName('island-fishing-record')]) {
      const hit = obstacle && ray.intersectObject(obstacle, true)[0];
      if (hit && hit.distance < waterHit.distance) return null;
    }
    const hit = root.worldToLocal(waterHit.point);
    if (!spot.waterAtLocal(hit.x, hit.z)) return null;
    water.wave(hit.x, hit.z, lastTime, .39);
    return hit;
  }
  const probe = new T.Vector3();
  function waterBetween(from: T.Vector3, to: T.Vector3) {
    const steps = Math.ceil(from.distanceTo(to) / .15);
    for (let i = 0; i <= steps; i++) {
      probe.lerpVectors(from, to, i / Math.max(1, steps));
      if (!spot.waterAtLocal(probe.x, probe.z)) return false;
    }
    return true;
  }
  // A fish ahead of the float or beside it turns towards it; one already past it cannot.
  // It must be able to turn onto a clear lane.
  function attract() {
    const candidates = shoal.filter(f => {
      a.subVectors(target, f.body.position).setY(0);
      const gap = a.length();
      return gap < 1.8 && gap > f.nose + .10 && a.dot(f.heading) > -.2 * gap;
    }).sort((l,r) => l.body.position.distanceToSquared(target) - r.body.position.distanceToSquared(target));
    for (const f of candidates) {
      if (f.approach(target)) { selected = f; break; }
    }
  }
  function noticeFloat(wait = 0) {
    if (selected) {
      if (!selected.arrived()) return false;
      course.copy(selected.heading);
      return true;
    }
    // Fish that swim into range while the float waits notice it too.
    attract();
    // A precise cast near a cruising fish gets its attention first. In quiet water
    // a longer wait lets a fish rise from depth, along a clear path to the float.
    if (!selected && wait >= 3.2) {
      const startAngle = target.x + target.z;
      for (const reach of [1.45, .7, .24]) {
        for (let i = 0; i < 12; i++) {
          const angle = startAngle + i * Math.PI / 6;
          b.set(target.x + Math.sin(angle) * reach, .018, target.z + Math.cos(angle) * reach);
          if (!waterBetween(b, target)) continue;
          deep.body.position.copy(b);
          deep.body.rotation.y = angle + Math.PI;
          deep.heading.set(-Math.sin(angle), 0, -Math.cos(angle));
          if (deep.approach(target)) { selected = deep; deepSince = lastTime; break; }
        }
        if (selected) break;
      }
    }
    return false;
  }
  function placeCast(point: T.Vector3) {
    selected?.leave();
    selected = null;
    target.set(point.x, 0, point.z);
    lastElapsed = 0;
    castYaw = Math.atan2(point.x, point.z);
    // A fish cruising towards the spot sees the cast and turns while the float is still in the air,
    // so a cast just ahead of it is taken within seconds instead of after the fish has swum past.
    attract();
    return false;
  }
  let lastTime = 0,
    lastElapsed = 0,
    lastWake = 0;
  let previousPhase: FishingPhase = 'ready';
  let deepSince = 0, deepReturnUntil = 0,
    releaseSplashed = false;
  const releaseFrom = v(0, 0, 0),
    releaseMouth = v(0, 0, 0),
    releaseRotation = new T.Euler();
  const pinch = new T.Vector3(), hookPath = new T.Vector3(), surfacePoint = new T.Vector3();
  let showYaw = 0, lastTailHeight = 0;
  const tailContact = new T.Vector3();
  const shoreEnd = v(0, 0, 1);
  let reelSeconds = .7, clearRun = false, swimYaw = 0;
  let hookedAt = 0,
    curvature = 0,
    releaseCurl = 0,
    shookAt = -1;
  // Wind up, snap the other way, then settle on the line.
  function flick(age: number, duration: number) {
    if (age <= 0 || age >= duration) return 0;
    const u = age / duration;
    return Math.sin(Math.PI * u) ** 2 * Math.sin(2 * Math.PI * u + 0.46);
  }
  // The line bends as one continuous stave. Its butt stays in the casting hand.
  function frame(s: FishingFrame, time: number) {
    const { phase, phaseTime, elapsed, plan } = s;
    const encounter = elapsed - s.noticedAt;
    const dt = Math.max(0, time - lastTime);
    lastTime = time;
    const entered = previousPhase !== phase;
    if (entered && phase === 'waiting') lastElapsed = 0;
    if (entered && phase === 'landing') {
      hookedAt = time - phaseTime;
      shookAt = -1;
      lastTailHeight = 0;
      const view = root.worldToLocal(engine.rig.camera.getWorldPosition(a));
      showYaw = Math.atan2(view.x, view.z) + .27;
      surfacePoint.copy(target);
      swimYaw = Math.atan2(course.x, course.z);
      clearRun = waterBetween(target, shoreEnd);
      reelSeconds = clearRun ? Math.max(.48, target.distanceTo(shoreEnd) / 3.2) : .55;
    }
    if (entered && phase === 'releasing') {
      releaseFrom.copy(fish.position);
      releaseMouth.copy(float);
      releaseRotation.copy(fish.rotation);
      releaseCurl = curvature;
    }
    if (entered && phase === 'ready') {
      if (previousPhase === 'releasing' && selected) {
        selected.rejoin(shoreEnd, fish.rotation.y, fish.scale.x);
        if (selected === deep) deepReturnUntil = time + 2.3;
      } else selected?.leave();
      selected = null;
    }
    if (entered && phase === 'missed') selected?.leave();
    previousPhase = phase;
    const release = phase === 'releasing' ? ease(phaseTime, 0, 0.9) : 0;
    const lift =
      phase === 'releasing'
        ? 1 - release
        : phase === 'caught'
        ? 1
        : phase === 'landing'
        ? ease(phaseTime, 1.25 + reelSeconds, 2.22 + reelSeconds)
        : 0;
    const landed = phase === 'landing' || phase === 'caught';
    const age = Math.max(0, time - hookedAt);
    const period = [2.75, 2.12, 3.18][plan.species];
    const struggleAge = Math.max(0, age - (2.22 + reelSeconds));
    const cycle = Math.floor(struggleAge / period);
    const beat = struggleAge % period;
    const beatLength = [0.52, 0.42, 0.65][plan.species];
    const firstKick = flick(beat, beatLength);
    const secondKick = flick(beat - beatLength * 0.93, beatLength * 0.83);
    const motion = reduceMotion.matches ? 0.18 : 1;
    const flinch = landed
      ? motion *
        (1.45 * flick(age - 0.13, 0.46) -
          flick(age - 0.64, 0.34) +
          (firstKick - 0.68 * secondKick) * (cycle % 2 === 0 ? 1 : -1))
      : 0;
    const fight = landed ? (1 - ease(age, 1.32, 1.95)) * motion : 0;
    const pull = Math.sin(age * 12.6) * fight;
    const toss = phase === 'waiting' ? Math.min(1, elapsed / 0.68) : 1;
    const castSwing = Math.sin(Math.PI * toss * 2) * (1 - toss);
    const snap = phase === 'landing' ? Math.sin(Math.PI * Math.min(1, phaseTime / 0.62)) : 0;
    glass.material.emissiveIntensity = 1.3 * engine.lampGlow.value;
    marker.material.emissiveIntensity = 0.45 * engine.lampGlow.value;
    const turn = Math.atan2(Math.sin(showYaw - castYaw), Math.cos(showYaw - castYaw));
    const facing = phase === 'ready' ? 0 : castYaw + turn * lift;
    const difference = facing - actor.rotation.y;
    // Between casts the angler breathes and settles their weight; the motion stops during a cast or a fight.
    const idle = (phase === 'ready' || phase === 'waiting') && !reduceMotion.matches ? 1 - castSwing : 0;
    actor.rotation.set(-.075 * castSwing - .09 * snap - .07 * fight + .035 * pull + .014 * idle * Math.sin(time * 1.6),
      actor.rotation.y + Math.atan2(Math.sin(difference), Math.cos(difference)) * (1 - Math.exp(-10 * dt)), 0, 'YXZ');
    const [freeArm, rodArm] = arms;
    freeArm.shoulder.rotation.set(-.31 - .27 * castSwing - 1.44 * lift, -.16 * lift, .88 * lift, 'ZXY');
    freeArm.shoulder.position.y = .353 + .073 * lift;
    rodArm.shoulder.rotation.set(-0.42 - 0.72 * castSwing - 1.1 * snap - 0.83 * lift, 0.25 * lift, 0.16 * lift);
    actor.updateWorldMatrix(true, true);
    root.worldToLocal(rodArm.hand.getWorldPosition(grip));
    tip.set(0, 0, 0);
    tip.z += 0.84 - 0.35 * lift - 0.35 * snap - 0.7 * castSwing;
    tip.y += 0.74 + 0.12 * lift - .18 * fight + .045 * pull + 0.19 * snap + 0.29 * castSwing - 0.045 * flinch;
    tip.x += lerp(-0.15, 0.23, lift) + 0.025 * flinch;
    tip.applyAxisAngle(up, actor.rotation.y).add(grip);
    root.worldToLocal(freeArm.hand.getWorldPosition(pinch));
    const bow = 0.086 + .22 * fight + 0.19 * snap + 0.13 * castSwing;
    for (let ring = 0; ring <= rings; ring++) {
      const u = ring / rings;
      a.copy(grip).lerp(tip, u);
      a.y += bow * Math.sin(Math.PI * u);
      tangent.subVectors(tip, grip);
      tangent.y += bow * Math.PI * Math.cos(Math.PI * u);
      tangent.normalize();
      cross.crossVectors(up, tangent).normalize();
      radial.crossVectors(tangent, cross);
      const radius = u < 0.14 ? 0.018 : lerp(0.012, 0.0037, u);
      for (let j = 0; j < sides; j++) {
        const angle = (2 * Math.PI * j) / sides;
        b.copy(cross).multiplyScalar(Math.cos(angle)).addScaledVector(radial, Math.sin(angle));
        rodNormals.setXYZ(ring * sides + j, b.x, b.y, b.z);
        b.multiplyScalar(radius).add(a);
        rodVertices.setXYZ(ring * sides + j, b.x, b.y, b.z);
      }
    }
    rodVertices.needsUpdate = true;
    rodNormals.needsUpdate = true;
    reel.root.position.copy(grip).lerp(tip, .075);
    reel.root.position.y += bow * Math.sin(Math.PI * .075);
    tangent.subVectors(tip, grip);
    tangent.y += bow * Math.PI * Math.cos(Math.PI * .075);
    tangent.normalize();
    cross.crossVectors(up,tangent).normalize();
    radial.crossVectors(tangent,cross);
    reel.root.quaternion.setFromRotationMatrix(reelBasis.makeBasis(cross,radial,tangent));
    if (phase === 'landing' && age < 1.25 + reelSeconds) reel.crank.rotation.x += dt * 8;
    let nibble = 0;
    if (phase === 'waiting' && s.interested) {
      for (const at of plan.nibbles) {
        const u = (encounter - at) / 0.34;
        if (u >= 0 && u < 1) nibble = Math.sin(Math.PI * u) * (1 - u);
      }
    }
    float.copy(target);
    float.y = 0.008 + 0.008 * Math.sin(time * 2.1) - nibble * 0.09;
    if (phase === 'ready' || phase === 'missed' || phase === 'landing' || phase === 'caught' || phase === 'releasing') {
      float.copy(tip);
      float.y -= 0.29;
      if (phase === 'releasing') float.lerp(releaseMouth, 1 - release);
    } else if (toss < 1) {
      float.lerpVectors(tip, target, toss);
      float.y += 0.78 * Math.sin(toss * Math.PI);
    } else if (phase === 'bite') float.y -= 0.35 * ease(phaseTime, 0, 0.135);
    bob.position.copy(float);
    bob.rotation.z = 0.055 * Math.sin(time * 2.1) + 0.58 * nibble;
    bob.visible = phase !== 'releasing' && !landed && (phase !== 'bite' || phaseTime < 0.12);
    for (const f of shoal) {
      f.body.visible = f !== selected || (!landed && phase !== 'releasing');
      if (!f.body.visible) continue;
      f.swim(dt);
      f.opacity();
      if (!reduceMotion.matches && f.leavesWake()) {
        const p = f.body.position;
        water.wake(p.x - .22 * f.heading.x, p.z - .22 * f.heading.z, time, .32 * f.body.scale.x, f.body.rotation.y);
      }
    }
    const returning = selected !== deep && time < deepReturnUntil;
    deep.body.visible = returning || (selected === deep && !landed && phase !== 'releasing');
    if (deep.body.visible) {
      deep.swim(dt);
      deep.opacity(returning ? ease(deepReturnUntil-time,0,1.1) : ease(time-deepSince,0,.85) * (phase === 'missed' ? 1-ease(phaseTime,0,.9) : 1));
    }
    if (selected && s.interested && !landed) {
      // The mouth dips with the float; the tail continues sculling to hold position.
      selected.body.rotation.x = .13 * nibble;
    }
    if (phase === 'waiting' && lastElapsed < 0.68 && elapsed >= 0.68) water.splash(target.x, target.z, time, 0.49);
    if (phase === 'waiting' && s.interested)
      for (const at of plan.nibbles)
        if (lastElapsed - s.noticedAt < at && encounter >= at) water.wave(target.x, target.z, time, 0.28);
    if (entered && phase === 'bite') water.splash(target.x, target.z, time, 0.68);
    if (entered && phase === 'landing') water.splash(target.x, target.z, time, 0.92);
    if (time - lastWake > 1.85 && phase === 'waiting' && toss === 1) {
      lastWake = time;
      water.wave(target.x, target.z, time, 0.13);
    }
    lastElapsed = elapsed;
    fish.visible = landed || (phase === 'releasing' && release < 0.96);
    if (phase === 'releasing') {
      b.copy(shoreEnd).setY(-.14);
      fish.position.lerpVectors(releaseFrom, b, release);
      fish.position.y += 0.22 * Math.sin(release * Math.PI);
      fish.rotation.set(
        lerp(releaseRotation.x, 0.32, release),
        releaseRotation.y + Math.atan2(Math.sin(-releaseRotation.y), Math.cos(-releaseRotation.y)) * release,
        lerp(releaseRotation.z, 0, release),
        'YXZ'
      );
      swimmer.curl(lerp(releaseCurl, 0.9 * Math.sin(release * 9.0), release));
      if (release > 0.8 && !releaseSplashed) {
        water.splash(fish.position.x, fish.position.z, time, 0.54);
        releaseSplashed = true;
      }
    } else releaseSplashed = false;
    if (landed) {
      swimmer.species(plan.species);
      // The held fish scales with its length, so a 72 cm bass hangs about three times as long
      // as a 24 cm trout. Even the largest tail clears the planks beneath the raised hand.
      const carriedSize = T.MathUtils.clamp(plan.cm * .0073, .2, .54);
      const size = lerp(selected?.body.scale.x ?? carriedSize, carriedSize, ease(age, .1, 1.25 + reelSeconds));
      fish.scale.setScalar(size);
      const travel = ease(age, 1.25 + reelSeconds, 2.22 + reelSeconds);
      const run = Math.min(age, 1.25);
      const theta = 3.6 * run;
      // A forward burst, then a banking turn: the snout follows the tangent of the run.
      const sideways = .32 * (1 - Math.cos(theta)) * motion;
      const forward = .38 * Math.sin(theta) * motion;
      a.set(target.x + course.z * sideways + course.x * forward, 0,
        target.z - course.x * sideways + course.z * forward);
      if (!waterBetween(target, a)) a.copy(target);
      const reel = ease(age, 1.25, 1.25 + reelSeconds);
      if (clearRun && reel > 0 && waterBetween(a, shoreEnd)) a.lerp(shoreEnd, reel);
      const dx = a.x - surfacePoint.x, dz = a.z - surfacePoint.z;
      if (dx*dx + dz*dz > .0000001) {
        const turn = Math.atan2(dx,dz) - swimYaw;
        swimYaw += Math.atan2(Math.sin(turn),Math.cos(turn)) * (1 - Math.exp(-15*dt));
      }
      surfacePoint.copy(a);
      const slapPhase = run * (9.1 + .53 * plan.species);
      const leap = Math.max(0, Math.sin(slapPhase)) * (1 - ease(age, 1.15, 1.5));
      surfacePoint.y = .03 + .29 * leap * motion;
      const swing = motion * (.17 * Math.sin(8 * age) * Math.exp(-2 * Math.max(0, age-2.4)) + .19 * flinch);
      // The spare hand takes the leader. The mouth remains on the line and the tail hangs clear of the hand.
      hookPath.set(.047 * Math.sin(showYaw - 1.4) + swing * .18, -.072, .047 * Math.cos(showYaw - 1.4))
        .add(pinch);
      float.lerpVectors(surfacePoint, hookPath, travel);
      float.y += .56 * Math.sin(Math.PI * travel);
      const swimmingYaw = swimYaw;
      const displayYaw = showYaw + 1.2;
      const yawDelta = Math.atan2(Math.sin(displayYaw - swimmingYaw), Math.cos(displayYaw - swimmingYaw));
      fish.rotation.set(
        lerp(-.28 - .47 * Math.cos(slapPhase) * motion, -Math.PI / 2 + swing, travel),
        swimmingYaw + yawDelta * travel,
        (1 - travel) * .50 * Math.sin(slapPhase) * motion + travel * flinch * .35, 'YXZ'
      );
      fish.position.copy(float).sub(b.copy(mouth).multiplyScalar(size).applyQuaternion(fish.quaternion));
      curvature = fight * 4.6 * Math.sin(16 * age) + 3.5 * flinch +
        motion * (.22 + 1.05 * (1 - travel)) * Math.sin(age * 8.5);
      swimmer.curl(curvature);
      // Follow the bent tail through the surface; emit spray on impact, at the tail.
      const spine = -.56, arc = spine * curvature;
      tailContact.set(Math.abs(curvature) > .001 ? (1 - Math.cos(arc)) / curvature : 0, -.045,
        .13 + (Math.abs(curvature) > .001 ? Math.sin(arc) / curvature : spine))
        .multiplyScalar(size).applyQuaternion(fish.quaternion).add(fish.position);
      if (age < 1.8 && lastTailHeight > .035 && tailContact.y <= .035 && spot.waterAtLocal(tailContact.x, tailContact.z)) {
        water.splash(tailContact.x, tailContact.z, time, (.56 + .17 * size) * motion);
        water.wake(tailContact.x, tailContact.z, time, .72 * motion, fish.rotation.y);
      }
      lastTailHeight = tailContact.y;
      // A wet tail throws a few drops on its first kicks, then dries while the player reads.
      if (!reduceMotion.matches && cycle < 2 && shookAt !== cycle && Math.abs(firstKick) > 0.3) {
        shookAt = cycle;
        b.set(0, 0, -0.18 * size)
          .applyQuaternion(fish.quaternion)
          .add(fish.position);
        water.sprayAt(b.x, b.y, b.z, time, 0.22);
      }
    }
    for (let i = 0; i < positions.count; i++) {
      const u = i / (positions.count - 1);
      b.copy(tip).lerp(float, u);
      if (landed && lift > 0) {
        // The bend where the fingers take the line grows continuously during the lift.
        const bend = tip.distanceTo(pinch) / Math.max(.001, tip.distanceTo(pinch) + pinch.distanceTo(float));
        if (u <= bend) a.lerpVectors(tip, pinch, u / Math.max(.001, bend));
        else a.lerpVectors(pinch, float, (u - bend) / Math.max(.001, 1 - bend));
        b.lerp(a, ease(lift, .55, 1));
      }
      if (!landed) b.y -= 0.083 * Math.sin(u * Math.PI);
      positions.setXYZ(i, b.x, b.y, b.z);
    }
    positions.needsUpdate = true;
    water.frame(time, engine.lampGlow.value);
    clearSea(dt);
    const inspect = landed && (phase === 'caught' || phaseTime > 1.65 + reelSeconds) && !reduceMotion.matches;
    if (inspect && !beforeCatch) {
      beforeCatch = engine.rig.captureView();
      frameWater(0, deck + .37, .13, 2.0, 2.12);
    } else if (!inspect && beforeCatch) {
      engine.rig.focus(beforeCatch.target, beforeCatch.zoom, .42);
      beforeCatch = null;
    }
  }
  const previous = engine.rig.captureView();
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let beforeCatch: typeof previous | null = null;
  function frameWater(x: number, y: number, z: number, width: number, height: number) {
    const { camera, controls } = engine.rig;
    const zoom = Math.min((camera.right - camera.left) / width, (camera.top - camera.bottom) / height, controls.maxZoom);
    engine.rig.focus(root.localToWorld(v(x, y, z)), zoom, reduceMotion.matches ? .01 : .52);
  }
  frameWater(0, .25, .75, 8.4, 6.8);
  // The island's sea fades into the horizon colour from 0.4 of the map size outwards. On a phone the
  // fishing view reaches far out to sea below the boat, so its lower third turned pale and the fish
  // swimming there were hard to see. While fishing on a phone (portrait, or a short landscape screen)
  // the fade starts beyond the edge of the view instead; it eases back to the island's own values on
  // a desktop-sized screen and when leaving.
  const seaFade = (() => {
    // The water's own fade distances (water.ts keeps them on the mesh for this).
    const fade = sea?.userData.fade as { near: { value: number }; far: { value: number } } | undefined;
    const near = fade?.near, far = fade?.far;
    if (!near || !far) return null;
    const offshore = Math.hypot(spot.x, spot.z);
    return { near, far, from: [near.value, far.value], to: [Math.max(near.value, offshore + 15), Math.max(far.value, offshore + 34)], k: 0 };
  })();
  function clearSea(dt: number) {
    if (!seaFade) return;
    const view = engine.renderer.domElement;
    const phone = view.clientHeight > view.clientWidth * 1.15 || view.clientHeight <= 520;
    seaFade.k = T.MathUtils.damp(seaFade.k, phone ? 1 : 0, 4, dt);
    seaFade.near.value = lerp(seaFade.from[0], seaFade.to[0], seaFade.k);
    seaFade.far.value = lerp(seaFade.from[1], seaFade.to[1], seaFade.k);
  }
  return {
    frame,
    castPoint,
    initialAim,
    pearl(unlocked: boolean) {
      collar.visible = unlocked;
      cap.material.color.set(unlocked ? '#d0f4eb' : '#ee5943');
      cap.material.metalness = unlocked ? .35 : 0;
      cap.material.roughness = unlocked ? .18 : .74;
      marker.material.color.set(unlocked ? '#f4bd57' : '#e87c4b');
    },
    landingSeconds: () => 2.38 + reelSeconds,
    placeCast,
    noticeFloat,
    dispose() {
      alive = false;
      if (seaFade) [seaFade.near.value, seaFade.far.value] = seaFade.from;
      school.dispose();
      swimmer.dispose();
      engine.rig.restoreView(previous);
      crowd.dispose();
      engine.scene.remove(root);
      const geos = new Set<T.BufferGeometry>(),
        mats = new Set<T.Material>();
      root.traverse((o) => {
        if (o instanceof T.InstancedMesh) o.dispose();
        if (o instanceof T.Mesh || o instanceof T.Line) {
          geos.add(o.geometry);
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) mats.add(m);
        }
      });
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
    },
  };
}
