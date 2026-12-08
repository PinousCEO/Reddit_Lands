import { DEFAULT_PALETTE, type Blueprint, type BlueprintVolume, type RoofType } from '../../src/shared/assets/blueprint';
import type { Prim } from '../../src/shared/assets/recipe';

type Design = {
  slug: string;
  name: string;
  prompt: string;
  footprint: [number, number];
  geometry: Blueprint;
  home?: boolean;
};

const frontDoor = { side: 's', style: 'arched', color: 'wood' } as const;
const frontWindows = { sides: ['s', 'e'], rows: 1, perRow: 2 } satisfies BlueprintVolume['windows'];
const roof = (type: RoofType, height: number, ridge: 'x' | 'z' = 'x'): BlueprintVolume['roof'] =>
  ({ type, height, color: 'roof', overhang: 0.07, ridge });

function part(shape: Prim['shape'], pos: Prim['pos'], size: Prim['size'], color: string, rot?: Prim['rot']): Prim {
  return { shape, pos, size, color, ...(rot ? { rot } : {}) };
}

function design(
  slug: string, name: string, prompt: string, footprint: Design['footprint'],
  colors: Partial<Blueprint['palette']>, volumes: BlueprintVolume[], finish: Pick<Blueprint, 'details' | 'props'>,
  home = false,
): Design {
  return {
    slug, name, prompt, footprint, ...(home ? { home } : {}),
    geometry: { version: 1, footprint, palette: { ...DEFAULT_PALETTE, ...colors }, volumes, ...finish },
  };
}

const brass = '#daa64d';
const ivory = '#fff1cb';
const enamel = '#39767a';

export const harborDesigns = [
  design('tideclock', 'Tideclock Exchange',
    'A turquoise clock exchange with twin towers and an enclosed copper skybridge high above a public archway.',
    [4, 3], { wall: '#82c8bc', wall2: '#f0d59d', roof: '#397f83', roof2: '#ba6f50', accent: '#dfb354' }, [
      { shape: 'box', pos: [-1.13, -0.2], size: [1.13, 1.28], height: 2.9, wall: 'wall', roof: roof('hip', 0.42),
        door: frontDoor, windows: { sides: ['w'], rows: 2, perRow: 1 }, timber: true },
      { shape: 'round', pos: [1.08, -0.22], size: [1.16, 1.16], height: 2.13, wall: 'wall', roof: roof('cone', 0.62),
        lantern: true, bands: { count: 2, color: 'trim' }, door: frontDoor },
      { shape: 'box', pos: [0, -0.22], size: [1.64, 0.68], elevation: 1.07, height: 0.68, wall: 'wall2',
        roof: { ...roof('gable', 0.28), color: 'roof2' }, windows: { sides: ['s', 'n'], rows: 1, perRow: 3 } },
    ], {
      details: [
        part('cylinder', [-1.13, 2.28, 0.49], [0.87, 0.08, 0.87], brass, [90, 0, 0]),
        part('cylinder', [-1.13, 2.28, 0.545], [0.70, 0.05, 0.70], ivory, [90, 0, 0]),
        part('box', [-1.13, 2.4, 0.58], [0.043, 0.24, 0.034], enamel),
        part('box', [-1.065, 2.31, 0.582], [0.16, 0.045, 0.036], enamel, [0, 0, 28]),
        part('sphere', [-1.13, 2.28, 0.60], [0.075, 0.075, 0.045], brass),
        part('box', [0, 1.06, -0.22], [1.75, 0.11, 0.82], '#a86c45'),
        part('box', [-0.53, 0.91, 0.06], [0.53, 0.10, 0.11], '#a86c45', [0, 0, 39]),
        part('box', [0.54, 0.91, 0.06], [0.53, 0.10, 0.11], '#a86c45', [0, 0, -39]),
      ],
      props: [{ kind: 'lantern', pos: [-1.65, 0.73] }, { kind: 'lantern', pos: [1.62, 0.69] }],
    }),
  design('nightglass', 'Nightglass Observatory',
    'A cream rotunda with an oxidized copper dome, a brass rooftop telescope and a low midnight-blue chart room.',
    [3, 3], { wall: '#efd6aa', wall2: '#788da4', roof: '#74aa9d', accent: '#b78152', trim: ivory }, [
      { shape: 'round', pos: [-0.36, -0.28], size: [1.7, 1.7], height: 1.45, wall: 'wall', roof: roof('dome', 0.76),
        bands: { color: 'trim', count: 1 }, windows: { sides: ['e', 'w'], rows: 1, perRow: 1 } },
      { shape: 'box', pos: [0.63, 0.32], size: [1.1, 1.12], height: 0.78, wall: 'wall2', roof: roof('flat', 0.12),
        door: frontDoor, windows: { sides: ['e'], rows: 1, perRow: 1 } },
    ], {
      details: [
        part('cylinder', [-0.36, 2.22, -0.28], [0.33, 0.20, 0.33], '#90654c'),
        part('sphere', [-0.36, 2.35, -0.28], [0.23, 0.22, 0.23], brass),
        part('cylinder', [-0.30, 2.42, -0.28], [0.24, 0.93, 0.24], brass, [0, 0, -54]),
        part('cylinder', [0.065, 2.685, -0.28], [0.32, 0.17, 0.32], '#835c49', [0, 0, -54]),
        part('cylinder', [0.136, 2.737, -0.28], [0.26, 0.04, 0.26], '#97dce4', [0, 0, -54]),
      ], props: [{ kind: 'aboard', pos: [1.18, 1.0], color: '#668491' }],
    }),
  design('glassfern', 'Glassfern Conservatory',
    'A sea-glass greenhouse with a pitched lantern roof, ivory ribs passing over the ridge and low beds by the entrance.',
    [3, 2], { wall: '#94c5ad', roof: '#87c7cf', roof2: '#659a8b', wood: '#507e70', trim: '#f0ebd1' }, [
      { shape: 'box', pos: [0, -0.22], size: [2.39, 1.14], height: 0.95, wall: 'wall', roof: roof('gable', 0.50),
        door: frontDoor, windows: { sides: ['e', 'w'], rows: 1, perRow: 2 } },
    ], {
      details: [
        ...[-0.89, -0.47, 0.47, 0.89].flatMap(x => [
          part('box', [x, 0.5, 0.367], [0.046, 0.91, 0.045], ivory),
          part('box', [x, 1.23, 0.083], [0.050, 0.065, 0.86], ivory, [39, 0, 0]),
          part('box', [x, 1.23, -0.523], [0.050, 0.065, 0.86], ivory, [-39, 0, 0]),
        ]),
        part('box', [0, 1.51, -0.22], [2.52, 0.06, 0.065], ivory),
      ],
      props: [{ kind: 'planter', pos: [-0.91, 0.69] }, { kind: 'planter', pos: [0.91, 0.69] }],
    }),
  design('sailcloth', 'Three Pennants Atelier',
    'A saffron sailcloth atelier. Three cut cloth pennants fly from a timber yardarm above its red tiled workshop.',
    [3, 2], { wall: '#e9c68d', roof: '#bf6f54', accent: '#6f9fad', wood: '#946746' }, [
      { shape: 'box', pos: [-0.39, -0.15], size: [1.72, 1.12], height: 1.09, wall: 'wall', roof: roof('gable', 0.42),
        timber: true, door: frontDoor, awning: { side: 's', colorA: 'accent', colorB: 'trim' } },
    ], {
      details: [
        part('cylinder', [0.83, 1.07, -0.04], [0.085, 2.14, 0.085], '#8a6347'),
        part('box', [0.47, 1.99, -0.04], [1.31, 0.065, 0.067], '#916d54'),
        ...['#dc8e67', ivory, '#7eaaa9'].map((color, i): Prim => ({
          shape: 'extrude', color, pos: [0.05 + i * 0.35, 1.66, -0.03], size: [0.29, 0.35, 0.035],
          points: [[-0.145, 0.32], [0.145, 0.32], [0.19, 0.07], [0.06, 0]], sway: true,
        })),
      ],
      props: [{ kind: 'barrel', pos: [1.11, 0.31] }, { kind: 'crate', pos: [0.96, 0.77] }],
    }),
  design('ribbonbaths', 'Ribbon Baths',
    'A striped coral and ivory bathing pavilion flanked by two domed changing towers, each with a seaside band of blue.',
    [3, 2], { wall: '#f3dbbf', wall2: '#f2d2bb', roof: '#93bfc0', roof2: '#ce8169', accent: '#cc7968', trim: ivory }, [
      { shape: 'box', pos: [0, -0.1], size: [1.14, 1.15], height: 0.88, wall: 'wall', roof: roof('hip', 0.32),
        awning: { side: 's', colorA: 'accent', colorB: 'trim' }, door: frontDoor },
      ...[-0.86, 0.86].map((x): BlueprintVolume => ({
        shape: 'round', pos: [x, -0.16], size: [0.83, 0.83], height: 1.37, wall: 'wall2', roof: roof('dome', 0.44),
        bands: { color: 'accent', count: 3 }, windows: { sides: ['s'], rows: 1, perRow: 1 },
      })),
    ], { props: [{ kind: 'planter', pos: [-0.92, 0.53] }, { kind: 'planter', pos: [0.92, 0.53] }] }),
  design('emberware', 'Emberware Pottery',
    'A working pottery with a bottle-shaped brick kiln, iron hoops, a warm firing mouth and a low blue work shed.',
    [3, 2], { wall: '#a9b9bd', wall2: '#c07d66', roof: '#636f78', accent: '#ce8c6c' }, [
      { shape: 'box', pos: [-0.59, -0.19], size: [1.36, 1.16], height: 0.86, wall: 'wall', roof: roof('gable', 0.40),
        door: frontDoor, timber: true, windows: { sides: ['w'], rows: 1, perRow: 1 } },
      { shape: 'round', pos: [0.70, -0.11], size: [1.0, 1.0], height: 0.69, wall: 'wall2',
        bands: { color: 'roof', count: 1 }, roof: { ...roof('dome', 0.51), color: 'wall2' } },
    ], {
      details: [
        { shape: 'lathe', pos: [0.70, 0.98, -0.11], size: [0.67, 1.18, 0.67], color: '#ac725f',
          points: [[0.33, 0], [0.295, 0.20], [0.16, 0.56], [0.14, 0.96], [0.19, 1.02], [0.19, 1.10]] },
        part('cylinder', [0.70, 2.088, -0.11], [0.27, 0.04, 0.27], '#655950'),
        part('sphere', [0.70, 0.28, 0.39], [0.44, 0.38, 0.12], '#6c4e4b'),
        { ...part('sphere', [0.70, 0.23, 0.45], [0.28, 0.20, 0.07], '#ffbb64'), glow: true },
      ], props: [{ kind: 'pot', pos: [-0.98, 0.72] }, { kind: 'bucket', pos: [0.04, 0.71] }],
    }),
  design('folioarcade', 'Folio Arcade',
    'A burgundy arcade bookshop with a shaded open colonnade and a monumental open book on the roof.',
    [3, 2], { wall: '#bc7b7d', roof: '#795a70', wall2: '#e9caaa', accent: '#9a586a', trim: ivory }, [
      { shape: 'box', pos: [0, -0.31], size: [2.36, 0.98], height: 1.0, wall: 'wall', roof: roof('flat', 0.16),
        door: frontDoor, windows: frontWindows },
    ], {
      details: [
        part('box', [0, 0.84, 0.56], [2.50, 0.12, 0.79], '#814e61'),
        ...[-1.10, -0.55, 0.55, 1.10].map(x => part('cylinder', [x, 0.41, 0.82], [0.085, 0.81, 0.085], ivory)),
        part('box', [0, 1.25, -0.29], [0.29, 0.26, 0.44], '#9b7453'),
        ...[-1, 1].flatMap(side => [
          part('box', [side * 0.37, 1.48, -0.29], [0.82, 0.12, 0.77], '#71445d', [0, 0, side * 16]),
          part('box', [side * 0.37, 1.56, -0.29], [0.76, 0.08, 0.66], '#f4d9a7', [0, 0, side * 16]),
          part('box', [side * 0.37, 1.61, -0.29], [0.73, 0.035, 0.63], ivory, [0, 0, side * 16]),
        ]),
      ],
    }),
  design('tinsmithloft', 'Tinsmith Loft',
    'A tall narrow blue townhome with white sash windows, a yellow dormer and a single brick chimney.',
    [2, 2], { wall: '#83abba', wall2: '#dba960', roof: '#566b7c', accent: '#dba960', wood: '#88705e' }, [
      { shape: 'box', pos: [-0.09, -0.12], size: [1.29, 1.26], height: 1.67, wall: 'wall', roof: roof('gable', 0.59, 'z'),
        door: frontDoor, windows: { ...frontWindows, rows: 2 }, chimney: true },
      { shape: 'box', pos: [0.43, 0.06], size: [0.43, 0.47], elevation: 1.65, height: 0.32, wall: 'wall2', roof: roof('gable', 0.23),
        windows: { sides: ['e'], rows: 1, perRow: 1 } },
    ], { props: [{ kind: 'barrel', pos: [0.73, 0.65] }] }, true),
  design('netmender', 'Netmender Cottage',
    'A rose-colored workers cottage with sea-green shutters, a low porch and a wooden net-drying rack.',
    [2, 2], { wall: '#e2a797', roof: '#9f7468', wood: '#906c59', accent: '#76a99d' }, [
      { shape: 'box', pos: [-0.13, -0.32], size: [1.40, 0.97], height: 0.84, wall: 'wall', roof: roof('hip', 0.42),
        door: frontDoor, windows: { sides: ['e', 'w'], rows: 1, perRow: 1, shutters: true } },
    ], {
      details: [
        part('box', [-0.21, 0.74, 0.47], [1.37, 0.10, 0.63], '#9bb7a3', [8, 0, 0]),
        ...[-0.78, 0.36].map(x => part('box', [x, 0.37, 0.69], [0.065, 0.71, 0.065], '#9b755a')),
        ...[-0.55, 0.42].map(z => part('box', [0.78, 0.49, z], [0.06, 0.98, 0.06], '#8e7358')),
        part('box', [0.78, 0.91, -0.07], [0.07, 0.055, 1.04], '#a18361'),
        ...[-0.40, -0.14, 0.12].map(z => part('box', [0.78, 0.73, z], [0.04, 0.35, 0.15], '#76a69d', [8, 0, 0])),
      ],
    }, true),
  design('beehivehouse', 'Honey Lantern House',
    'A compact buttery-yellow round home, with a tall terracotta beehive cap and a mint entry lean-to.',
    [2, 2], { wall: '#edc67a', wall2: '#9ebcad', roof: '#c47754', wood: '#8a6754', accent: '#cf9f63' }, [
      { shape: 'round', pos: [-0.20, -0.22], size: [1.25, 1.25], height: 1.14, wall: 'wall', roof: roof('cone', 0.80),
        bands: { color: 'trim', count: 1 }, windows: { sides: ['s', 'w', 'e'], rows: 1, perRow: 1 } },
      { shape: 'box', pos: [0.39, 0.27], size: [0.67, 0.67], height: 0.63, wall: 'wall2', roof: roof('hip', 0.24),
        door: frontDoor },
    ], { props: [{ kind: 'pot', pos: [-0.55, 0.68] }] }, true),
];
