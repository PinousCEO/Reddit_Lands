import * as THREE from 'three';
import type { MarineDesign } from '../../../shared/assets/marine';
import type { KitModel } from './buildingKit';
import { GeoBuilder, cyl, rbox, xf, type VertexBudget } from './builder';
import { addParts } from './recipeKit';

const IVORY = '#fff0d9', GLASS = '#406578', BRASS = '#e4b968', WOOD = '#c29062';
type Point = [number, number, number];
type Plan = [number, number][];
const box = (b: GeoBuilder, x: number, y: number, z: number, w: number, h: number, d: number, c: string) =>
  b.add(new THREE.BoxGeometry(w, h, d), c, xf(x, y, z), { shade: [.84, 1.05] });
const rod = (b: GeoBuilder, a: Point, e: Point, radius: number, color: string) => {
  const start = new THREE.Vector3(...a), end = new THREE.Vector3(...e);
  const axis = end.clone().sub(start);
  const rotation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.clone().normalize());
  b.add(cyl(radius, radius, axis.length(), 6), color, new THREE.Matrix4().compose(start.lerp(end, .5), rotation, new THREE.Vector3(1, 1, 1)));
};
const slab = (b: GeoBuilder, plan: Plan, bottom: number, h: number, color: string) => {
  const shape = new THREE.Shape(plan.map(([x, z]) => new THREE.Vector2(x, -z)));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
  b.add(geo.rotateX(-Math.PI / 2), color, xf(0, bottom, 0), { shade: [.82, 1.04] });
};
const buoy = (b: GeoBuilder, x: number, y: number, z: number, r: number) => {
  b.add(new THREE.TorusGeometry(r, r * .25, 6, 24), IVORY, xf(x, y, z));
  for (let i = 0; i < 4; i++) b.add(new THREE.TorusGeometry(r, r * .27, 6, 4, .62), '#dc674d', xf(x, y, z, 0, 0, i * Math.PI / 2));
};
const rail = (b: GeoBuilder, x0: number, x1: number, z: number, floor: number, height: number, color = IVORY) => {
  const n = Math.ceil((x1 - x0) / .27);
  for (let i = 0; i <= n; i++) box(b, x0 + (x1 - x0) * i / n, floor + height / 2, z, .022, height, .022, color);
  box(b, (x0 + x1) / 2, floor + height, z, x1 - x0 + .03, .026, .032, color);
};

/** Each ring is a watertight cross-section. Its beam comes from the model's station widths. */
const hull = (b: GeoBuilder, m: Exclude<MarineDesign, { kind: 'pier' }>, deck: number) => {
  const xs = [-1.94, -1.49, -.45, .65, 1.39, 1.97];
  const widths = [...m.sections, .018].map(n => n * m.beam * 2);
  const rings = xs.map((x, i): Point[] => {
    const w = widths[i], rise = i === 5 ? .13 : i === 0 ? .035 : 0;
    return [[x, deck + rise, w], [x, .055 + rise, w * .94], [x, -.085 + rise, w * .74], [x, -.18 + rise, w * .27],
      [x, -.18 + rise, -w * .27], [x, -.085 + rise, -w * .74], [x, .055 + rise, -w * .94], [x, deck + rise, -w]];
  });
  const materials = [m.paint, m.accent, m.paint, m.paint, m.paint, m.accent, m.paint, WOOD];
  const face = (a: Point, q: Point, c: Point, d: Point, color: string) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...q, ...c, ...q, ...d, ...c], 3));
    g.computeVertexNormals();
    b.add(g, color, undefined, { shade: [.8, 1.04] });
  };
  for (let i = 1; i < rings.length; i++) {
    const prev = rings[i - 1], next = rings[i];
    for (let j = 0; j < 8; j++) {
      const k = (j + 1) % 8;
      face(prev[j], prev[k], next[j], next[k], materials[j]);
    }
  }
  for (const i of [0, rings.length - 1]) {
    const r = rings[i];
    const points: number[] = [];
    for (let j = 1; j < r.length - 1; j++) points.push(...r[0], ...(i ? r[j] : r[j + 1]), ...(i ? r[j + 1] : r[j]));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    g.computeVertexNormals();
    b.add(g, m.paint);
  }
};

const vessel = (b: GeoBuilder, m: Exclude<MarineDesign, { kind: 'pier' }>) => {
  const beam = m.beam * 4, liner = m.kind === 'liner';
  const deck = liner ? .38 : .25;
  hull(b, m, deck);
  if (m.kind === 'sailboat' || m.kind === 'rowboat') {
    for (const x of [-.82, -.23, .42]) box(b, x, deck + .03, 0, .13, .055, beam * .72, IVORY);
    if (m.kind === 'sailboat') {
      rod(b, [.18, deck, 0], [.18, 2.13, 0], .035, WOOD);
      // Two cut sails with a little belly and proper thickness on both sides.
      for (const [left, right, top, color] of [[-.99, .12, 2.04, IVORY], [.25, 1.59, 1.92, m.accent]] as const) {
        const cloth = new THREE.Shape();
        cloth.moveTo(left, deck + .2); cloth.quadraticCurveTo((left + right) / 2, deck + .14, right, deck + .24);
        cloth.lineTo(left < 0 ? right : left, top); cloth.closePath();
        b.add(new THREE.ExtrudeGeometry(cloth, { depth: .025, bevelEnabled: false }), color, xf(0, 0, 0));
      }
      rod(b, [1.65, deck, 0], [.18, 2.1, 0], .012, WOOD);
    } else {
      for (const z of [-.25, .25]) {
        rod(b, [-.8, deck + .085, z], [.8, deck + .085, z], .028, '#885e49');
        b.add(rbox(.43, .035, .12, .015), WOOD, xf(.78, deck + .085, z));
      }
    }
    return;
  }
  const h = liner ? .21 : .35;
  for (let j = 0; j < m.decks; j++) {
    const start = -1.46 + j * .2, end = 1.31 - j * .115, y = deck + j * h;
    const half = beam * (.39 - j * .032);
    const cabin = (w: number, over: number): Plan => [[start - over, -w * .78], [start + .09, -w], [end - .23, -w],
      [end + over, -w * .61], [end + over, w * .61], [end - .23, w], [start + .09, w], [start - over, w * .78]];
    slab(b, cabin(half + .05, .04), y, .035, IVORY);
    slab(b, cabin(half, 0), y + .028, h - .04, IVORY);
    slab(b, cabin(half + .055, .055), y + h - .034, .045, j === m.decks - 1 && !liner ? m.accent : IVORY);
    for (const side of [-1, 1]) {
      const z = side * (half + .004);
      for (let x = start + .18; x < end - .26; x += .18) box(b, x, y + h * .58, z, .128, h * .43, .013, GLASS);
      if (j === 0) rail(b, -1.46, -.93, side * beam * .385, deck + .018, .105);
    }
    box(b, end + .006, y + h * .59, 0, .016, h * .45, half, GLASS);
  }
  const roof = deck + m.decks * h;
  for (let i = 0; i < m.funnels; i++) {
    const x = m.funnels === 1 ? -.5 : -.75 + i * (1.12 / (m.funnels - 1));
    for (const [dy, r1, r2, hh, color] of [[.13, .107, .155, .27, m.accent], [.26, .119, .126, .065, '#3e505a']] as const)
      b.add(cyl(r1, r2, hh, 16), color, xf(x, roof + dy, 0, 0, 0, .15, 1.15, 1, .88));
  }
  for (const side of [-1, 1]) {
    if (liner) for (let i = 0; i < 3; i++) {
      const x = -.91 + i * .59, z = side * beam * .44, y = deck + h * .9;
      b.add(new THREE.SphereGeometry(1, 12, 6), m.accent, xf(x, y, z, 0, 0, 0, .19, .061, .065));
      box(b, x, y + .035, z, .22, .023, .066, IVORY);
    }
    for (let i = 0; i < 6; i++) {
      const x = -.9 + i * .29;
      const segment = x < -.45 ? 1 : 2;
      const widths = m.sections;
      const f = x < -.45 ? (x + 1.49) / 1.04 : (x + .45) / 1.10;
      const localBeam = widths[segment] + f * (widths[segment + 1] - widths[segment]);
      b.add(cyl(.034, .034, .023, 9), '#e3d4a8', xf(x, deck * .72, side * (beam * .5 * localBeam * .98), Math.PI / 2));
    }
  }
  rod(b, [.91, roof, 0], [.91, roof + .32, 0], .018, IVORY);
  rod(b, [.77, roof + .24, 0], [1.05, roof + .24, 0], .019, BRASS);
  buoy(b, -1.44, deck + h * .56, beam * .31, .071);
};

const pier = (b: GeoBuilder, m: Extract<MarineDesign, { kind: 'pier' }>) => {
  const timber = { teak: '#b98355', cedar: '#c79473', gray: '#9faaa9' }[m.deck];
  const top = .36, width = 1.37;
  box(b, -.13, .27, -.10, 3.67, .13, width, '#84644d');
  for (let i = 0; i < 29; i++) box(b, -1.90 + i * .126, .345, -.1, .121, .037, width + .018, i % 3 ? timber : WOOD);
  // Shoreward walkway leads to the ticket kiosk, and on to the sheltered waiting bays.
  const canopy = 3.3 * m.canopyLength, start = .09 - canopy / 2, end = .09 + canopy / 2;
  for (let i = 0; i <= m.bays; i++) {
    const x = start + (end - start) * i / m.bays;
    for (const z of [-.66, .30]) {
      box(b, x, .70, z, .049, .69, .055, IVORY);
      box(b, x, .40, z, .086, .07, .09, m.paint);
    }
    if (i < m.bays) box(b, x + canopy / m.bays / 2, .52, -.47, canopy / m.bays * .70, .055, .15, m.accent);
  }
  const canopyShape = new THREE.Shape();
  canopyShape.moveTo(-.61, 0);
  if (m.roof === 'barrel') canopyShape.quadraticCurveTo(0, .45, .61, 0);
  else { canopyShape.lineTo(0, m.roof === 'gable' ? .23 : -.1); canopyShape.lineTo(.61, 0); }
  canopyShape.lineTo(.61, -.04);
  if (m.roof === 'barrel') canopyShape.quadraticCurveTo(0, .39, -.61, -.04);
  else { canopyShape.lineTo(0, m.roof === 'gable' ? .18 : -.15); canopyShape.lineTo(-.61, -.04); }
  canopyShape.closePath();
  const roof = (x: number, length: number, height: number, color: string) =>
    b.add(new THREE.ExtrudeGeometry(canopyShape, { depth: length, bevelEnabled: false, curveSegments: 12 }), color, xf(x, height, -.18, 0, Math.PI / 2));
  roof(start - .13, canopy + .26, 1.08, m.paint);
  for (let i = 0; i <= m.bays; i++) roof(start + i * canopy / m.bays, .028, 1.093, IVORY);
  // The contrasting ticket window and marker make the boarding entrance recognizable from both sides.
  const hut = Math.max(-1.67, start - .39);
  box(b, hut, .61, -.33, .46, .51, .53, IVORY);
  box(b, hut, .89, -.33, .55, .075, .64, m.accent);
  box(b, hut, .66, -.053, .32, .20, .028, GLASS);
  box(b, hut, .55, -.034, .38, .035, .09, m.paint);
  box(b, hut, 1.01, -.33, .31, .19, .058, m.paint);
  for (let i = 0; i < 3; i++) box(b, hut - .09 + i * .09, 1.02, -.297, .042, .042, .013, IVORY);
  // Floating finger and sloped gangway connect the waiting deck to the water.
  box(b, 1.52, .105, .69, .80, .14, .47, '#656d63');
  box(b, 1.52, .185, .69, .84, .045, .50, timber);
  for (const x of [1.33, 1.70]) {
    rod(b, [x, top + .18, .34], [x, .38, .72], .021, IVORY);
    rod(b, [x, .20, .72], [x, .38, .72], .019, IVORY);
  }
  b.add(rbox(.44, .056, .53, .013), '#d2c2a2', xf(1.515, .28, .525, .37));
  for (const side of [-1, 1]) for (const x of [-1.70, -.70, .42, 1.48]) {
    const z = -.1 + side * .64;
    b.add(cyl(.041, .052, .79, 10), '#806248', xf(x, .12, z));
    b.add(cyl(.051, .051, .035, 10), IVORY, xf(x, .514, z));
    if (side === -1 && x < 1) rail(b, x + .045, x + .84, z, top, .145);
  }
  for (const x of [-1.40, -.42, .75]) b.add(new THREE.TorusGeometry(.102, .033, 6, 16), '#47535b', xf(x, .22, .61));
  buoy(b, .60, .55, .32, .093);
};

export const buildMarineModel = (m: MarineDesign, footprint: [number, number], budget?: VertexBudget): KitModel => {
  const b = new GeoBuilder(budget);
  if (m.kind === 'pier') pier(b, m); else vessel(b, m);
  if (m.details) addParts(b, b, m.details.map(p => ({ ...p, shape: 'mesh' })));
  const body = b.build();
  const bounds = body.boundingBox!;
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  body.translate(-center.x, 0, -center.z);
  const longX = footprint[0] >= footprint[1];
  const scale = .97 * Math.min(Math.max(...footprint) / size.x, Math.min(...footprint) / size.z);
  body.scale(scale, scale, scale);
  if (!longX) body.rotateY(Math.PI / 2);
  body.computeBoundingBox();
  return { body, glow: null, height: body.boundingBox!.max.y };
};
