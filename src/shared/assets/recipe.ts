/**
 * Shape Recipe — a free-form object described as a handful of soft primitives.
 * It is the second "generated asset" format next to Blueprint:
 *   Blueprint   -> buildings (walls, roofs, doors, windows)
 *   ShapeRecipe -> everything else: trees, plants, decorations, statues, landmarks
 *
 * Like blueprints, recipes are data, rendered by our own kit with the shared
 * material, so anything a player (or an LLM) invents stays in the art style.
 * Recipes are untrusted input: always pass them through sanitizeRecipe().
 */

import { pastelize } from './blueprint';
import { MESH_LIMITS, readMesh, type IndexedMesh } from './mesh';

export const RECIPE_VERSION = 1;

export type PrimShape = 'box' | 'cylinder' | 'sphere' | 'cone' | 'torus' | 'blob' | 'lathe' | 'extrude' | 'tube' | 'mesh';
/** The plain solids. */
export const PRIM_SHAPES: readonly PrimShape[] = ['box', 'cylinder', 'sphere', 'cone', 'torus', 'blob'];
/**
 * Shapes drawn from a curve, for everything the plain solids cannot say:
 *  - lathe: a side profile spun round the vertical axis (vase, bell, dome, urn, mushroom, tower top, bottle)
 *  - extrude: a flat outline given thickness (arch, star, heart, gear, signboard, standing wheel, gable)
 *  - tube: a round rod along a path (railing, vine, tail, handle, hoop, rope, rail)
 */
export const CURVE_SHAPES: readonly PrimShape[] = ['lathe', 'extrude', 'tube'];
export const ALL_SHAPES: readonly PrimShape[] = [...PRIM_SHAPES, ...CURVE_SHAPES, 'mesh'];
export const MAX_CURVE_POINTS = 14;

export type Prim = {
  shape: PrimShape;
  /** Center, in tiles. x east, y up (0 = ground), z south. */
  pos: [number, number, number];
  /** Full extents along x, y, z in tiles. */
  size: [number, number, number];
  /** Rotation in degrees around x, y, z. */
  rot?: [number, number, number];
  color: string;
  /** Emissive (lamps, crystals, lanterns). */
  glow?: boolean;
  /** Sways in the wind (foliage, flags). */
  sway?: boolean;
  /**
   * For lathe, extrude and tube, measured from `pos` (which is then the base point, not the center):
   *  lathe [radius, height] pairs from bottom to top; extrude [x, y] outline corners in order; tube [x, y, z] points along the path.
   */
  points?: number[][];
  /** Tube thickness (radius), in tiles. */
  radius?: number;
} & Partial<IndexedMesh>;

export const FIGURE_POSES = ['stand', 'wave', 'point', 'hips'] as const;
export const FIGURE_HATS = ['none', 'top', 'crown', 'helmet', 'cap'] as const;
export const FIGURE_HOLDS = ['none', 'cane', 'sword', 'book', 'flag', 'torch'] as const;
/** A person, modelled by hand in the kit: the recipe only says who they are. */
export type Figure = {
  /** Where the feet stand (y = the top of whatever they stand on). */
  pos: [number, number, number];
  /** Sole to crown, in tiles. */
  height: number;
  /** Degrees about the vertical; 0 faces south (the front). */
  facing?: number;
  pose: (typeof FIGURE_POSES)[number];
  hat: (typeof FIGURE_HATS)[number];
  hold: (typeof FIGURE_HOLDS)[number];
  cloak?: boolean;
  /** Stone or bronze: the whole figure is this colour. */
  color: string;
  /** Hat band, held object, small trim. */
  accent?: string;
};
export const MAX_FIGURES = 3;

export const CREATURE_KINDS = ['cat', 'dog', 'horse', 'cow', 'sheep', 'pig', 'elephant', 'bear', 'rabbit', 'bird', 'fish', 'dragon'] as const;
export type CreatureKind = (typeof CREATURE_KINDS)[number];
export const CREATURE_POSES = ['stand', 'sit'] as const;
/** An animal, modelled by hand in the kit: the recipe says which, how big and what colour. */
export type Creature = {
  kind: CreatureKind;
  /** Where it stands (y = the top of whatever it stands on). */
  pos: [number, number, number];
  /** Body length in tiles, chest to rump (a cat 0.4, a horse 1.1, an elephant 1.6). */
  size: number;
  /** Degrees about the vertical; 0 faces south (the front). */
  facing?: number;
  pose: (typeof CREATURE_POSES)[number];
  color: string;
  /** Beak, fins, wings, muzzle. */
  accent?: string;
};
export const MAX_CREATURES = 5;

export const SETPIECE_KINDS = ['ferris_wheel', 'lighthouse', 'windmill', 'carousel'] as const;
export type SetPieceKind = (typeof SETPIECE_KINDS)[number];
/** A big structure modelled by hand in the kit: the recipe says which, how tall and in which colours. */
export type SetPiece = {
  kind: SetPieceKind;
  /** Where it stands (y = the top of whatever it stands on). */
  pos: [number, number, number];
  /** Full height in tiles (a ferris wheel 3 to 4, a lighthouse 3 to 4.5, a windmill 2.5 to 3.5, a carousel 1.6 to 2.2). */
  size: number;
  /** Degrees about the vertical; 0 faces south (the front). */
  facing?: number;
  color: string;
  accent?: string;
};
export const MAX_SETPIECES = 2;

export type ShapeRecipe = {
  version: number;
  /** Tiles occupied on the ground. */
  footprint: [number, number];
  parts: Prim[];
  /** People standing on it (statues). */
  figures?: Figure[];
  /** Animals standing on it. */
  creatures?: Creature[];
  /** Big hand-modelled structures (a ferris wheel, a lighthouse...). */
  setpieces?: SetPiece[];
};

export const RECIPE_LIMITS = {
  // The same for every kind of design (see MAX_DESIGN_SIDE in custom.ts).
  maxFootprint: 12,
  maxParts: 36,
  maxHeight: 5,
  minSize: 0.03,
} as const;

const num = (v: unknown, lo: number, hi: number, fallback: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.min(hi, Math.max(lo, n));
};

const sanitizePrim = (raw: unknown, fw: number, fd: number): Prim | null => {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.shape !== 'string' || !(ALL_SHAPES as readonly string[]).includes(p.shape)) return null;
  if ((CURVE_SHAPES as readonly string[]).includes(p.shape)) return sanitizeCurve(p, fw, fd);
  const sizeIn = Array.isArray(p.size) ? p.size : [];
  const posIn = Array.isArray(p.pos) ? p.pos : [];
  const rotIn = Array.isArray(p.rot) ? p.rot : [];
  const sx = num(sizeIn[0], RECIPE_LIMITS.minSize, fw, 0.4);
  const sy = num(sizeIn[1], RECIPE_LIMITS.minSize, RECIPE_LIMITS.maxHeight, 0.4);
  const sz = num(sizeIn[2], RECIPE_LIMITS.minSize, fd, 0.4);
  // Centers stay inside the footprint and between the ground and the height cap.
  const out: Prim = {
    shape: p.shape as PrimShape,
    pos: [num(posIn[0], -fw / 2, fw / 2, 0), num(posIn[1], 0, RECIPE_LIMITS.maxHeight, sy / 2), num(posIn[2], -fd / 2, fd / 2, 0)],
    size: [sx, sy, sz],
    color: typeof p.color === 'string' ? pastelize(p.color) : '#d9c7a0',
  };
  if (rotIn.length === 3) out.rot = [num(rotIn[0], -180, 180, 0), num(rotIn[1], -180, 180, 0), num(rotIn[2], -180, 180, 0)];
  if (p.glow === true) out.glow = true;
  if (p.sway === true) out.sway = true;
  if (p.shape === 'mesh') {
    const mesh = readMesh(p);
    if (!mesh) return null;
    Object.assign(out, mesh);
  }
  return out;
};

/**
 * A curve-drawn part. Its points are clamped to the footprint and the height
 * cap; `size` is filled in as its bounding box so that everything that reasons
 * about parts (height, cost, keeping props out of walls) treats it like any other.
 */
const sanitizeCurve = (p: Record<string, unknown>, fw: number, fd: number): Prim | null => {
  const shape = p.shape as PrimShape;
  const dims = shape === 'tube' ? 3 : 2;
  const raw = (Array.isArray(p.points) ? p.points : []).slice(0, MAX_CURVE_POINTS);
  const H = RECIPE_LIMITS.maxHeight;
  const half = Math.max(fw, fd) / 2;
  const points: number[][] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < dims) continue;
    const q = item.slice(0, dims).map((n) => (typeof n === 'number' && Number.isFinite(n) ? n : 0));
    if (shape === 'lathe') points.push([num(q[0], 0, half, 0.2), num(q[1], 0, H, 0)]);
    else if (shape === 'extrude') points.push([num(q[0], -fw, fw, 0), num(q[1], 0, H, 0)]);
    else points.push([num(q[0], -fw, fw, 0), num(q[1], -H, H, 0), num(q[2], -fd, fd, 0)]);
  }
  if (points.length < (shape === 'extrude' ? 3 : 2)) return null;
  // A profile must rise: sort lathe points by height so a careless order cannot fold the surface.
  if (shape === 'lathe') points.sort((a, b) => a[1] - b[1]);
  const posIn = Array.isArray(p.pos) ? p.pos : [];
  const rotIn = Array.isArray(p.rot) ? p.rot : [];
  const sizeIn = Array.isArray(p.size) ? p.size : [];
  const radius = num(p.radius, 0.012, 0.3, 0.04);
  const xs = points.map((q) => q[0]);
  const ys = points.map((q) => q[1]);
  const top = Math.max(...ys) + (shape === 'tube' ? radius : 0);
  const depth = shape === 'extrude' ? num(sizeIn[2], RECIPE_LIMITS.minSize, fd, 0.12) : 0;
  const size: [number, number, number] =
    shape === 'lathe'
      ? [Math.max(0.03, Math.max(...xs) * 2), Math.max(0.03, top * 2), Math.max(0.03, Math.max(...xs) * 2)]
      : shape === 'extrude'
        ? [Math.max(0.03, Math.max(...xs) - Math.min(...xs)), Math.max(0.03, top * 2), depth]
        : [Math.max(0.03, Math.max(...xs) - Math.min(...xs) + radius * 2), Math.max(0.03, top * 2), Math.max(0.03, Math.max(...points.map((q) => q[2])) - Math.min(...points.map((q) => q[2])) + radius * 2)];
  const out: Prim = {
    shape,
    pos: [num(posIn[0], -fw / 2, fw / 2, 0), num(posIn[1], 0, H, 0), num(posIn[2], -fd / 2, fd / 2, 0)],
    size,
    color: typeof p.color === 'string' ? pastelize(p.color) : '#d9c7a0',
    points: points.map((q) => q.map((n) => Math.round(n * 1000) / 1000)),
  };
  if (shape === 'tube') out.radius = radius;
  if (rotIn.length === 3) out.rot = [num(rotIn[0], -180, 180, 0), num(rotIn[1], -180, 180, 0), num(rotIn[2], -180, 180, 0)];
  if (p.glow === true) out.glow = true;
  if (p.sway === true) out.sway = true;
  return out;
};

/** Sanitizes a list of parts for a given footprint (also used for the detail props of buildings). */
export const sanitizeParts = (raw: unknown, fw: number, fd: number, max: number, requireGeometry = false): Prim[] => {
  const parts: Prim[] = [];
  let meshes = 0;
  for (const item of Array.isArray(raw) ? raw.slice(0, max) : []) {
    const part = sanitizePrim(item, fw, fd);
    if (item?.shape === 'mesh' && (!part || ++meshes > MESH_LIMITS.parts)) {
      if (requireGeometry) throw new Error('Generated mesh has invalid geometry or exceeds the mesh budget');
      continue;
    }
    if (part) parts.push(part);
  }
  return parts;
};

/** Clamps every field and drops anything unknown. Never throws; a hopeless input becomes a small stone. */
export const sanitizeRecipe = (raw: unknown, requireGeometry = false): ShapeRecipe => {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const fp = Array.isArray(src.footprint) ? src.footprint : [];
  const fw = Math.round(num(fp[0], 1, RECIPE_LIMITS.maxFootprint, 1));
  const fd = Math.round(num(fp[1], 1, RECIPE_LIMITS.maxFootprint, 1));
  const parts = sanitizeParts(src.parts, fw, fd, RECIPE_LIMITS.maxParts, requireGeometry);
  const figures: Figure[] = [];
  for (const item of Array.isArray(src.figures) ? src.figures.slice(0, MAX_FIGURES) : []) {
    const f = item as Record<string, unknown> | null;
    if (!f || typeof f !== 'object') continue;
    const p = Array.isArray(f.pos) ? f.pos : [];
    const pickOf = <T extends string>(v: unknown, list: readonly T[]): T => ((list as readonly unknown[]).includes(v) ? (v as T) : list[0]);
    const fig: Figure = {
      pos: [num(p[0], -fw / 2, fw / 2, 0), num(p[1], 0, RECIPE_LIMITS.maxHeight - 0.6, 0), num(p[2], -fd / 2, fd / 2, 0)],
      height: num(f.height, 0.5, 3.2, 1.4),
      pose: pickOf(f.pose, FIGURE_POSES),
      hat: pickOf(f.hat, FIGURE_HATS),
      hold: pickOf(f.hold, FIGURE_HOLDS),
      color: typeof f.color === 'string' ? pastelize(f.color) : '#a3b0a9',
    };
    if (typeof f.facing === 'number' && Number.isFinite(f.facing)) fig.facing = num(f.facing, -180, 180, 0);
    if (f.cloak === true) fig.cloak = true;
    if (typeof f.accent === 'string') fig.accent = pastelize(f.accent);
    figures.push(fig);
  }
  const creatures: Creature[] = [];
  for (const item of Array.isArray(src.creatures) ? src.creatures.slice(0, MAX_CREATURES) : []) {
    const c = item as Record<string, unknown> | null;
    if (!c || typeof c !== 'object' || !(CREATURE_KINDS as readonly unknown[]).includes(c.kind)) continue;
    const p = Array.isArray(c.pos) ? c.pos : [];
    const one: Creature = {
      kind: c.kind as CreatureKind,
      pos: [num(p[0], -fw / 2, fw / 2, 0), num(p[1], 0, RECIPE_LIMITS.maxHeight - 0.6, 0), num(p[2], -fd / 2, fd / 2, 0)],
      size: num(c.size, 0.2, 2.2, 0.6),
      pose: c.pose === 'sit' ? 'sit' : 'stand',
      color: typeof c.color === 'string' ? pastelize(c.color) : '#c9b79a',
    };
    if (typeof c.facing === 'number' && Number.isFinite(c.facing)) one.facing = num(c.facing, -180, 180, 0);
    if (typeof c.accent === 'string') one.accent = pastelize(c.accent);
    creatures.push(one);
  }
  const setpieces: SetPiece[] = [];
  for (const item of Array.isArray(src.setpieces) ? src.setpieces.slice(0, MAX_SETPIECES) : []) {
    const c = item as Record<string, unknown> | null;
    if (!c || typeof c !== 'object' || !(SETPIECE_KINDS as readonly unknown[]).includes(c.kind)) continue;
    const p = Array.isArray(c.pos) ? c.pos : [];
    const y = num(p[1], 0, RECIPE_LIMITS.maxHeight - 1, 0);
    const one: SetPiece = {
      kind: c.kind as SetPieceKind,
      pos: [num(p[0], -fw / 2, fw / 2, 0), y, num(p[2], -fd / 2, fd / 2, 0)],
      // Never taller than the tallest thing allowed, nor wider than its lot (a wheel is about as wide as it is tall).
      size: Math.min(num(c.size, 0.8, RECIPE_LIMITS.maxHeight, 3), RECIPE_LIMITS.maxHeight - y, c.kind === 'ferris_wheel' || c.kind === 'carousel' ? Math.max(1, fw) * 1.15 : RECIPE_LIMITS.maxHeight),
      color: typeof c.color === 'string' ? pastelize(c.color) : '#f4efe6',
    };
    if (typeof c.facing === 'number' && Number.isFinite(c.facing)) one.facing = num(c.facing, -180, 180, 0);
    if (typeof c.accent === 'string') one.accent = pastelize(c.accent);
    setpieces.push(one);
  }
  if (parts.length === 0 && figures.length === 0 && creatures.length === 0 && setpieces.length === 0) {
    if (requireGeometry) throw new Error('Generated recipe contained no usable objects');
    parts.push({ shape: 'blob', pos: [0, 0.14, 0], size: [0.5, 0.3, 0.45], color: '#b8b3aa' });
  }
  return { version: RECIPE_VERSION, footprint: [fw, fd], parts, ...(figures.length > 0 ? { figures } : {}), ...(creatures.length > 0 ? { creatures } : {}), ...(setpieces.length > 0 ? { setpieces } : {}) };
};

/**
 * Shrinks the footprint to the ground the model really stands on, and centres
 * the model on it. A sign two tiles wide and a hand deep asked for on a 2 x 2
 * lot takes 2 x 1, not four tiles. Never grows a footprint.
 */
export const fitFootprint = (r: ShapeRecipe): ShapeRecipe => {
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  const take = (x: number, z: number, hx: number, hz: number): void => {
    x0 = Math.min(x0, x - hx);
    x1 = Math.max(x1, x + hx);
    z0 = Math.min(z0, z - hz);
    z1 = Math.max(z1, z + hz);
  };
  for (const p of r.parts) {
    // A turned part covers a rotated box; its widest half-extent is safe for both ground axes.
    const turned = !!p.rot && (Math.abs(p.rot[0]) > 1 || Math.abs(p.rot[1]) > 1 || Math.abs(p.rot[2]) > 1);
    const hx = turned ? Math.max(p.size[0], p.size[1], p.size[2]) / 2 : p.size[0] / 2;
    const hz = turned ? Math.max(p.size[0], p.size[1], p.size[2]) / 2 : p.size[2] / 2;
    take(p.pos[0], p.pos[2], hx, hz);
  }
  for (const f of r.figures ?? []) take(f.pos[0], f.pos[2], f.height * 0.22, f.height * 0.22);
  for (const c of r.creatures ?? []) take(c.pos[0], c.pos[2], c.size * 0.6, c.size * 0.6);
  for (const p of r.setpieces ?? []) take(p.pos[0], p.pos[2], p.size * 0.5, p.size * 0.3);
  if (!Number.isFinite(x0)) return r;
  // A sliver over the tile edge does not claim the next tile.
  const SLACK = 0.12;
  const w = Math.min(r.footprint[0], Math.max(1, Math.ceil(x1 - x0 - SLACK)));
  const d = Math.min(r.footprint[1], Math.max(1, Math.ceil(z1 - z0 - SLACK)));
  if (w === r.footprint[0] && d === r.footprint[1]) return r;
  const dx = w < r.footprint[0] ? -(x0 + x1) / 2 : 0;
  const dz = d < r.footprint[1] ? -(z0 + z1) / 2 : 0;
  const move = <T extends { pos: [number, number, number] }>(o: T): T => ({ ...o, pos: [Math.round((o.pos[0] + dx) * 1000) / 1000, o.pos[1], Math.round((o.pos[2] + dz) * 1000) / 1000] });
  return {
    ...r,
    footprint: [w, d],
    parts: r.parts.map(move),
    ...(r.figures ? { figures: r.figures.map(move) } : {}),
    ...(r.creatures ? { creatures: r.creatures.map(move) } : {}),
    ...(r.setpieces ? { setpieces: r.setpieces.map(move) } : {}),
  };
};

/**
 * Grows a model that came out much smaller than the lot it was made for, keeping its proportions:
 * someone who marks three tiles for a gate wants a gate three tiles wide, not a door in the middle.
 * Never shrinks, never changes the footprint, and leaves hand-modelled set pieces alone.
 */
export const fillFootprint = (r: ShapeRecipe): ShapeRecipe => {
  if (r.setpieces?.length) return r;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, top = 0;
  const take = (x: number, z: number, hx: number, hz: number, y: number): void => {
    x0 = Math.min(x0, x - hx); x1 = Math.max(x1, x + hx);
    z0 = Math.min(z0, z - hz); z1 = Math.max(z1, z + hz);
    top = Math.max(top, y);
  };
  for (const p of r.parts) take(p.pos[0], p.pos[2], p.size[0] / 2, p.size[2] / 2, p.pos[1] + p.size[1] / 2);
  for (const f of r.figures ?? []) take(f.pos[0], f.pos[2], f.height * 0.22, f.height * 0.22, f.pos[1] + f.height * 1.15);
  for (const c of r.creatures ?? []) take(c.pos[0], c.pos[2], c.size * 0.6, c.size * 0.6, c.pos[1] + c.size * 1.3);
  if (!Number.isFinite(x0) || top <= 0) return r;
  const [fw, fd] = r.footprint;
  // Tall enough to read as that wide a thing, never over the height cap.
  const tallest = Math.min(RECIPE_LIMITS.maxHeight, Math.max(3.2, Math.max(fw, fd) * 1.2));
  const k = Math.min((fw * 0.92) / Math.max(0.05, x1 - x0), (fd * 0.92) / Math.max(0.05, z1 - z0), tallest / top, 3);
  if (k < 1.2) return r;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  // When the height cap stops the growth short of the lot's width, the rest is made up along the ground only:
  // a gate gets wider, not taller. Limited, so posts and boards keep their look.
  const kx = Math.min(1.6, Math.max(1, (fw * 0.92) / Math.max(0.05, (x1 - x0) * k)));
  const kz = (z1 - z0) * k > 0.5 ? Math.min(1.6, Math.max(1, (fd * 0.92) / ((z1 - z0) * k))) : 1;
  const n = (v: number): number => Math.round(v * 1000) / 1000;
  const at = (pos: [number, number, number]): [number, number, number] => [n((pos[0] - cx) * k * kx), n(pos[1] * k), n((pos[2] - cz) * k * kz)];
  return {
    ...r,
    parts: r.parts.map((p) => {
      // A spun profile stays round; flat outlines and paths stretch with the ground.
      const round = p.shape === 'lathe' || p.shape === 'cylinder' || p.shape === 'sphere' || p.shape === 'cone' || p.shape === 'torus';
      const sx = round ? Math.min(kx, kz) : kx;
      const sz = round ? Math.min(kx, kz) : kz;
      return {
        ...p,
        pos: at(p.pos),
        size: [n(p.size[0] * k * sx), n(p.size[1] * k), n(p.size[2] * k * sz)] as [number, number, number],
        ...(p.points ? { points: p.points.map((q) => (p.shape === 'tube' ? [n(q[0] * k * kx), n(q[1] * k), n(q[2] * k * kz)] : p.shape === 'extrude' ? [n(q[0] * k * kx), n(q[1] * k)] : q.map((v) => n(v * k)))) } : {}),
        ...(p.radius !== undefined ? { radius: n(Math.min(0.3, p.radius * k)) } : {}),
      };
    }),
    ...(r.figures ? { figures: r.figures.map((f) => ({ ...f, pos: at(f.pos), height: n(f.height * k) })) } : {}),
    ...(r.creatures ? { creatures: r.creatures.map((c) => ({ ...c, pos: at(c.pos), size: n(c.size * k) })) } : {}),
  };
};

export type RecipeMetrics = { footprintArea: number; height: number; volume: number; partCount: number; glowCount: number };

/** Physical facts used by pricing and attraction rules. */
export const measureRecipe = (r: ShapeRecipe): RecipeMetrics => {
  let height = 0;
  let volume = 0;
  let glowCount = 0;
  for (const p of r.parts) {
    height = Math.max(height, p.pos[1] + p.size[1] / 2);
    const box = p.size[0] * p.size[1] * p.size[2];
    volume += p.shape === 'box' ? box : p.shape === 'torus' ? box * 0.25 : box * 0.55;
    if (p.glow) glowCount++;
  }
  for (const c of r.creatures ?? []) {
    height = Math.max(height, c.pos[1] + c.size * 1.3);
    volume += c.size * c.size * c.size * 0.2;
  }
  for (const p of r.setpieces ?? []) {
    height = Math.max(height, p.pos[1] + p.size);
    volume += p.size * p.size * p.size * 0.12;
    if (p.kind !== 'windmill') glowCount++;
  }
  for (const f of r.figures ?? []) {
    height = Math.max(height, f.pos[1] + f.height * 1.15);
    volume += f.height * f.height * f.height * 0.03;
  }
  const round = (n: number): number => Math.round(n * 100) / 100;
  return { footprintArea: r.footprint[0] * r.footprint[1], height: round(height), volume: round(volume), partCount: r.parts.length, glowCount };
};

// ----------------------------------------------------------------- mock generator

type P = Prim;
const part = (shape: PrimShape, pos: [number, number, number], size: [number, number, number], color: string, extra: Partial<P> = {}): P => ({
  shape,
  pos,
  size,
  color,
  ...extra,
});

const HUES: [string[], string, string][] = [
  [['pink', 'rose', 'cherry', 'blossom', 'sakura'], '#f4a9bd', '#fbd7dd'],
  [['blue', 'sea', 'ocean', 'ice', 'crystal'], '#8fb8e0', '#c2dcf2'],
  [['yellow', 'gold', 'golden', 'lemon', 'sun'], '#f0cf6a', '#f7e3a0'],
  [['purple', 'lavender', 'violet', 'magic'], '#b9a6de', '#d9cdf0'],
  [['red', 'autumn', 'maple', 'fire'], '#e8846e', '#f2b08c'],
  [['white', 'snow', 'marble'], '#f3efe6', '#ffffff'],
  [['green', 'mint', 'leaf', 'forest'], '#86bf6e', '#a8d17c'],
];

const pickHue = (text: string, fallback: [string, string]): [string, string] => {
  const hit = HUES.find(([words]) => words.some((w) => text.includes(w)));
  return hit ? [hit[1], hit[2]] : fallback;
};

/**
 * Deterministic keyword-based stand-in for the LLM (a Mock: it recognises a
 * few dozen words and falls back to a generic shape). Returns raw data.
 */
export const mockRecipeFromText = (description: string, category: 'nature' | 'decor' | 'landmark'): unknown => {
  const text = description.toLowerCase();
  const has = (...words: string[]): boolean => words.some((w) => text.includes(w));
  const big = has('giant', 'huge', 'big', 'grand', 'tall', 'large');

  // A sign, banner or advert: a wide thin board on two posts.
  if (category !== 'nature' && has('sign', 'billboard', 'banner', 'poster', 'placard', 'flyer', 'advert', 'promo', 'noticeboard', '간판', '광고', '홍보', '현수막', '포스터', '배너', '전단', '안내판', '표지판', '팻말')) {
    const [a, b] = pickHue(text, ['#fbe3ea', '#e58f7e']);
    return {
      use: 'advert',
      footprint: [2, 1],
      parts: [
        part('cylinder', [-0.78, 0.55, 0], [0.07, 1.1, 0.07], '#8a6a4c'),
        part('cylinder', [0.78, 0.55, 0], [0.07, 1.1, 0.07], '#8a6a4c'),
        part('box', [0, 0.82, 0], [1.7, 0.66, 0.08], a),
        part('box', [0, 1.18, 0], [1.8, 0.08, 0.14], b),
        part('sphere', [-0.4, 0.82, 0.06], [0.3, 0.3, 0.06], b),
        part('box', [0.3, 0.88, 0.05], [0.7, 0.1, 0.03], '#b5594c'),
      ],
    };
  }

  // Big structures that are modelled by hand: the description only has to name one.
  if (category === 'landmark') {
    const [a, b] = pickHue(text, ['#f4efe6', '#e58f7e']);
    const piece = has('ferris', 'big wheel', '관람차') ? 'ferris_wheel' : has('lighthouse', '등대') ? 'lighthouse' : has('windmill', '풍차') ? 'windmill' : has('carousel', 'merry-go-round', '회전목마') ? 'carousel' : null;
    if (piece === 'ferris_wheel') return { footprint: [3, 2], parts: [], setpieces: [{ kind: piece, pos: [0, 0, 0], size: big ? 3.4 : 3, color: a, accent: b }] };
    if (piece === 'lighthouse') return { footprint: [2, 2], parts: [part('blob', [0.62, 0.1, 0.6], [0.4, 0.22, 0.34], '#b8b3aa')], setpieces: [{ kind: piece, pos: [0, 0, 0], size: big ? 4.4 : 3.6, color: a, accent: b }] };
    if (piece === 'windmill') return { footprint: [2, 2], parts: [], setpieces: [{ kind: piece, pos: [0, 0, -0.2], size: big ? 3.4 : 2.8, color: a, accent: b }] };
    if (piece === 'carousel') return { footprint: [2, 2], parts: [], setpieces: [{ kind: piece, pos: [0, 0, 0], size: 1.9, color: b, accent: '#f3d38a' }] };
  }

  if (category === 'nature') {
    const [a, b] = pickHue(text, ['#86bf6e', '#a8d17c']);
    if (has('pine', 'fir', 'conifer', 'spruce', 'christmas')) {
      return {
        footprint: [1, 1],
        parts: [
          part('cylinder', [0, 0.25, 0], [0.16, 0.5, 0.16], '#8d6a50'),
          part('cone', [0, 0.7, 0], [0.9, 0.6, 0.9], a, { sway: true }),
          part('cone', [0, 1.05, 0], [0.7, 0.55, 0.7], b, { sway: true }),
          part('cone', [0, 1.4, 0], [0.48, 0.5, 0.48], a, { sway: true }),
        ],
      };
    }
    if (has('flower', 'tulip', 'bed', 'garden', 'bloom')) {
      const petals = ['#f6a5b6', '#fff3d0', '#f7c873', '#c9a3e0', a];
      const parts: P[] = [part('blob', [0, 0.08, 0], [0.9, 0.16, 0.9], '#7fb56b', { sway: true })];
      for (let i = 0; i < 9; i++) {
        const ang = i * 2.4;
        const r = 0.12 + (i % 3) * 0.11;
        parts.push(part('sphere', [Math.cos(ang) * r, 0.2 + (i % 2) * 0.05, Math.sin(ang) * r], [0.1, 0.1, 0.1], petals[i % petals.length], { sway: true }));
      }
      return { footprint: [1, 1], parts };
    }
    if (has('rock', 'stone', 'boulder', 'crystal')) {
      const crystal = has('crystal');
      return {
        footprint: [1, 1],
        parts: crystal
          ? [
              part('blob', [0, 0.1, 0], [0.7, 0.2, 0.6], '#b8b3aa'),
              part('cone', [0, 0.5, 0], [0.26, 0.9, 0.26], a, { glow: true }),
              part('cone', [0.2, 0.35, 0.08], [0.18, 0.6, 0.18], b, { glow: true, rot: [0, 0, -18] }),
              part('cone', [-0.18, 0.3, -0.06], [0.16, 0.5, 0.16], b, { glow: true, rot: [0, 0, 20] }),
            ]
          : [
              part('blob', [0, 0.18, 0], [0.75, 0.42, 0.62], '#b8b3aa'),
              part('blob', [0.28, 0.1, 0.16], [0.36, 0.24, 0.34], '#c6c0b4'),
            ],
      };
    }
    // Generic leafy tree; "palm" and "willow" get their own silhouettes.
    if (has('palm', 'tropical', 'coconut')) {
      const parts: P[] = [part('cylinder', [0.06, 0.75, 0], [0.13, 1.5, 0.13], '#b08d63', { rot: [0, 0, -6], sway: true })];
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2;
        parts.push(part('blob', [0.1 + Math.cos(ang) * 0.3, 1.5, Math.sin(ang) * 0.3], [0.7, 0.12, 0.26], i % 2 ? a : b, { rot: [0, (-ang * 180) / Math.PI, -22], sway: true }));
      }
      return { footprint: [1, 1], parts };
    }
    const h = big ? 1.5 : 1.0;
    return {
      footprint: [1, 1],
      parts: [
        part('cylinder', [0, h * 0.4, 0], [0.18, h * 0.8, 0.18], '#9b7355', { sway: true }),
        part('blob', [0, h + 0.05, 0], [0.95, 0.85, 0.95], a, { sway: true }),
        part('blob', [0.3, h - 0.1, 0.1], [0.6, 0.55, 0.6], b, { sway: true }),
        part('blob', [-0.28, h - 0.08, -0.1], [0.62, 0.56, 0.62], a, { sway: true }),
        part('blob', [0.04, h + 0.38, 0], [0.58, 0.5, 0.58], b, { sway: true }),
      ],
    };
  }

  const [a, b] = pickHue(text, ['#e9c45c', '#f3e6cf']);
  const stone = '#bdb6aa';

  if (has('dragon', 'serpent')) {
    const parts: P[] = [part('cylinder', [0, 0.15, 0], [1.7, 0.3, 1.7], stone), part('cylinder', [0, 0.36, 0], [1.3, 0.14, 1.3], '#cfc8bb')];
    // A coiling body rising in a spiral, ending in a head with horns and wings.
    for (let i = 0; i < 9; i++) {
      const t = i / 8;
      const ang = t * Math.PI * 2.4;
      const r = 0.52 * (1 - t * 0.55);
      parts.push(part('sphere', [Math.cos(ang) * r, 0.6 + t * 1.9, Math.sin(ang) * r], [0.44 - t * 0.12, 0.44 - t * 0.12, 0.44 - t * 0.12], i % 2 ? a : b));
    }
    parts.push(part('blob', [0.1, 2.75, 0.1], [0.5, 0.36, 0.34], a, { rot: [0, 20, -14] }));
    parts.push(part('cone', [0.02, 3.0, 0.2], [0.09, 0.28, 0.09], '#fff6dc', { rot: [18, 0, 12] }));
    parts.push(part('cone', [0.02, 3.0, 0.0], [0.09, 0.28, 0.09], '#fff6dc', { rot: [-18, 0, 12] }));
    parts.push(part('cone', [0.1, 1.9, 0.55], [0.5, 0.9, 0.06], b, { rot: [35, 0, 0], sway: true }));
    parts.push(part('cone', [0.1, 1.9, -0.55], [0.5, 0.9, 0.06], b, { rot: [-35, 0, 0], sway: true }));
    parts.push(part('sphere', [0.3, 2.82, 0.16], [0.07, 0.07, 0.07], '#fff0c0', { glow: true }));
    return { footprint: [2, 2], parts };
  }
  if (has('fountain', 'water')) {
    return {
      footprint: [2, 2],
      parts: [
        part('cylinder', [0, 0.1, 0], [1.7, 0.2, 1.7], stone),
        part('torus', [0, 0.22, 0], [1.75, 0.12, 1.75], '#cfc8bb', { rot: [90, 0, 0] }),
        part('cylinder', [0, 0.2, 0], [1.5, 0.05, 1.5], '#86cfd6'),
        part('cylinder', [0, 0.45, 0], [0.22, 0.5, 0.22], stone),
        part('cylinder', [0, 0.72, 0], [0.7, 0.08, 0.7], '#cfc8bb'),
        part('cylinder', [0, 0.77, 0], [0.62, 0.03, 0.62], '#9bdbe0'),
        part('sphere', [0, 0.98, 0], [0.18, 0.18, 0.18], a),
      ],
    };
  }
  if (has('arch', 'gate', 'torii')) {
    return {
      footprint: [2, 1],
      parts: [
        part('cylinder', [-0.7, 0.75, 0], [0.2, 1.5, 0.2], a),
        part('cylinder', [0.7, 0.75, 0], [0.2, 1.5, 0.2], a),
        part('box', [0, 1.55, 0], [1.9, 0.16, 0.26], b),
        part('box', [0, 1.3, 0], [1.6, 0.1, 0.18], a),
      ],
    };
  }
  if (has('lamp', 'lantern', 'light', 'torch')) {
    return {
      footprint: [1, 1],
      parts: [
        part('cylinder', [0, 0.05, 0], [0.22, 0.1, 0.22], '#59646e'),
        part('cylinder', [0, 0.55, 0], [0.06, 1.0, 0.06], '#59646e'),
        part('box', [0, 1.1, 0], [0.2, 0.24, 0.2], '#fff0c0', { glow: true }),
        part('cone', [0, 1.28, 0], [0.3, 0.14, 0.3], a),
      ],
    };
  }
  if (has('bench', 'chair', 'seat', 'sofa', 'stool', '벤치', '의자', '소파', 'swing')) {
    return {
      footprint: [1, 1],
      parts: [
        part('box', [0, 0.22, 0], [0.76, 0.05, 0.3], '#a97c57'),
        part('box', [0, 0.4, -0.14], [0.76, 0.24, 0.04], a, { rot: [-10, 0, 0] }),
        part('box', [-0.3, 0.11, 0], [0.05, 0.22, 0.28], '#6f7f86'),
        part('box', [0.3, 0.11, 0], [0.05, 0.22, 0.28], '#6f7f86'),
      ],
    };
  }
  if (has('flag', 'banner')) {
    return {
      footprint: [1, 1],
      parts: [
        part('cylinder', [0, 0.05, 0], [0.24, 0.1, 0.24], stone),
        part('cylinder', [0, 0.9, 0], [0.05, 1.8, 0.05], '#e9dcc4'),
        part('box', [0.24, 1.55, 0], [0.46, 0.3, 0.02], a, { sway: true }),
        part('sphere', [0, 1.83, 0], [0.09, 0.09, 0.09], b),
      ],
    };
  }
  // Generic statue / monument: plinth, column, figure. Landmarks are taller.
  const tall = category === 'landmark' || big;
  const colH = tall ? 1.6 : 0.6;
  const fp = tall ? 2 : 1;
  const w = tall ? 1.5 : 0.7;
  return {
    footprint: [fp, fp],
    parts: [
      part('box', [0, 0.14, 0], [w, 0.28, w], stone),
      part('box', [0, 0.36, 0], [w * 0.72, 0.16, w * 0.72], '#cfc8bb'),
      part('cylinder', [0, 0.44 + colH / 2, 0], [w * 0.36, colH, w * 0.36], b),
      part('torus', [0, 0.46 + colH, 0], [w * 0.46, 0.08, w * 0.46], a, { rot: [90, 0, 0] }),
      part('blob', [0, 0.7 + colH, 0], [w * 0.42, w * 0.5, w * 0.36], a),
      part('sphere', [0, 1.02 + colH, 0], [w * 0.22, w * 0.22, w * 0.22], a),
    ],
  };
};
