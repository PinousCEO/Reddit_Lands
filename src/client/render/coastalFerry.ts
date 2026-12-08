import * as THREE from 'three';
import type { CoastView } from '../../shared/economy/coast';
import type { EncodedGrid } from '../../shared/world/terrain';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { rectOf } from '../../shared/world/editor';
import type { Engine } from './Engine';
import { seatFerryPassengers } from './residents/chibiCrowd';
import { penTrout } from './kit/penTrout';
import { buildPassengerFerry, buildFishCarrier } from './kit/marineKit';
import { createGlowMaterial } from './objects/objectRenderer';

/** Round off grid corners inside the navigable cells. The path is stored farm first, pier last. */
function shippingLane(cells: readonly number[], grid: EncodedGrid) {
  const points = cells.map(cell => new THREE.Vector2(
    cell % grid.w + .5 - grid.w / 2, Math.floor(cell / grid.w) + .5 - grid.h / 2,
  ));
  const curve = new THREE.CurvePath<THREE.Vector2>();
  let start = points[0];
  for (let i = 1; i < points.length - 1; i++) {
    const previous = points[i - 1], corner = points[i], next = points[i + 1];
    if (previous.x === next.x || previous.y === next.y) continue;
    const entry = corner.clone().lerp(previous, .35);
    const exit = corner.clone().lerp(next, .35);
    curve.add(new THREE.LineCurve(start, entry));
    curve.add(new THREE.QuadraticBezierCurve(entry, corner, exit));
    start = exit;
  }
  if (points.length > 1) curve.add(new THREE.LineCurve(start, points[points.length - 1]));
  return { curve, length: curve.curves.length ? curve.getLength() : 0, berth: points[points.length - 1] };
}

const smooth = (t: number) => THREE.MathUtils.smoothstep(t, 0, 1);

function sternWash() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { clock: { value: 0 } },
    vertexShader: `varying vec2 st;
      void main() { st = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec2 st; uniform float clock;
      void main() {
        float trail = st.y;
        float x = abs(2.0 * st.x - 1.0);
        float ripple = sin(22.0 * trail - clock) * .022;
        float rim = abs(x - (.34 + .62 * trail + ripple));
        float crest = (1.0 - smoothstep(.02, .13, rim)) * (1.0 - trail);
        float churn = (1.0 - smoothstep(.03, .34, x)) * (1.0 - smoothstep(.05, .68, trail));
        float fade = smoothstep(0.0, .12, trail) * (1.0 - smoothstep(.60, 1.0, trail));
        gl_FragColor = vec4(.76, .95, .90, fade * (.56 * crest + .30 * churn));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

type Carrier = {
  group: THREE.Group;
  body: THREE.Mesh;
  wake: THREE.Mesh;
  path: readonly number[];
  lane: ReturnType<typeof shippingLane>;
};

/** A fishery operates a loaded workboat for the whole sailing, including the turn at the pen. */
export function coastalFerries(engine: Pick<Engine, 'scene' | 'addFrameListener' | 'lampGlow'>, grid: EncodedGrid, objects: readonly PlacedObject[], read: () => { view: CoastView; received: number } | null, passengerPath?: number[]) {
  const root = new THREE.Group();
  root.name = 'coastal-ferries';
  const boats = new Map<string, Carrier>();
  const carrierModel = buildFishCarrier();
  const paint = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .73, metalness: .06 });
  const glass = createGlowMaterial(engine.lampGlow);
  function vessel(model: typeof carrierModel) {
    const body = new THREE.Mesh(model.body, paint);
    const lamps = new THREE.Mesh(model.glow, glass);
    lamps.name = 'vessel-lights';
    body.add(lamps);
    return body;
  }
  const passengerLane = passengerPath && shippingLane(passengerPath, grid);
  const ferryModel = passengerLane && buildPassengerFerry();
  const ferry = ferryModel && vessel(ferryModel);
  const removePassengers = ferry && seatFerryPassengers(ferry);
  if (ferry) { ferry.name = 'passenger-ferry'; root.add(ferry); }
  const wash = sternWash();
  const ribbon = new THREE.PlaneGeometry(1.65, 1.65).rotateX(-Math.PI / 2).translate(0, 0, -1.63);
  const position = new THREE.Vector2(), ahead = new THREE.Vector2(), behind = new THREE.Vector2();
  const pens = objects.flatMap(o => {
    const asset = getBuiltinAsset(o.assetId);
    return asset?.coastalUse === 'fishery' ? [{id:o.id,rect:rectOf(o,asset)}] : [];
  });
  const fishBody = penTrout();
  // Deep water is opaque in the island shader. Composite the shallow school in water
  // colors after the surface, while still depth-testing against the pen and boats.
  const scales = new THREE.MeshStandardMaterial({
    vertexColors:true, roughness:.48, metalness:.10, side:THREE.DoubleSide,
    transparent:true, opacity:.87, depthWrite:true,
  });
  scales.forceSinglePass = true;
  const finBeat = { value:0 };
  scales.onBeforeCompile = shader => {
    shader.uniforms.finBeat = finBeat;
    shader.fragmentShader = shader.fragmentShader.replace('#include <tonemapping_fragment>', `
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(.065, .43, .49), .24);
      #include <tonemapping_fragment>
    `);
    shader.vertexShader = 'uniform float finBeat;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      float bend = smoothstep(.10, .43, -position.z);
      transformed.x += .073 * bend * sin(finBeat + float(gl_InstanceID)*1.43 + position.z*7.);
    `);
  };
  const maxSchool = 7;
  const school = new THREE.InstancedMesh(fishBody,scales,Math.max(1,pens.length*maxSchool));
  school.name = 'fish-in-pens';
  school.count = 0;
  school.frustumCulled = false;
  school.renderOrder = 3;
  school.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  root.add(school);
  const fingerling = new THREE.Object3D();
  engine.scene.add(root);
  const stop = engine.addFrameListener(() => {
    const live = read();
    if(!live) return;
    const at = live.view.at + performance.now() - live.received;
    if (ferry && passengerLane?.length) {
      const legMs = Math.max(7500, passengerLane.length * 1250);
      const stopMs = 3200;
      const leg = legMs + stopMs;
      const phase = at % (2 * leg);
      const returning = phase >= leg;
      const elapsed = phase % leg;
      const fraction = smooth(Math.min(elapsed / legMs, 1));
      const t = .04 + .92 * (returning ? 1 - fraction : fraction);
      passengerLane.curve.getPoint(t, position);
      passengerLane.curve.getPoint(t + .001, ahead);
      passengerLane.curve.getPoint(t - .001, behind);
      ferry.position.set(position.x, .04 + .014 * Math.sin(at / 850), position.y);
      ferry.rotation.y = Math.atan2(behind.y - ahead.y, ahead.x - behind.x) + (returning ? Math.PI : 0);
    }
    let count = 0;
    finBeat.value = (performance.now()*.009) % (2*Math.PI);
    for (const {id,rect} of pens) {
      const farm = live.view.farms.find(f=>f.id===id);
      if (!farm) continue;
      // Stock counts harvestable fish. Fingerlings stay in the pen between harvests.
      const population = Math.min(maxSchool,3+Math.ceil(farm.stock/5));
      const lotScale = Math.min(1,rect.w/2,rect.d/1.7);
      const cx=rect.x0+rect.w/2, cz=rect.y0+rect.d/2;
      const seconds=at/1000;
      for(let i=0;i<population;i++) {
        const age = i<3 ? .60+i*.055 : .80+(i%3)*.085;
        const rx=(.23+.041*(i%3))*rect.w, rz=(.145+.041*((i+1)%3))*rect.d;
        const phase=seconds*.43+i*2.399+cx*.4+cz*.8+.15*Math.sin(seconds*.29+i);
        const turn=phase+.17*Math.sin(phase*2+i);
        const x=rx*Math.cos(turn), z=rz*Math.sin(turn);
        fingerling.position.set(cx+x-grid.w/2, -.078-.025*(i%3)+.014*Math.sin(phase+i), cz+z-grid.h/2);
        fingerling.rotation.set(.058*Math.sin(phase*2),Math.atan2(-rx*Math.sin(turn),rz*Math.cos(turn)),.09*Math.sin(phase+i),'YXZ');
        fingerling.scale.setScalar(lotScale*age);
        fingerling.updateMatrix();
        school.setMatrixAt(count++,fingerling.matrix);
      }
    }
    school.count=count;
    school.instanceMatrix.needsUpdate=true;
    wash.uniforms.clock.value = (at % 60_000) / 250;
    for (const [id, carrier] of boats) {
      if (live.view.farms.some(farm => farm.id === id && (farm.trip || farm.next))) continue;
      root.remove(carrier.group);
      boats.delete(id);
    }
    for (const farm of live.view.farms) {
      const trip = farm.trip;
      const path = (trip ?? farm.next)?.path;
      if (!path?.length) continue;
      let carrier = boats.get(farm.id);
      if (!carrier) {
        const group = new THREE.Group();
        const body = vessel(carrierModel), wake = new THREE.Mesh(ribbon, wash);
        group.name = 'harbor-launch';
        body.name = 'fish-carrier';
        wake.name = 'stern-wash';
        group.add(body, wake);
        root.add(group);
        carrier = { group, body, wake, path, lane: shippingLane(path, grid) };
        boats.set(farm.id, carrier);
      } else if (carrier.path !== path) {
        // A poll returns fresh arrays even when every waypoint is the same.
        const previous = carrier.path;
        if (previous.length !== path.length || path.some((cell, i) => cell !== previous[i])) {
          carrier.lane = shippingLane(path, grid);
        }
        carrier.path = path;
      }
      const progress = trip ? THREE.MathUtils.clamp((at - trip.start) / (trip.end - trip.start), 0, 1) : 1;
      const outbound = THREE.MathUtils.clamp((progress - .08) / .37, 0, 1);
      const inbound = THREE.MathUtils.clamp((progress - .55) / .43, 0, 1);
      const travel = 1 - smooth(outbound) + smooth(inbound);
      // Hold the arrival heading at each berth, then face the next leg in one frame.
      const reverse = progress >= .08 && progress < .55 ? Math.PI : 0;
      const { curve, length, berth } = carrier.lane;
      let heading = 0;
      if (length) {
        // Leave clearance for the bow at both ends of the route.
        const margin = Math.min(.7 / length, .25);
        const distance = margin + travel * (1 - 2 * margin);
        curve.getPoint(distance, position);
        curve.getPoint(distance + .001, ahead);
        curve.getPoint(distance - .001, behind);
        heading = Math.atan2(ahead.x - behind.x, ahead.y - behind.y) + reverse;
      } else {
        position.copy(berth);
      }
      carrier.group.position.set(position.x, .05, position.y);
      carrier.group.rotation.y = heading;
      carrier.body.position.y = .012 * Math.sin(at / 600);
      carrier.body.rotation.z = .025 * Math.sin(at / 760);
      const speed = Math.max(outbound * (1 - outbound), inbound * (1 - inbound)) * 4;
      carrier.wake.visible = length > 0 && speed > .06;
      carrier.wake.scale.set(.78 + .22 * speed, 1, .45 + .55 * speed);
    }
  });
  return () => {
    stop(); engine.scene.remove(root);
    school.dispose();
    removePassengers?.();
    ferryModel?.body.dispose();
    ferryModel?.glow.dispose();
    [carrierModel.body, carrierModel.glow, paint, glass, ribbon, wash, fishBody, scales].forEach(part => part.dispose());
  };
}

