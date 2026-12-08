import * as T from 'three';
import type { Engine } from './Engine';
import type { FishingSpot } from './fishingSpot';
import { anglingWater } from './water/anglingWater';
import { chibiCrowd } from './residents/chibiCrowd';
import { chibiLook } from './kit/chibiKit';
import { hashString, createRng } from '../../shared/core/rng';

export function stoneSkipping(
  engine: Engine,
  spot: FishingSpot,
  seed: string,
  player: string,
  splash: (n: number) => void,
  finish: (n: number, skips: number, gap: number) => void
) {
  const root = new T.Group();
  root.name = 'stone-skipping';
  root.position.set(spot.x, 0, spot.z);
  root.rotation.y = spot.yaw;
  engine.scene.add(root);
  const water = anglingWater(root, splash);
  const deck = spot.deck ?? engine.groundHeight(spot.x, spot.z);
  const thrower = new T.Group();
  thrower.position.set(-0.14, deck, -0.16);
  root.add(thrower);
  const look = { ...chibiLook(hashString(player), 3), scale: 0.74 };
  const crowd = chibiCrowd(thrower, 1, 0);
  let live = true;
  void crowd.ready.then(() => {
    if (live) {
      crowd.draw(look, 0, 0, 0, 0, null);
      crowd.upload();
    }
  });
  const sleeve = new T.Group();
  sleeve.position.set(0.105, 0.345, 0.026);
  thrower.add(sleeve);
  const arm = new T.Mesh(
    new T.CapsuleGeometry(0.036, 0.111, 6, 12),
    new T.MeshStandardMaterial({ color: look.colors[0] })
  );
  arm.position.set(0.05, -0.04, 0.042);
  arm.rotation.z = 0.62;
  arm.rotation.x = -0.56;
  sleeve.add(arm);
  const hand = new T.Mesh(new T.SphereGeometry(0.035, 16, 12), new T.MeshStandardMaterial({ color: look.colors[3] }));
  hand.position.set(0.09, -0.087, 0.085);
  sleeve.add(hand);
  const ring = new T.Mesh(new T.TorusGeometry(0.39, 0.026, 8, 64), new T.MeshStandardMaterial({ color: '#ffe6a8' }));
  ring.name = 'skip-target';
  for (let i = 0; i < 4; i++) {
    const a = (Math.PI * i) / 2;
    const wrap = new T.Mesh(
      new T.TorusGeometry(0.39, 0.033, 8, 10, 0.28),
      new T.MeshStandardMaterial({ color: '#d47e52' })
    );
    wrap.rotation.z = a;
    ring.add(wrap);
  }
  ring.rotation.x = Math.PI / 2;
  root.add(ring);
  const pebble = new T.Mesh(
    new T.IcosahedronGeometry(0.105, 2),
    new T.MeshStandardMaterial({ color: '#606b72', roughness: 0.6 })
  );
  pebble.scale.set(0.83, 0.34, 0.7);
  root.add(pebble);
  const start = new T.Vector3(0, deck + 0.28, 0);
  const guide = new T.Line(
    new T.BufferGeometry().setFromPoints([start, new T.Vector3(0, 0, 3)]),
    new T.LineDashedMaterial({ color: '#fff2ce', dashSize: 0.09, gapSize: 0.095, transparent: true, opacity: 0.8 })
  );
  root.add(guide);
  const dot = new T.Mesh(
    new T.RingGeometry(0.06, 0.09, 24),
    new T.MeshBasicMaterial({ color: '#fff8d4', side: T.DoubleSide })
  );
  dot.rotation.x = -Math.PI / 2;
  root.add(dot);
  const from = new T.Vector3(),
    to = new T.Vector3();
  const cameraBefore = engine.rig.captureView(),
    camera = engine.rig.camera;
  frameThrow();
  /**
   * Frame the thrower and all three rings. The island's fishing record stands beside some beaches
   * and, seen from the island camera's side, can fill a third of the screen: then the camera turns
   * (the smallest turn that works) and slides sideways until the monument is out of the shot,
   * keeping the thrower and the rings clear of the top bar and the bottom card.
   */
  function frameThrow() {
    const aimPoint = root.localToWorld(new T.Vector3(0, 0.1, 2.2));
    const zoom = Math.min((camera.right - camera.left) / 8, (camera.top - camera.bottom) / 6);
    const monument = engine.scene.getObjectByName('island-fishing-record');
    if (!monument) {
      engine.rig.focus(aimPoint, zoom, 0.45);
      return;
    }
    const box = new T.Box3().setFromObject(monument);
    box.min.y = Math.max(box.min.y, 0);
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(
      (i) => new T.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z)
    );
    const keep = [new T.Vector3(0, deck + 0.4, 0), ...[0, 1, 2].map(ringSpot)].map((v) => root.localToWorld(v));
    const probe = camera.clone();
    probe.zoom = zoom;
    probe.updateProjectionMatrix();
    const p = new T.Vector3(),
      up = new T.Vector3(0, 1, 0),
      side = new T.Vector3();
    let best = { cost: Infinity, target: aimPoint, offset: cameraBefore.offset };
    for (const [turnIndex, turn] of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6].entries()) {
      const offset = cameraBefore.offset.clone().applyAxisAngle(up, (turn * Math.PI) / 6);
      side.crossVectors(offset, up).setY(0).normalize();
      for (const [slideIndex, slide] of [0, 0.8, -0.8, 1.6, -1.6, 2.4, -2.4].entries()) {
        const target = aimPoint.clone().addScaledVector(side, slide);
        probe.position.copy(target).add(offset);
        probe.lookAt(target);
        probe.updateMatrixWorld();
        const outside = keep.some((k) => {
          p.copy(k).project(probe);
          return Math.abs(p.x) > 0.84 || p.y > 0.7 || p.y < -0.55;
        });
        if (outside) continue;
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const c of corners) {
          p.copy(c).project(probe);
          x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
          y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
        }
        // Share of the screen the monument's bounding box covers; small turns and slides win ties.
        const share = (Math.max(0, Math.min(1, x1) - Math.max(-1, x0)) * Math.max(0, Math.min(1, y1) - Math.max(-1, y0))) / 4;
        const cost = Math.max(share, 0.01) + turnIndex * 0.001 + slideIndex * 0.0005;
        if (cost < best.cost) best = { cost, target, offset };
      }
      if (best.cost < 0.012) break;
    }
    engine.rig.restoreView({ target: best.target, offset: best.offset, zoom });
  }
  let yaw = 0,
    energy = 0,
    flying = false,
    skips = 0,
    gap = 0,
    lastPower = 0.5;
  let span = 0,
    duration = 0,
    elapsed = 0,
    time = 0,
    obstacle = false;
  function aim(next: number, power = lastPower) {
    yaw = T.MathUtils.clamp(next, -Math.PI * 0.69, Math.PI * 0.69);
    lastPower = power;
    thrower.rotation.y = yaw;
    thrower.rotation.z = power * 0.08;
    sleeve.rotation.y = -power * 1.2;
    hand.getWorldPosition(pebble.position);
    root.worldToLocal(pebble.position);
    const length = 1 + power * 3.1;
    const points = guide.geometry.getAttribute('position') as T.BufferAttribute;
    dot.position.set(Math.sin(yaw) * length, 0.052, Math.cos(yaw) * length);
    points.setXYZ(0, pebble.position.x, pebble.position.y, pebble.position.z);
    points.setXYZ(1, dot.position.x, dot.position.y, dot.position.z);
    points.needsUpdate = true;
    guide.geometry.computeBoundingSphere();
    guide.computeLineDistances();
  }
  /** Where today's ring floats for stone `n`, on open water. */
  function ringSpot(n: number) {
    const distance = [1.75, 2.55, 3.25][n];
    let a = (n % 2 ? -1 : 1) * createRng(seed + '-' + n).range(0.19, 0.55);
    for (let i = 0; i < 6 && !spot.waterAtLocal(Math.sin(a) * distance, Math.cos(a) * distance); i++) a *= 0.5;
    if (!spot.waterAtLocal(Math.sin(a) * distance, Math.cos(a) * distance)) a = 0;
    return new T.Vector3(Math.sin(a) * distance, 0.042, Math.cos(a) * distance);
  }
  function round(n: number) {
    ring.position.copy(ringSpot(n));
    pebble.position.copy(start);
    pebble.visible = guide.visible = dot.visible = true;
    aim(0, 0.5);
  }
  const ray = new T.Raycaster();
  const sea = engine.scene.getObjectByName('water');
  function point(x: number, y: number) {
    const rect = engine.renderer.domElement.getBoundingClientRect();
    if (!sea || engine.pickAt(x, y)) return;
    ray.setFromCamera(
      new T.Vector2(((x - rect.left) * 2) / rect.width - 1, 1 - ((y - rect.top) * 2) / rect.height),
      camera
    );
    const p = ray.intersectObject(sea, false)[0]?.point;
    if (!p) return;
    root.worldToLocal(p);
    if (spot.waterAtLocal(p.x, p.z)) aim(Math.atan2(p.x, p.z));
  }
  function arc() {
    from.copy(pebble.position);
    duration = skips ? 0.22 + 0.22 * energy : 0.48 + span * 0.07;
    elapsed = 0;
    to.copy(from).setY(0.02);
    obstacle = false;
    const pieces = Math.ceil(span / 0.1);
    for (let i = 1; i <= pieces; i++) {
      const x = from.x + (Math.sin(yaw) * span * i) / pieces,
        z = from.z + (Math.cos(yaw) * span * i) / pieces;
      if ((skips || i / pieces > 0.8) && !spot.waterAtLocal(x, z)) {
        obstacle = true;
        break;
      }
      to.set(x, 0.02, z);
    }
  }
  function launch(power: number) {
    guide.visible = dot.visible = false;
    thrower.rotation.z = -0.12;
    sleeve.rotation.y = 0.85;
    // Start the first bounce along the guide the player released.
    pebble.position.set(0, start.y, 0);
    flying = true;
    skips = 0;
    gap = Infinity;
    energy = power;
    span = 1 + 3.1 * power;
    arc();
  }
  const unframe = engine.addFrameListener(() => {
    // The renderer's listener has no clock argument. Use its visible frames.
    const now = performance.now() / 1000;
    const step = time ? Math.min(0.1, Math.max(0, now - time)) : 0;
    time = now;
    ring.position.y = 0.04 + 0.013 * Math.sin(time * 2.2);
    if (flying) {
      thrower.rotation.z *= Math.exp(-step * 4);
      sleeve.rotation.y *= Math.exp(-step * 4);
      elapsed += step;
      const u = Math.min(1, elapsed / duration);
      pebble.position.lerpVectors(from, to, u);
      pebble.position.y += 4 * u * (1 - u) * (skips ? 0.22 * energy : 0.3 + energy * 0.32);
      pebble.rotation.y += step * (9 + 16 * energy);
      if (u === 1) {
        if (!obstacle) {
          skips++;
          if (skips === 1) gap = Math.hypot(pebble.position.x - ring.position.x, pebble.position.z - ring.position.z);
          water.splash(to.x, to.z, time, 0.26 + 0.29 * energy);
        }
        energy *= 0.65;
        if (obstacle || energy < 0.13) {
          flying = false;
          pebble.visible = false;
          const accuracy = gap <= 0.39 ? 12 : gap <= 0.85 ? 6 : 0;
          finish(accuracy + skips, skips, gap);
        } else {
          span = 0.3 + energy * 1.35;
          arc();
        }
      }
    }
    water.frame(now, engine.lampGlow.value);
  });
  round(0);
  return {
    round,
    launch,
    point,
    turn: (angle: number) => aim(yaw + angle),
    power: (p: number) => aim(yaw, p),
    dispose() {
      live = false;
      crowd.dispose();
      unframe();
      engine.rig.restoreView(cameraBefore);
      engine.scene.remove(root);
      root.traverse((o) => {
        if (o instanceof T.InstancedMesh) o.dispose();
        if (o instanceof T.Mesh || o instanceof T.Line) {
          o.geometry.dispose();
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose();
        }
      });
    },
  };
}
