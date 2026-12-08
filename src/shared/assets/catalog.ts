import { DEFAULT_PALETTE, sanitizeBlueprint, type Blueprint } from './blueprint';
import type { ShapeRecipe } from './recipe';
import type { MarineDesign } from './marine';

export type AssetCategory = 'building' | 'nature' | 'decor' | 'landmark' | 'infrastructure';

/** Props are hand-authored procedural models in the client's prop kit. */
export type PropKind =
  | 'tree_round'
  | 'tree_blossom'
  | 'tree_pine'
  | 'bush'
  | 'rock'
  | 'bench'
  | 'lamp'
  | 'fence'
  | 'well'
  | 'stall'
  | 'table_set'
  | 'pier'
  | 'boat'
  | 'fountain'
  | 'signpost'
  | 'crates'
  | 'photo_frame';

export type AssetDef = {
  id: string;
  name: string;
  category: AssetCategory;
  /** Tiles occupied (x, z) at scale 1. */
  footprint: [number, number];
  /** Also fit rendered overhangs, fixtures and turned details inside these tiles. */
  fitModelToFootprint?: true;
  /** Size recorded on the issuing Studio order, or null when the generator chose the lot. */
  requestedFootprint?: [number, number] | null;
  /** Purchase cost in Coins. 0 = free starter asset. */
  cost: number;
  /** Edition that priced a generated building, and its physical operating format. */
  benchmarkVersion?: number;
  vending?: boolean;
  /** Allowed uniform scale range for the editor. */
  scaleRange: [number, number];
  /** True if residents can walk through the footprint (flowers, lamps...). */
  walkable: boolean;
  /** May sit on sea tiles (piers, boats). */
  onWater?: boolean;
  coastalUse?: 'fishery' | 'lodging' | 'sculpture';
  blueprint?: Blueprint;
  prop?: PropKind;
  /** Free-form player-made shape (see recipe.ts). */
  recipe?: ShapeRecipe;
  /** Profile, deck arrangement and livery of a generated ship or passenger pier. */
  marine?: MarineDesign;
  /** Set on player-made assets. */
  creatorId?: string;
  creatorName?: string;
  /** Source design when its creator claimed a free Studio correction. */
  correctedFrom?: string;
  /** Source of a separate edition fitted to its original Studio order. */
  fittedFrom?: string;
  /** Recorded only when the visual reviewer approved the final geometry before issue. */
  visualReview?: { model: string };
  /** What the creator asked for ("a potato stand"). Used to open its business without asking again. */
  prompt?: string;
  /** What it does for the shops around it (see economy/amenity.ts). Proposed by the generator, from a fixed list. */
  amenity?: 'seating' | 'advert' | 'light' | 'greenery' | 'water' | 'art' | 'play' | 'none';
  /** A home, school or other place people live around: it brings residents instead of selling (see assets/purpose.ts). */
  community?: 'housing' | 'school' | 'health' | 'civic';
  /** Reported and covered up: what is shown is a neutral stand-in (see the server's moderationService). */
  hidden?: boolean;
};

const bp = (raw: unknown): Blueprint => sanitizeBlueprint(raw);

const BUILDINGS: AssetDef[] = [
  {
    id: 'builtin:cottage',
    name: 'Cottage',
    category: 'building',
    footprint: [2, 2],
    cost: 1200,
    scaleRange: [0.9, 1.15],
    walkable: false,
    blueprint: bp({
      footprint: [2, 2],
      palette: { ...DEFAULT_PALETTE },
      volumes: [
        {
          shape: 'box',
          pos: [0, 0],
          size: [1.55, 1.3],
          height: 0.95,
          wall: 'wall',
          roof: { type: 'gable', height: 0.85, overhang: 0.2, color: 'roof', ridge: 'x' },
          door: { side: 's', style: 'arched', color: 'wood' },
          windows: { sides: ['s', 'e', 'w'], rows: 1, perRow: 2, shutters: true, flowerBox: true },
          chimney: true,
          timber: true,
        },
      ],
    }),
  },
  {
    id: 'builtin:cafe',
    name: 'Seaside Cafe',
    category: 'building',
    footprint: [3, 2],
    cost: 2600,
    scaleRange: [0.9, 1.15],
    walkable: false,
    blueprint: bp({
      footprint: [3, 2],
      palette: { ...DEFAULT_PALETTE, wall: '#cfe6dc', roof: '#e8a5a0', roof2: '#cf837f', accent: '#f0a9a4', wall2: '#f6ecd6' },
      volumes: [
        {
          shape: 'box',
          pos: [-0.25, 0],
          size: [2.1, 1.45],
          height: 1.05,
          wall: 'wall',
          roof: { type: 'hip', height: 0.7, overhang: 0.2, color: 'roof' },
          door: { side: 's', style: 'square', color: 'wood' },
          windows: { sides: ['s', 'w'], rows: 1, perRow: 2, flowerBox: true },
          awning: { side: 's', colorA: 'accent', colorB: 'trim' },
          sign: { side: 's', color: 'accent' },
        },
        {
          shape: 'round',
          pos: [1.0, 0.05],
          size: [0.95, 0.95],
          height: 1.5,
          wall: 'wall2',
          roof: { type: 'cone', height: 0.9, overhang: 0.14, color: 'roof2' },
          windows: { sides: ['s', 'e'], rows: 2, perRow: 1 },
        },
      ],
    }),
  },
  {
    id: 'builtin:bakery',
    name: 'Bakery',
    category: 'building',
    footprint: [3, 2],
    cost: 2400,
    scaleRange: [0.9, 1.15],
    walkable: false,
    blueprint: bp({
      footprint: [3, 2],
      palette: { ...DEFAULT_PALETTE, wall: '#f6dfc4', roof: '#8fb0a8', roof2: '#6f958c', accent: '#e9b96a' },
      volumes: [
        {
          shape: 'box',
          pos: [-0.45, 0.05],
          size: [1.7, 1.4],
          height: 1.0,
          wall: 'wall',
          roof: { type: 'gable', height: 0.8, overhang: 0.2, color: 'roof', ridge: 'z' },
          door: { side: 's', style: 'arched', color: 'wood' },
          windows: { sides: ['s', 'w'], rows: 1, perRow: 1, shutters: true },
          awning: { side: 's', colorA: 'accent', colorB: 'trim' },
          chimney: true,
        },
        {
          shape: 'box',
          pos: [0.85, -0.1],
          size: [1.1, 1.1],
          height: 0.75,
          wall: 'wall2',
          roof: { type: 'gable', height: 0.55, overhang: 0.16, color: 'roof2', ridge: 'x' },
          windows: { sides: ['s', 'e'], rows: 1, perRow: 1, flowerBox: true },
          timber: true,
        },
      ],
    }),
  },
  {
    id: 'builtin:townhouse',
    name: 'Townhouse',
    category: 'building',
    footprint: [2, 2],
    cost: 3200,
    scaleRange: [0.9, 1.15],
    walkable: false,
    blueprint: bp({
      footprint: [2, 2],
      palette: { ...DEFAULT_PALETTE, wall: '#f2d3c6', roof: '#7f93b8', roof2: '#677aa0', accent: '#f1c27d' },
      volumes: [
        {
          shape: 'box',
          pos: [0, 0],
          size: [1.35, 1.25],
          height: 1.9,
          wall: 'wall',
          roof: { type: 'gable', height: 0.95, overhang: 0.18, color: 'roof', ridge: 'z' },
          door: { side: 's', style: 'arched', color: 'wood' },
          windows: { sides: ['s', 'e', 'w'], rows: 2, perRow: 2, shutters: true, flowerBox: true },
          chimney: true,
          timber: true,
        },
      ],
    }),
  },
  {
    id: 'builtin:lighthouse',
    name: 'Lighthouse',
    category: 'landmark',
    footprint: [2, 2],
    cost: 9000,
    scaleRange: [0.9, 1.3],
    walkable: false,
    blueprint: bp({
      footprint: [2, 2],
      palette: { ...DEFAULT_PALETTE, wall: '#fbf3e4', accent: '#e58f7e', roof: '#d9705e', roof2: '#b9574a' },
      volumes: [
        {
          shape: 'round',
          pos: [0, 0],
          size: [1.25, 1.25],
          height: 3.3,
          taper: 0.38,
          wall: 'wall',
          roof: { type: 'cone', height: 0.6, overhang: 0.1, color: 'roof' },
          door: { side: 's', style: 'arched', color: 'wood' },
          windows: { sides: ['s', 'e'], rows: 3, perRow: 1 },
          bands: { color: 'accent', count: 2 },
          lantern: true,
        },
        {
          shape: 'box',
          pos: [-0.55, 0.35],
          size: [0.8, 0.75],
          height: 0.6,
          wall: 'wall',
          roof: { type: 'gable', height: 0.4, overhang: 0.12, color: 'roof2', ridge: 'x' },
          windows: { sides: ['s'], rows: 1, perRow: 1 },
        },
      ],
    }),
  },
];

const prop = (
  id: PropKind,
  name: string,
  category: AssetCategory,
  footprint: [number, number],
  cost: number,
  walkable: boolean,
  scaleRange: [number, number] = [0.8, 1.25],
  onWater = false
): AssetDef => ({ id: `builtin:${id}`, name, category, footprint, cost, scaleRange, walkable, onWater, prop: id });

const PROPS: AssetDef[] = [
  prop('tree_round', 'Round Tree', 'nature', [1, 1], 0, false, [0.7, 1.5]),
  prop('tree_blossom', 'Blossom Tree', 'nature', [1, 1], 150, false, [0.7, 1.5]),
  prop('tree_pine', 'Pine', 'nature', [1, 1], 0, false, [0.7, 1.5]),
  prop('bush', 'Bush', 'nature', [1, 1], 0, true, [0.7, 1.4]),
  prop('rock', 'Rock', 'nature', [1, 1], 0, false, [0.6, 1.8]),
  prop('bench', 'Bench', 'decor', [1, 1], 100, false),
  prop('lamp', 'Street Lamp', 'decor', [1, 1], 120, true),
  prop('fence', 'Fence', 'decor', [1, 1], 40, false),
  prop('well', 'Well', 'decor', [1, 1], 400, false),
  prop('stall', 'Market Stall', 'building', [2, 1], 800, false),
  prop('table_set', 'Table & Chairs', 'decor', [1, 1], 250, false),
  prop('pier', 'Wooden Pier', 'infrastructure', [1, 4], 900, true, [1, 1], true),
  prop('boat', 'Rowboat', 'decor', [1, 2], 600, false, [0.8, 1.2], true),
  prop('fountain', 'Fountain', 'landmark', [2, 2], 3500, false, [0.9, 1.3]),
  prop('signpost', 'Signpost', 'decor', [1, 1], 60, true),
  prop('crates', 'Crates & Barrels', 'decor', [1, 1], 80, false),
  // Shows one of its owner's postcards (see world/postcards.ts and the server's harbor routes).
  prop('photo_frame', 'Photo Frame', 'decor', [1, 1], 150, false, [0.8, 1.3]),
];

export const BUILTIN_ASSETS: readonly AssetDef[] = [...BUILDINGS, ...PROPS];

const BY_ID = new Map(BUILTIN_ASSETS.map((a) => [a.id, a]));

/** Player-made assets known to this process (filled from storage / API responses). */
const CUSTOM = new Map<string, AssetDef>();

export const isBuiltinAsset = (id: string): boolean => BY_ID.has(id);

/** Makes player-made assets resolvable by getBuiltinAsset. Built-in ids cannot be overridden. */
export const registerAssets = (defs: readonly AssetDef[]): void => {
  for (const def of defs) if (!BY_ID.has(def.id)) CUSTOM.set(def.id, def);
};

/**
 * What stops a walk. Walls do: a building or a landmark has to be gone around, and a row of them
 * can cut ground off. A tree, a bench or a sign is stepped past, so decorating a shop front never
 * closes its door. The sea is handled by the terrain.
 */
export const blocksWalking = (asset: AssetDef): boolean =>
  !asset.walkable && !asset.onWater && (asset.category === 'building' || asset.category === 'landmark');

/** Resolves any known asset: built-in catalog first, then registered player-made ones. */
export const getBuiltinAsset = (id: string): AssetDef | undefined => BY_ID.get(id) ?? CUSTOM.get(id);
