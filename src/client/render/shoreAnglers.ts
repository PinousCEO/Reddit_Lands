import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Engine } from './Engine';
import { STERN_STATION, type FishingSpot } from './fishingSpot';
import { buildAnglingLaunch } from './kit/marineKit';
import { createGlowMaterial } from './objects/objectRenderer';
import { chibiCrowd } from './residents/chibiCrowd';
import { SEAT } from './residents/seatedPose';
import { anglerLook } from './kit/chibiKit';
import { GeoBuilder, rbox, xf } from './kit/builder';
import { fishingSleeve, spinningReel } from './kit/anglingKit';
import { hashString } from '../../shared/core/rng';

export type FishingSeat = { name: string; resident: boolean; spot: FishingSpot; berth: number };
export function fishingFleet(engine: Engine, moorings: {x:number; z:number; yaw:number}[]) {
  const fleet = new T.Group();
  fleet.name = 'angling-fleet';
  const model = buildAnglingLaunch();
  model.body.translate(0, 0, STERN_STATION);
  model.glow.translate(0, 0, STERN_STATION);
  const paint = new T.MeshStandardMaterial({vertexColors:true, roughness:.69, metalness:.06});
  const glass = createGlowMaterial(engine.lampGlow);
  for (const site of moorings) {
    const hull = new T.Mesh(model.body, paint);
    hull.name = 'fishing-launch';
    hull.castShadow = hull.receiveShadow = true;
    hull.position.set(site.x, 0, site.z);
    hull.rotation.y = site.yaw;
    hull.add(new T.Mesh(model.glow, glass));
    fleet.add(hull);
  }
  engine.scene.add(fleet);
  return () => {
    fleet.removeFromParent();
    model.body.dispose();
    model.glow.dispose();
    paint.dispose();
    glass.dispose();
  };
}

/** The cooler lid the angler sits on, above the deck. */
const LID = 0.07;
/** A gentle forward lean towards the rod. */
const LEAN = 0.07;
/** Upper arm and forearm. */
const ARM = [0.13, 0.16] as const;
/** The rod rests along the left thigh and points out over the stern. */
const GRIP = new T.Vector3(0.075, 0.195, 0.165);
const ROD = new T.Vector3(0.1, 0.52, 1).normalize();
const ROD_LENGTH = 1.05, ROD_BUTT = 0.13, ROD_DROOP = 0.05;
const FLOAT = new T.Vector3(0.09, 0, 1.53);

const smooth = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};
/** Where an elbow goes when the shoulder reaches the hand: two bones bent towards the pole. */
function elbowFor(shoulder: T.Vector3, hand: T.Vector3, pole: T.Vector3) {
  const [a, b] = ARM;
  const reach = hand.clone().sub(shoulder);
  const d = Math.min(reach.length(), a + b - 1e-4);
  const dir = reach.normalize();
  const along = (a * a - b * b + d * d) / (2 * d);
  const lift = Math.sqrt(Math.max(0, a * a - along * along));
  const side = pole.clone().addScaledVector(dir, -pole.dot(dir)).normalize();
  return shoulder.clone().addScaledVector(dir, along).addScaledVector(side, lift);
}
/** A banded sleeve from the shoulder to the wrist, closed by the hand. */
function armGeometry(shoulder: T.Vector3, hand: T.Vector3, pole: T.Vector3, shirt: string, skin: string) {
  const elbow = elbowFor(shoulder, hand, pole);
  const wrist = hand.clone().addScaledVector(hand.clone().sub(elbow).normalize(), -0.026);
  const tube = fishingSleeve(new T.CatmullRomCurve3([shoulder, elbow, wrist]), shirt);
  const sleeve = tube.toNonIndexed();
  tube.dispose();
  const ball = new T.SphereGeometry(0.032, 12, 10).toNonIndexed();
  ball.translate(hand.x, hand.y, hand.z);
  const tint = new T.Color(skin), colors = new Float32Array(ball.getAttribute('position').count * 3);
  for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i);
  ball.setAttribute('color', new T.BufferAttribute(colors, 3));
  const merged = mergeGeometries([sleeve, ball])!;
  sleeve.dispose();
  ball.dispose();
  return merged;
}

export function shoreAnglers(engine: Engine, seats: FishingSeat[]) {
  const root = new T.Group();
  root.name = 'shore-anglers';
  engine.scene.add(root);
  const crowd = chibiCrowd(root, seats.length, 0, ['angler']);
  const fittings = new T.MeshStandardMaterial({ vertexColors: true, roughness: .56, metalness: .12 });
  const wood = '#98704d', brass = '#d2a760';
  const nylon = new T.LineBasicMaterial({ color: '#e9e6cb', transparent: true, opacity: 0.76 });
  const up = new T.Vector3(0, 1, 0);
  const rods = seats.map(({ name, resident, spot, berth }) => {
    const seat = new T.Group();
    seat.name = resident ? 'village-angler' : 'visiting-angler';
    seat.userData = { name, seat: spot.key, berth, resident };
    root.add(seat);
    seat.position.set(spot.x, spot.deck ?? 0, spot.z);
    seat.rotation.y = spot.yaw;
    const mesh = (parent: T.Object3D, geo: T.BufferGeometry, mat: T.Material, shadow = true) => {
      const o = new T.Mesh(geo, mat);
      o.castShadow = shadow;
      parent.add(o);
      return o;
    };
    const look = anglerLook(name);
    const scale = look.scale;
    // The figure's soles hang free; its shorts rest on the cooler lid.
    const base = LID - SEAT.butt * scale;
    const body = (x: number, y: number, z: number) =>
      new T.Vector3(x * scale, y * scale, z * scale).applyAxisAngle(new T.Vector3(1, 0, 0), LEAN).add(new T.Vector3(0, base, 0));
    const leftShoulder = body(0.148, 0.462, 0.01), rightShoulder = body(-0.148, 0.462, 0.01);

    // A tackle cooler for a seat, tucked under the shorts so the shins hang clear of its front.
    const still = new GeoBuilder();
    still.add(rbox(0.25, 0.056, 0.145, 0.014, 2), '#3d8b88', xf(0, 0.028, -0.058), { shade: [0.8, 1.04] });
    still.add(rbox(0.262, 0.016, 0.155, 0.007, 2), '#f2e6c8', xf(0, 0.062, -0.058));
    for (const side of [-1, 1]) {
      still.add(rbox(0.012, 0.022, 0.07, 0.004, 1), '#e6dcc3', xf(side * 0.131, 0.044, -0.058));
      still.add(rbox(0.034, 0.018, 0.008, 0.003, 1), '#d9cdb0', xf(side * 0.06, 0.05, 0.016));
    }
    const leftArm = armGeometry(leftShoulder, GRIP.clone().add(new T.Vector3(0, -0.012, 0)), new T.Vector3(1, -0.7, -0.3), look.colors[0], look.colors[3]);
    mesh(seat, mergeGeometries([still.build(), leftArm])!, fittings);
    leftArm.dispose();

    // The rod pivots in the holding hand. Its butt lies along the left thigh, the tip bows a little.
    const rod = new T.Group();
    rod.position.copy(GRIP);
    seat.add(rod);
    const along = (s: number) => ROD.clone().multiplyScalar(s).add(new T.Vector3(0, -ROD_DROOP * Math.max(0, s / ROD_LENGTH) ** 2, 0));
    const shaft = new T.CatmullRomCurve3([-ROD_BUTT, 0, 0.35, 0.7, ROD_LENGTH].map(along));
    const rodParts = new GeoBuilder();
    rodParts.add(new T.TubeGeometry(shaft, 36, 0.008, 8, false), '#395365');
    const toward = (s: number) => {
      const position = along(s);
      const rotation = new T.Quaternion().setFromUnitVectors(up, ROD);
      return new T.Matrix4().makeRotationFromQuaternion(rotation).setPosition(position);
    };
    rodParts.add(new T.CylinderGeometry(0.014, 0.018, 0.17, 14), '#b9855a', toward(-0.045));
    rodParts.add(new T.CylinderGeometry(0.02, 0.02, 0.012, 14), wood, toward(-ROD_BUTT));
    for (const s of [0.3, 0.6, 0.86]) rodParts.add(new T.CylinderGeometry(0.0105, 0.0105, 0.022, 10), brass, toward(s));
    const tipAt = shaft.getPointAt(1);
    // The reel hangs under the holding hand. It is baked into the rod; only the crank turns.
    const reel = spinningReel();
    const cross = new T.Vector3().crossVectors(up, ROD).normalize();
    const radial = new T.Vector3().crossVectors(ROD, cross);
    const reelMatrix = new T.Matrix4().makeBasis(cross, radial, ROD).setPosition(along(0.012));
    const reelBody = reel.root.geometry.clone().applyMatrix4(reelMatrix);
    mesh(rod, mergeGeometries([rodParts.build(), reelBody])!, fittings);
    reelBody.dispose();
    const reelFrame = new T.Group();
    reelFrame.matrixAutoUpdate = false;
    reelFrame.matrix.copy(reelMatrix);
    rod.add(reelFrame);
    reelFrame.add(reel.crank);
    reel.crank.castShadow = false;

    // The cranking hand follows the knob; its arm is rebuilt only while the hand moves.
    const knob = new T.Vector3(-0.056, 0.014, -0.039);
    const rightArm = mesh(seat, armGeometry(rightShoulder, GRIP.clone(), new T.Vector3(-1, -0.6, -0.2), look.colors[0], look.colors[3]), fittings, false);
    const line = new T.Line(new T.BufferGeometry().setFromPoints(Array.from({ length: 16 }, () => new T.Vector3())), nylon);
    line.frustumCulled = false;
    seat.add(line);
    const float = new GeoBuilder();
    float.add(new T.SphereGeometry(.046, 12, 8), '#ed7854');
    float.add(new T.CylinderGeometry(.018, .021, .075, 8), '#fff0cd', xf(0, .047, 0));
    const bob = mesh(seat, float.build(), fittings, false);
    return {
      seat, rod, line, bob, look, reel, rightArm, rightShoulder, knob, tipAt, base,
      hand: new T.Vector3(Infinity, 0, 0),
      phase: (hashString(name) % 70) / 10,
    };
  });
  const tip = new T.Vector3(), hand = new T.Vector3(), point = new T.Vector3();
  let last = performance.now() / 1000;
  const stop = engine.addFrameListener(() => {
    const t = performance.now() / 1000;
    const dt = Math.min(0.1, t - last);
    last = t;
    crowd.reset();
    for (const a of rods) {
      const { seat, rod, line, bob, phase, look } = a;
      // Every few seconds a short lift of the rod tip, then a couple of turns of the reel while the float drifts back.
      const period = 7.5 + (phase % 3);
      const beat = (t + phase * 3.1) % period;
      const lift = beat < 0.14 ? smooth(beat / 0.14) : beat < 1 ? 1 - smooth((beat - 0.14) / 0.86) : 0;
      const cranking = beat > 1.05 && beat < 2.6;
      const drawn = cranking ? smooth((beat - 1.05) / 1.55) : beat >= 2.6 ? 1 - (beat - 2.6) / (period - 2.6) : 0;
      if (cranking) a.reel.crank.rotation.x -= dt * 8.5;
      rod.rotation.set(-0.13 * lift + 0.018 * Math.sin(t * 0.9 + phase), 0.02 * Math.sin(t * 0.37 + phase), 0);
      // Now and then a look over the shoulder at the island, then back to the float.
      const span = 12 + (phase % 4);
      const glance = (t + phase * 5.3) % span;
      const glancing = glance < 0.7 ? smooth(glance / 0.7) : glance < 2.4 ? 1 : glance < 3.2 ? 1 - smooth((glance - 2.4) / 0.8) : 0;
      const breath = 0.012 * Math.sin(t * 1.5 + phase) - 0.03 * lift;
      const swing = (0.45 + 0.3 * Math.sin(t * 0.21 + phase)) * Math.sin(t * 2.1 + phase);
      crowd.draw(look, seat.position.x, seat.position.y + a.base, seat.position.z,
        seat.rotation.y + 0.2 * glancing * (phase % 2 < 1 ? 1 : -1), null, true, 1, LEAN + breath, swing);

      // The right hand keeps hold of the crank knob. Sub-2 mm drift from the rod's sway is ignored.
      a.reel.crank.updateWorldMatrix(true, false);
      seat.worldToLocal(a.reel.crank.localToWorld(hand.copy(a.knob)));
      if (hand.distanceToSquared(a.hand) > 4e-6) {
        a.hand.copy(hand);
        const next = armGeometry(a.rightShoulder, hand, new T.Vector3(-1, -0.6, -0.2), look.colors[0], look.colors[3]);
        const geometry = a.rightArm.geometry;
        (geometry.getAttribute('position').array as Float32Array).set(next.getAttribute('position').array as Float32Array);
        (geometry.getAttribute('normal').array as Float32Array).set(next.getAttribute('normal').array as Float32Array);
        geometry.getAttribute('position').needsUpdate = true;
        geometry.getAttribute('normal').needsUpdate = true;
        geometry.computeBoundingSphere();
        next.dispose();
      }

      // The float rides the swell, hops when the rod lifts and comes in a little with each wind of the reel.
      bob.position.set(FLOAT.x, -seat.position.y + 0.006 + 0.01 * Math.sin(t * 2.3 + phase) + 0.025 * lift, FLOAT.z - 0.07 * drawn - 0.03 * lift);
      rod.updateMatrix();
      tip.copy(a.tipAt).applyMatrix4(rod.matrix);
      // A slack line sags towards the water and straightens as the rod lifts.
      const sag = 0.1 * (1 - 0.75 * lift);
      const p = line.geometry.getAttribute('position') as T.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        const u = i / (p.count - 1);
        point.lerpVectors(tip, bob.position, u);
        point.y -= sag * Math.sin(Math.PI * u) * (1 - u * 0.4);
        p.setXYZ(i, point.x, point.y + (i === p.count - 1 ? 0.08 : 0), point.z);
      }
      p.needsUpdate = true;
    }
    crowd.upload();
  });
  return () => {
    stop();
    crowd.dispose();
    root.removeFromParent();
    root.traverse((o) => {
      if (o instanceof T.Mesh || o instanceof T.Line) o.geometry.dispose();
    });
    for (const { reel } of rods) {
      reel.root.geometry.dispose();
      reel.root.material.dispose();
    }
    nylon.dispose();
    fittings.dispose();
  };
}
