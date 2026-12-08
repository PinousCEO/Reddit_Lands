import * as THREE from 'three';
import type { MarineDesign } from '../../../shared/assets/marine';
import type { KitModel } from './buildingKit';
import { GeoBuilder, cyl, rbox, xf, type VertexBudget } from './builder';
import { addParts } from './recipeKit';

const IVORY = '#fff0d9', CABIN_LIGHT = '#ffca78', BRASS = '#e4b968', WOOD = '#c29062';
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
const hull = (b: GeoBuilder, m: Pick<Exclude<MarineDesign, { kind: 'pier' }>, 'sections' | 'beam' | 'paint' | 'accent'>, deck: number) => {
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

const vessel = (b: GeoBuilder, lamps: GeoBuilder, m: Exclude<MarineDesign, { kind: 'pier' }>) => {
  const beam = m.beam * 4, liner = m.kind === 'liner';
  const deck = liner ? .38 : .25;
  hull(b, m, deck);
  if (m.kind === 'sailboat' || m.kind === 'rowboat') {
    rod(b, [-1.2, deck, 0], [-1.2, deck + .25, 0], .022, BRASS);
    lamps.add(cyl(.054, .054, .095, 8), '#fff0c7', xf(-1.2, deck + .29, 0));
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
      for (let x = start + .18; x < end - .26; x += .18) box(lamps, x, y + h * .58, z, .128, h * .43, .013, CABIN_LIGHT);
      if (j === 0) rail(b, -1.46, -.93, side * beam * .385, deck + .018, .105);
    }
    box(lamps, end + .006, y + h * .59, 0, .016, h * .45, half, CABIN_LIGHT);
    if (j === m.decks - 1) {
      for (const side of [-1, 1]) box(lamps, end - .40, y + h + .035, side * half,
        .105, .055, .066, side < 0 ? '#ff574a' : '#52efac');
    }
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
  lamps.add(cyl(.052, .052, .08, 10), '#fff0c7', xf(.91, roof + .35, 0));
  buoy(b, -1.44, deck + h * .56, beam * .31, .071);
};

function fitWorkingBoat(b: GeoBuilder, lamps: GeoBuilder, scale: number, yaw: number) {
  const body = b.build(), glow = lamps.build();
  for (const geometry of [body, glow]) {
    geometry.scale(scale, scale, scale);
    if (yaw) geometry.rotateY(yaw);
  }
  return { body, glow };
}

export function buildPassengerFerry() {
  const b = new GeoBuilder();
  const lamps = new GeoBuilder();
  vessel(b, lamps, {kind:'ferry',paint:'#245873',accent:'#e9aa47',sections:[.54,.92,1,.94,.51],beam:.34,decks:1,funnels:1});
  // Open roof deck with seated passengers, clear of the funnel and both boarding ends.
  const deck = .64;
  for (const side of [-1,1]) {
    rail(b,-.98,.96,side*.46,deck,.12);
    box(b,.37,deck+.045,side*.27,.92,.08,.14,WOOD);
  }
  return fitWorkingBoat(b, lamps, .57, 0);
}

/**
 * A varnished aft cockpit for three anglers, forward wheelhouse and an uncluttered transom.
 * In the boat mesh +X points to the bow. The caller mounts it at the stern seat.
 */
export function buildAnglingLaunch() {
  const b = new GeoBuilder(), lamps = new GeoBuilder();
  const teal = '#237778', navy = '#294957', amber = '#e3aa54', teak = '#b57f50';
  hull(b, { paint: teal, accent: '#fff1cc', beam: .40, sections: [.84, .98, 1, .93, .57] }, .32);
  for (let i = 0; i < 18; i++) {
    const x = -1.88 + i * .11;
    const half = Math.min(.746, .64 + (x + 1.9) * .16);
    box(b, x, .381, 0, .108, .038, 2 * half, i % 3 ? '#c69664' : '#d0a173');
  }
  const cabin: Plan = [[-.02,-.55],[.95,-.55],[1.35,-.36],[1.35,.36],[.95,.55],[-.02,.55]];
  slab(b, cabin, .325, .41, IVORY);
  const glazing: Plan = [[.045,-.49],[.92,-.49],[1.23,-.31],[1.23,.31],[.92,.49],[.045,.49]];
  slab(lamps, glazing, .735, .39, '#ffcd80');
  slab(b, cabin.map(([x,z]) => [x-.035,z*1.07]), 1.12, .056, navy);
  slab(b, cabin.map(([x,z]) => [x-.035,z*1.08]), 1.175, .055, IVORY);
  // Warm panelling and a glazed door on the cockpit bulkhead.
  box(b, -.035, .745, 0, .06, .77, .45, teak);
  box(lamps, -.07, .935, 0, .017, .27, .31, '#ffc882');
  box(b, -.075, .69, -.14, .025, .065, .024, amber);
  for (const flank of [-1,1]) {
    for (const x of [.055,.46,.9]) box(b,x,.926,flank*.49,.045,.39,.032,IVORY);
    rod(b,[.92,.735,flank*.49],[.92,1.12,flank*.49],.023,IVORY);
    box(b,.48,.615,flank*.552,.96,.075,.017,teal);
    buoy(b,.32,.63,flank*.575,.145);
    const sheer: Point[] = [[-1.94,.284,flank*.678],[-1.49,.274,flank*.787],[-.45,.27,flank*.805],
      [.65,.27,flank*.748],[1.39,.286,flank*.461],[1.967,.424,flank*.016]];
    for (let i=1; i<sheer.length; i++) rod(b,sheer[i-1],sheer[i],.018,IVORY);
    const edge: Point[] = [[-1.85,.47,flank*.66],[-1.45,.48,flank*.76],[-.38,.50,flank*.78],
      [.61,.55,flank*.73],[1.32,.58,flank*.51],[1.83,.60,flank*.17]];
    for(let i=1;i<edge.length;i++) rod(b,edge[i-1],edge[i],.022,teak);
    for(const [x,y,z] of edge) rod(b,[x,.31,z],[x,y,z],.014,IVORY);
    for (const x of [-1.12,-.42]) {
      rod(b,[x,.48,flank*.77],[x,.235,flank*.79],.012,'#806e57');
      b.add(rbox(.12,.27,.09,.04),IVORY,xf(x,.225,flank*.79, .14*flank,0,.11));
    }
    box(lamps,.68,1.245,flank*.51,.12,.068,.072,flank<0?'#ff7054':'#58e0ac');
  }
  for (const z of [-.31,0,.31]) box(b,1.232,.93,z,.033,.39,.032,IVORY);
  box(b,.62,1.24,0,.42,.033,.34,teal);
  rod(b,[.33,1.24,0],[.26,1.73,0],.021,navy);
  rod(b,[.12,1.53,0],[.42,1.53,0],.018,IVORY);
  lamps.add(cyl(.048,.057,.078,10), '#ffeac0', xf(.26,1.74,0));
  const pennant = new THREE.Shape();
  pennant.moveTo(0,0); pennant.lineTo(-.34,-.048); pennant.lineTo(0,-.135); pennant.closePath();
  b.add(new THREE.ExtrudeGeometry(pennant,{depth:.012,bevelEnabled:false}), amber, xf(.27,1.69,0));
  // Bow cleat, a coiled mooring line and a small insulated bait locker against the cabin.
  rod(b,[1.56,.44,-.09],[1.56,.44,.09],.024,navy);
  b.add(cyl(.029,.029,.105,10),navy,xf(1.56,.38,0));
  for(const r of [.072,.10,.128]) b.add(new THREE.TorusGeometry(r,.012,6,24),teak,xf(1.42,.37,0,Math.PI/2));
  b.add(rbox(.31,.27,.41,.036),teal,xf(-.24,.535,-.38));
  b.add(rbox(.34,.046,.44,.018),IVORY,xf(-.24,.685,-.38));
  const tether = new THREE.CatmullRomCurve3([
    new THREE.Vector3(1.56,.45,0), new THREE.Vector3(1.94,.34,.08),
    new THREE.Vector3(2.43,.07,.21), new THREE.Vector3(2.93,.125,.36),
  ]);
  b.add(new THREE.TubeGeometry(tether,18,.014,6,false),'#a27b4f');
  b.add(new THREE.SphereGeometry(.135,16,12),IVORY,xf(2.99,.057,.36));
  b.add(cyl(.105,.118,.055,16),'#de7857',xf(2.99,.13,.36));
  b.add(new THREE.TorusGeometry(.032,.011,6,12),BRASS,xf(2.99,.197,.36));
  return fitWorkingBoat(b,lamps,1,Math.PI/2);
}

/** Harbor workboat, facing +Z once fitted. The insulated fish totes travel with the vessel. */
export function buildFishCarrier() {
  const b = new GeoBuilder();
  const lamps = new GeoBuilder();
  const navy = '#244959', orange = '#e77142', tire = '#384445', pine = '#b89265', teal = '#348382';
  const floor = .34;
  hull(b, { paint: navy, accent: '#c96146', beam: .38, sections: [.74, .96, 1, .95, .64] }, floor);

  // Raised foredeck, with a raked windshield and an overhanging sun visor.
  const cabin = (aft: number, bow: number, width: number): Plan => [
    [aft, -width], [bow - .19, -width], [bow, -width * .72],
    [bow, width * .72], [bow - .19, width], [aft, width],
  ];
  slab(b, cabin(.02, 1.43, .58), floor, .14, IVORY);
  slab(b, cabin(.12, 1.30, .50), .48, .30, IVORY);
  slab(b, cabin(.12, 1.34, .50), .78, .32, '#295567');
  slab(b, cabin(.05, 1.42, .56), 1.10, .065, IVORY);
  slab(b, cabin(.05, 1.39, .55), 1.165, .075, orange);
  for (const side of [-1, 1]) {
    for (const x of [.34, .75, 1.065]) box(lamps, x, .94, side * .505, x > 1 ? .15 : .32, .245, .014, CABIN_LIGHT);
    box(lamps, 1.347, .94, side * .112, .018, .245, .17, CABIN_LIGHT);
    for (const x of [.14, .54, .96]) box(b, x, .94, side * .503, .045, .32, .025, IVORY);
    box(b, 1.346, .94, side * .22, .023, .32, .035, IVORY);
    box(b, .65, .67, side * .506, .93, .052, .025, teal);
    buoy(b, .28, .62, side * .53, .099);
    // Rubber fenders hung from the gunwale, in pairs around the working deck.
    for (const [x, width] of [[-1.35,.73], [-.47,.76], [.61,.72]]) {
      rod(b, [x, .40, side * (width - .04)], [x, .22, side * width], .015, pine);
      b.add(new THREE.TorusGeometry(.103, .036, 6, 14), tire, xf(x, .205, side * width));
    }
    rail(b, -1.74, -.20, side * .65, floor + .02, .19, IVORY);
    box(lamps, .63, 1.25, side * .50, .12, .065, .075, side < 0 ? '#ff574a' : '#52efac');
  }
  // Offset kingpost and folded cargo derrick leave the central hatch and the load visible.
  b.add(cyl(.13, .15, .15, 12), navy, xf(-1.49, .43, -.32));
  rod(b, [-1.49,.47,-.32], [-1.49,1.19,-.32], .069, BRASS);
  rod(b, [-1.49,.96,-.32], [-.64,1.38,-.22], .065, BRASS);
  rod(b, [-1.49,.65,-.32], [-.99,1.17,-.26], .035, navy);
  rod(b, [-.64,1.36,-.22], [-.64,.99,-.22], .014, tire);
  b.add(new THREE.TorusGeometry(.055,.015,5,10,Math.PI*1.55), navy, xf(-.64,.95,-.22));
  // Sealed totes with contrasting lids, recessed handles and a lashing across each pair.
  for (const x of [-1.06, -.45]) {
    for (const z of [-.255, .255]) {
      b.add(rbox(.54,.29,.45,.035,1), teal, xf(x,.50,z));
      b.add(rbox(.57,.068,.47,.022,1), '#a7d7c1', xf(x,.676,z));
      box(b,x,.60,z+Math.sign(z)*.228,.18,.043,.015,navy);
    }
    box(b,x,.717,0,.052,.018,.99,'#d8924b');
  }
  b.add(cyl(.087,.11,.33,12), navy, xf(.30,1.38,-.24,0,0,.12));
  b.add(cyl(.10,.10,.048,12), '#abbac0', xf(.28,1.55,-.24));
  rod(b,[.79,1.23,0],[.79,1.66,0],.025,IVORY);
  box(b,.79,1.62,0,.45,.055,.075,IVORY);
  lamps.add(cyl(.055,.06,.09,10), '#fff0c7', xf(.79,1.70,0));
  return fitWorkingBoat(b, lamps, .61, -Math.PI / 2);
}

const pier = (b: GeoBuilder, lamps: GeoBuilder, m: Extract<MarineDesign, { kind: 'pier' }>) => {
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
  box(lamps, hut, .66, -.053, .32, .20, .028, CABIN_LIGHT);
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
  const lamps = new GeoBuilder(budget);
  if (m.kind === 'pier') pier(b, lamps, m); else vessel(b, lamps, m);
  if (m.details) addParts(b, lamps, m.details.map(p => ({ ...p, shape: 'mesh' })));
  const body = b.build();
  const glow = lamps.build();
  const bounds = body.boundingBox!.clone().union(glow.boundingBox!);
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const longX = footprint[0] >= footprint[1];
  const scale = .97 * Math.min(Math.max(...footprint) / size.x, Math.min(...footprint) / size.z);
  for (const geometry of [body, glow]) {
    geometry.translate(-center.x, 0, -center.z);
    geometry.scale(scale, scale, scale);
    if (!longX) geometry.rotateY(Math.PI / 2);
  }
  return { body, glow, height: Math.max(body.boundingBox!.max.y, glow.boundingBox!.max.y) };
};
