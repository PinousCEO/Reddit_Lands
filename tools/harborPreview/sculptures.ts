import type { Prim, ShapeRecipe } from '../../src/shared/assets/recipe';

type XYZ = [number, number, number];
type Lot = [number, number];

function solid(shape: Prim['shape'], pos: XYZ, size: XYZ, color: string, rot?: XYZ): Prim {
  return { shape, pos, size, color, ...(rot && { rot }) };
}

/** A cut-out painted on both faces, standing in the XY plane. */
function cutout(pos: XYZ, points: number[][], thickness: number, color: string): Prim {
  return { shape: 'extrude', pos, size: [1, 1, thickness], color, points };
}

function rod(pos: XYZ, points: XYZ[], radius: number, color: string): Prim {
  return { shape: 'tube', pos, size: [1, 1, 1], points, radius, color };
}

function sculpture(slug: string, name: string, prompt: string, footprint: Lot, parts: Prim[]) {
  const geometry: ShapeRecipe = { version: 1, footprint, parts };
  return { slug, name, prompt, footprint, geometry };
}

const whale = sculpture('flukefountain', 'The Last Fluke', 'A bronze whale dives under an oval fountain, its broad split tail disappearing behind two arcing streams of sea glass.', [2, 2], [
  solid('cylinder', [0, .09, 0], [1.92, .18, 1.72], '#b6a185'),
  solid('cylinder', [0, .19, 0], [1.79, .12, 1.6], '#f2dfb1'),
  solid('cylinder', [0, .258, 0], [1.62, .045, 1.44], '#69c8c1'),
  solid('torus', [0, .284, 0], [.94, .042, .73], '#a6ede1', [90, 0, 0]),
  cutout([0, .27, -.05], [[-.22, 0], [.19, 0], [.23, .18], [.16, .39], [.07, .61],
    [.04, .78], [-.17, .79], [-.13, .61], [-.12, .44], [-.20, .25]], .28, '#358c96'),
  cutout([-.055, .89, -.05], [[-.06, .04], [-.31, .16], [-.55, .33], [-.83, .65],
    [-.53, .61], [-.28, .56], [-.08, .42], [0, .30], [.17, .49], [.46, .61],
    [.88, .72], [.67, .41], [.32, .14], [.06, .01]], .16, '#347481'),
  rod([0, .28, 0], [[-.67, 0, .26], [-.46, .53, .22], [-.32, .55, .18], [-.15, .21, .12]], .032, '#c6f2e9'),
  rod([0, .28, 0], [[.11, .22, .12], [.26, .39, .17], [.43, .37, .22], [.61, 0, .30]], .026, '#d5f7e8'),
]);

const brass = '#d8ab62';
const dial = sculpture('meridianorrery', 'The Meridian Engine', 'An openwork brass armillary sphere with three oblique rings, orbiting planets, and a pearl sun above a stepped dial.', [2, 2], [
  solid('cylinder', [0, .07, 0], [1.74, .14, 1.74], '#acb5af'),
  solid('cylinder', [0, .175, 0], [1.48, .11, 1.48], '#496c76'),
  solid('torus', [0, .245, 0], [1.29, .04, 1.29], brass, [90, 0, 0]),
  solid('cone', [0, .48, 0], [.58, .57, .58], '#548f90'),
  solid('cylinder', [0, .93, 0], [.12, 1.03, .12], brass),
  solid('torus', [0, 1.42, 0], [1.75, .105, 1.75], brass, [10, 25, -17]),
  solid('torus', [0, 1.42, 0], [1.46, .07, 1.46], '#8bc8bc', [39, -33, 17]),
  solid('torus', [0, 1.42, 0], [1.19, .08, 1.19], '#bc8258', [72, 5, 15]),
  { ...solid('sphere', [0, 1.42, 0], [.45, .45, .45], '#ffe2a1'), glow: true },
  solid('sphere', [.705, 1.26, -.41], [.24, .24, .24], '#dd846e'),
  solid('sphere', [-.38, 1.45, .50], [.16, .16, .16], '#94c4cf'),
]);

const crane = sculpture('cranegate', 'Folded Heron Gate', 'A vermilion gateway on two stone piers, with a giant folded-paper heron opening white and apricot wings above the span.', [3, 2], [
  ...[-1.02, 1.02].flatMap(x => [
    solid('box', [x, .12, 0], [.49, .24, .67], '#b4b5a9'),
    solid('box', [x, .76, 0], [.20, 1.10, .25], '#cb745e'),
    solid('box', [x, .31, 0], [.26, .10, .31], '#586e70'),
  ]),
  solid('box', [0, 1.23, 0], [2.4, .12, .21], '#b56656'),
  cutout([0, 1.32, 0], [[-1.29, .10], [-.87, .025], [.87, .025], [1.29, .10],
    [1.28, .21], [.87, .145], [-.87, .145], [-1.28, .21]], .32, '#546f74'),
  cutout([-.10, 1.46, .01], [[-.76, .08], [-.31, .32], [.07, .41], [.19, .30],
    [.35, .73], [.49, .77], [.66, .66], [.45, .62], [.26, .10], [-.07, 0]], .23, '#f6ecd4'),
  cutout([-.02, 1.55, .10], [[-.39, .045], [-1.1, .82], [-.74, .72], [-.17, .44], [.14, .12]], .12, '#e9ab86'),
  cutout([-.02, 1.59, -.06], [[-.29, .045], [-.38, 1.04], [.16, .63], [.22, .16]], .13, '#f5ead5'),
  cutout([-.10, 2.09, .02], [[.43, .02], [.52, .12], [.79, 0]], .17, '#c78d50'),
]);

/** Each windsock has a hollow brass mouth, paint on both sides, and a forked cloth tail. */
function windsock(y: number, scale: number, cloth: string, ink: string, z: number): Prim[] {
  const x = -.68;
  const outline = (points: number[][], depth: number, tone: string, offset = 0) =>
    cutout([x, y, z + offset * scale], points.map(([u, v]) => [u * scale, v * scale]), depth * scale, tone);
  return [
    rod([x - .18, y, z], [[0, .39 * scale, 0], [.21 * scale, .48 * scale, 0], [.38 * scale, .32 * scale, 0]], .019, '#d0ac7c'),
    outline([[.24, .12], [.26, .46], [.52, .50], [.92, .40], [1.24, .24], [1.52, .28],
      [1.35, .15], [1.48, .012], [1.17, .08], [.87, .10], [.54, .07]], .22, cloth),
    outline([[.70, .11], [.89, .35], [.93, .39], [.99, .36], [.83, .11]], .23, ink),
    solid('torus', [x + .245 * scale, y + .29 * scale, z], [.36 * scale, .05 * scale, .36 * scale], '#eed6a6', [0, 90, 0]),
    ...[-1, 1].map(sign => solid('sphere', [x + .42 * scale, y + .34 * scale, z + sign * .12 * scale], [.085 * scale, .085 * scale, .045], '#465966')),
  ];
}

const kites = sculpture('windwardkoi', 'Windward Carp', 'Three painted carp windsocks diverge from a weathered mast over a harbor square; watch the tails against the skyline.', [3, 2], [
  solid('box', [0, .035, 0], [2.8, .07, 1.28], '#c4ab85'),
  solid('box', [0, .078, .54], [2.7, .035, .085], '#f0d9ab'),
  solid('cylinder', [-.86, .1, 0], [.6, .2, .60], '#aaa89b'),
  solid('cylinder', [-.86, 1.28, 0], [.085, 2.36, .085], '#9a7957'),
  solid('sphere', [-.86, 2.51, 0], [.19, .19, .19], '#e7bd70'),
  ...windsock(1.80, 1.28, '#de8069', '#f4d5a4', 0),
  ...windsock(1.12, 1.02, '#6bb6b2', '#cce5cf', .035),
  ...windsock(.57, .82, '#cfac71', '#f2daa5', -.035),
]);

// A cross section of curved enamel, with a rolled edge and a finished back so both streets get a view.
function sailPanel(rows: XYZ[][], color: string): Prim {
  const front = rows.flat();
  const shell = [...front, ...front.map(([x, y, z]): XYZ => [x, y, z - .035])];
  const lo = [0, 1, 2].map(i => Math.min(...shell.map(v => v[i])));
  const hi = [0, 1, 2].map(i => Math.max(...shell.map(v => v[i])));
  const pos: XYZ = [(hi[0]+lo[0])/2, (hi[1]+lo[1])/2, (hi[2]+lo[2])/2];
  const size: XYZ = [hi[0]-lo[0], hi[1]-lo[1], hi[2]-lo[2]];
  const vertices = shell.map(v => v.map((n, i) => Math.max(-.5, Math.min(.5,(n-pos[i])/size[i]))) as XYZ);
  const faces: XYZ[] = [];
  const quad = (u: number, v: number, w: number, t: number) => faces.push([u,v,w],[u,w,t]);
  const width = rows[0].length, back = front.length;
  const edge = (start: number, end: number) => quad(start, end, end+back, start+back);
  for (let row=0; row<rows.length-1; row++) {
    const first = row*width;
    for (let col=0; col<width-1; col++) {
      const i = first+col;
      quad(i, i+1, i+width+1, i+width);
      quad(i+back+width, i+back+width+1, i+back+1, i+back);
      if (row === 0) edge(i+1, i);
      if (row === rows.length-2) edge(i+width, i+width+1);
    }
    edge(first, first+width);
    edge(first+2*width-1, first+width-1);
  }
  return { shape: 'mesh', pos, size, vertices, faces, color };
}

function billow(seams: [number,number,number,number,number][], base: string, tip?: string): Prim[] {
  const rows = seams.map(([left, right, height, depth, belly]) => Array.from({length:5}, (_,i): XYZ => {
    const t=i/4, arc=Math.sin(t*Math.PI);
    return [left+(right-left)*t, height+.07*t-.045*arc, depth+belly*arc];
  }));
  const panels = tip ? [sailPanel(rows.slice(0,3),base), sailPanel(rows.slice(2),tip)] : [sailPanel(rows,base)];
  const rims = [rows[0],rows.map(r=>r[0]),rows.map(r=>r[4]),rows[2]];
  return [...panels,...rims.map(path => rod([0,0,0],path,.018,'#c49451'))];
}

export const lanternSail = sculpture('lanternsail', 'The Lantern Sail',
  'A public sculpture in sea-green enamel and pearl ceramic, with two billowing fins edged in brass and an amber lantern hung from their spire.', [2,2], [
  solid('cylinder',[0,.07,0],[1.86,.14,1.56],'#536e71'),
  solid('cylinder',[0,.16,0],[1.73,.09,1.43],'#ead7af'),
  solid('cylinder',[0,.23,0],[1.54,.08,1.23],'#438e92'),
  solid('torus',[0,.28,0],[1.36,.039,1.05],brass,[90,0,0]),
  ...Array.from({length:8}, (_, i): Prim => {
    const cardinal = i % 2 === 0;
    const point = cutout([0,.282,0], [[0,.06],[.047,.22],[0,cardinal ? .47 : .34],[-.047,.22]], .024,
      cardinal ? '#f0d39b' : '#a1cbbc');
    return { ...point, rot:[-90,0,i*45] };
  }),
  solid('cylinder',[-.21,.32,-.03],[.23,.13,.23],'#a77f4b'),
  rod([0,0,0],[[-.21,.25,-.03],[-.08,.52,-.04],[.04,1.27,-.03],[.20,2.04,0],[.37,2.46,.02],[.53,2.45,.04],[.56,2.32,.045]],.035,'#a87c46'),
  ...billow([[-.86,-.12,.44,.02,.21],[-.79,-.055,.73,.07,.29],[-.62,.02,1.1,.09,.29],
    [-.39,.105,1.45,.08,.23],[-.08,.205,1.82,.04,.13],[.29,.32,2.30,.02,.015]],
    '#337f88','#8fc8b9'),
  ...billow([[-.06,.84,.50,-.15,.19],[.005,.70,.79,-.18,.24],[.07,.51,1.04,-.16,.17],[.12,.18,1.46,-.10,.035]],
    '#f2be92'),
  solid('cylinder',[.56,2.25,.045],[.033,.18,.033],brass),
  solid('cone',[.56,2.14,.045],[.27,.13,.27],'#38676b'),
  {...solid('sphere',[.56,1.99,.045],[.21,.25,.21],'#ffd37c'),glow:true},
  solid('cylinder',[.56,1.86,.045],[.19,.045,.19],brass),
  solid('sphere',[.56,1.81,.045],[.075,.09,.075],brass),
]);

export const harborSculptures = [whale, dial, crane, kites];
