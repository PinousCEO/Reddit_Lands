import * as T from 'three';
import { createRng } from '../../shared/core/rng';
import type { FishingSpot } from './fishingSpot';
import { swimmingFishKit } from './water/shoreFish';

export function fishingShoal(root: T.Group, spot: FishingSpot) {
  const group = new T.Group();
  group.name = 'angling-school';
  root.add(group);
  const kit = swimmingFishKit();
  const rng = createRng(spot.key);
  const shoal: ReturnType<typeof spawn>[] = [];

  function spawn(x: number, z: number, rx: number, rz: number) {
    const body = new T.Group();
    body.name = 'shoal-fish-' + shoal.length;
    const size = rng.range(.68, .95);
    body.scale.setScalar(size);
    group.add(body);
    const phase = { value: rng.range(0, 6.28) }, power = { value: .65 }, bend = { value: 0 };
    function flex(mat: T.MeshLambertMaterial) {
      mat.onBeforeCompile = shader => {
        Object.assign(shader.uniforms, { beat: phase, effort: power, bank: bend });
        shader.vertexShader = 'uniform float beat, effort, bank;\n' + shader.vertexShader.replace(
          '#include <begin_vertex>', `#include <begin_vertex>
          float aft = clamp((.21 - position.z) / .69, 0., 1.);
          float sweep = aft*aft*(effort*.19*sin(beat - aft*3.4) + bank*.16);
          transformed.x += sweep;
          transformed.z += aft*.29*abs(sweep);`
        );
      };
      return mat;
    }
    const skin = flex(new T.MeshLambertMaterial({ map: kit.skin, color: '#94c7c7', transparent: true, depthWrite: false }));
    const fins = flex(new T.MeshLambertMaterial({ vertexColors: true, color: '#83b4b6', side: T.DoubleSide, transparent: true, depthWrite: false }));
    const hull = new T.Mesh(kit.body, skin), rays = new T.Mesh(kit.fins, fins);
    hull.renderOrder = rays.renderOrder = 3;
    body.add(hull, rays);
    const yaw = rng.range(-Math.PI, Math.PI);
    const heading = new T.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    body.position.set(x, -.25, z);
    body.rotation.order = 'YXZ';
    body.rotation.y = yaw;
    const nose = .31 * size;
    const cruise = rng.range(.42, .77);
    const tempo = rng.range(.74, 1.15);
    const home = new T.Vector3(x, 0, z);
    const endpoint = new T.Vector3(), endHeading = new T.Vector3(), next = new T.Vector3();
    let path: T.CubicBezierCurve3 | null = null, distance = 0, length = 0;
    let speed = cruise, nextTry = 0, clock = phase.value, wakeTravel = 0;
    let onBait = false, lastYaw = yaw, surface = 0;

    function route(end: T.Vector3, tangent: T.Vector3) {
      const start = body.position.clone().setY(0);
      const span = start.distanceTo(end);
      if (span < .09) return false;
      const handle = Math.min(span * .42, .95);
      const curve = new T.CubicBezierCurve3(start, start.clone().addScaledVector(heading, handle),
        end.clone().addScaledVector(tangent, -handle), end.clone());
      curve.arcLengthDivisions = 32;
      const samples = Math.max(10, Math.ceil(span * 12));
      const previous = heading.clone();
      for (let i = 0; i <= samples; i++) {
        const u = i / samples;
        curve.getPoint(u, next);
        const dir = curve.getTangent(u);
        if (dir.dot(previous) < .88 || !spot.waterAtLocal(next.x, next.z) ||
          !spot.waterAtLocal(next.x + nose * dir.x, next.z + nose * dir.z)) return false;
        previous.copy(dir);
      }
      path = curve;
      distance = 0;
      length = curve.getLength();
      return true;
    }
    function chooseLane() {
      const homeYaw = Math.atan2(home.x - body.position.x, home.z - body.position.z);
      const away = Math.hypot(body.position.x - home.x, body.position.z - home.z) > Math.max(2.1, rx + rz + 1.2);
      for (let i = 0; i < 12; i++) {
        const angle = (away && i < 6 ? homeYaw : body.rotation.y) + rng.range(-1.35, 1.35);
        const reach = rng.range(.7, 2.6) * (i > 7 ? .5 : 1);
        endpoint.set(body.position.x + Math.sin(angle)*reach, 0, body.position.z + Math.cos(angle)*reach);
        const exit = angle + rng.range(-.65, .65);
        endHeading.set(Math.sin(exit), 0, Math.cos(exit));
        if (route(endpoint, endHeading)) return;
      }
      nextTry = clock + .34;
    }
    function approach(target: T.Vector3) {
      endHeading.copy(target).sub(body.position).setY(0).normalize();
      endpoint.copy(target).setY(0).addScaledVector(endHeading, -nose);
      if (endHeading.dot(heading) < -.2 || !route(endpoint, endHeading)) return false;
      onBait = true;
      return true;
    }
    function leave() { body.rotation.x = body.rotation.z = 0; onBait = false; path = null; nextTry = 0; }
    function rejoin(point: T.Vector3, angle: number, visibleSize: number) {
      leave();
      home.copy(point).setY(0);
      body.position.copy(point);
      body.scale.setScalar(visibleSize);
      body.rotation.set(0, angle, 0, 'YXZ');
      lastYaw = angle;
      heading.set(Math.sin(angle), 0, Math.cos(angle));
      speed = cruise;
    }
    function swim(dt: number) {
      dt = Math.min(.15, dt);
      clock += dt;
      body.scale.setScalar(T.MathUtils.damp(body.scale.x, size, 1.0, dt));
      if (!path && !onBait && clock >= nextTry) chooseLane();
      if (!path && !onBait) {
        body.rotation.y += dt * .95;
        heading.set(Math.sin(body.rotation.y), 0, Math.cos(body.rotation.y));
      }
      const remaining = path ? Math.max(0, length-distance) : 0;
      let wanted = cruise * (1 + .29*Math.sin(clock * tempo));
      if (onBait) wanted = Math.min(1.05, Math.sqrt(2.3 * remaining));
      if (!path) wanted = 0;
      speed = T.MathUtils.damp(speed, wanted, 4, dt);
      if (path) {
        const step = Math.min(remaining, dt * speed);
        distance += step;
        wakeTravel += step;
        const u = Math.min(1, distance / length);
        path.getPointAt(u, body.position);
        path.getTangentAt(u, heading);
        body.rotation.y = Math.atan2(heading.x, heading.z);
        if (remaining - step < .002) path = null;
      }
      const turn = Math.atan2(Math.sin(body.rotation.y-lastYaw), Math.cos(body.rotation.y-lastYaw));
      lastYaw = body.rotation.y;
      bend.value = T.MathUtils.damp(bend.value, T.MathUtils.clamp(-turn / Math.max(.01,dt) * .42,-1,1), 5, dt);
      power.value = .15 + .81*speed;
      phase.value += (2.8 + 7.5*speed) * dt;
      surface = onBait ? .92 : T.MathUtils.smoothstep(Math.sin(clock*.83), .12, .97);
      // Keep the back and the tall dorsal under the surface, including at the top of a tail beat.
      // At the bait the mouth rises towards the submerged hook.
      const depth = body.scale.x * (.205 + .15 * (1 - surface));
      body.position.y = -depth + .008*Math.sin(clock*2.1);
      if (onBait && !path) body.rotation.z = .045*Math.sin(clock*2.65);
      hull.rotation.z = rays.rotation.z = bend.value * .19;
    }
    function opacity(fade = 1) {
      skin.opacity = (.30 + .32 * surface) * fade;
      fins.opacity = skin.opacity * .82;
    }
    return { body, heading, x, z, nose, swim, approach, leave, rejoin, opacity,
      arrived: () => onBait && length - distance < .045,
      leavesWake() {
        if (wakeTravel < .39 || surface < .82 || speed < .28) return false;
        wakeTravel = 0;
        return true;
      },
    };
  }
  function tryPool(x: number, z: number, rx: number, rz: number) {
    if (shoal.some(f => Math.hypot(x - f.x, z - f.z) < 1.08)) return;
    for (let i = 0; i < 32; i++) {
      const angle = 2 * Math.PI * i / 32;
      if (!spot.waterAtLocal(x + rx * Math.cos(angle), z + rz * Math.sin(angle))) return;
    }
    shoal.push(spawn(x, z, rx, rz));
  }
  tryPool(0, spot.distance, .55, .34);
  if (!shoal.length) tryPool(0, spot.distance, .17, .17);
  for (let i = 0; i < 250 && shoal.length < 7; i++)
    tryPool(rng.range(-3.3, 3.3), rng.range(1.1, 5.1), rng.range(.37, .76), rng.range(.23, .54));
  for (let i = 0; i < 240 && shoal.length < 23; i++)
    tryPool(rng.range(-17, 17), rng.range(-12, 17), rng.range(.65, 1.45), rng.range(.38, .83));
  // The spot finder always verifies open water straight out from the angler.
  if (!shoal.length) shoal.push(spawn(0, spot.distance, 0, .12));
  // One fish from deeper water can rise into an otherwise empty fishing spot.
  const deep = spawn(0, spot.distance, 0, 0);
  deep.body.name = 'deepwater-fish';
  deep.body.visible = false;
  return { shoal, deep, dispose: () => kit.skin.dispose() };
}
