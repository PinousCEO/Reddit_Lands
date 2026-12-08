/**
 * Building Blueprint — a small, declarative description of a building that the
 * client turns into geometry with the procedural building kit.
 *
 * Why this exists: the Reddit webview cannot load external GLB files (CSP), and
 * only OpenAI / Gemini are permitted AI providers. So "AI 3D generation" in the
 * policy-safe path means: LLM -> structured Blueprint JSON -> our own kit.
 * Every blueprint is rendered with the same materials and proportions, which
 * also gives us art-style unification for free. See REDDIT_CONSTRAINTS.md.
 *
 * Blueprints are untrusted input (LLM or user authored): always pass them
 * through sanitizeBlueprint() before storing or rendering.
 */

import { sanitizeParts, type Prim } from './recipe';

export const BLUEPRINT_VERSION = 1;

export type Side = 'n' | 'e' | 's' | 'w';
export const SIDES: readonly Side[] = ['n', 'e', 's', 'w'];

export type RoofType = 'gable' | 'hip' | 'cone' | 'dome' | 'flat';
export const ROOF_TYPES: readonly RoofType[] = ['gable', 'hip', 'cone', 'dome', 'flat'];

export type ColorKey = 'wall' | 'wall2' | 'roof' | 'roof2' | 'trim' | 'wood' | 'accent' | 'stone';
export const COLOR_KEYS: readonly ColorKey[] = ['wall', 'wall2', 'roof', 'roof2', 'trim', 'wood', 'accent', 'stone'];

export type BlueprintPalette = Record<ColorKey, string>;

export type BlueprintVolume = {
  shape: 'box' | 'round';
  /** Center offset from the footprint center, in tiles (x east, z south). */
  pos: [number, number];
  /** Width (x) and depth (z) in tiles. Round volumes use size[0] as diameter. */
  size: [number, number];
  /** Wall height in tiles. */
  height: number;
  /** Base elevation above ground, for stacked volumes. */
  elevation?: number;
  /** 0..0.45 — how much narrower the top is than the bottom. */
  taper?: number;
  wall: ColorKey;
  roof: { type: RoofType; height: number; overhang: number; color: ColorKey; ridge?: 'x' | 'z' };
  door?: { side: Side; style: 'arched' | 'square'; color: ColorKey };
  windows?: { sides: Side[]; rows: number; perRow: number; shutters?: boolean; flowerBox?: boolean };
  awning?: { side: Side; colorA: ColorKey; colorB: ColorKey };
  /** Horizontal painted bands (lighthouses, towers). */
  bands?: { color: ColorKey; count: number };
  chimney?: boolean;
  timber?: boolean;
  /** Glowing glass lantern room on top (lighthouse / observatory). */
  lantern?: boolean;
  sign?: { side: Side; color: ColorKey };
};

/** What a piece of merchandise looks like. The kit models each of these by hand. */
export const GOODS_SHAPES = ['round', 'lumpy', 'long', 'loaf', 'fish', 'flower', 'leafy', 'bottle', 'box'] as const;
export type GoodsShape = (typeof GOODS_SHAPES)[number];
/** Hand-modelled things that stand outside a shop. */
export const DRESSING_KINDS = ['table', 'crate', 'sack', 'bucket', 'barrel', 'planter', 'shelf', 'cart', 'icebox', 'aboard', 'cafe_table', 'pot', 'lantern'] as const;
export type DressingKind = (typeof DRESSING_KINDS)[number];
export type Dressing = {
  kind: DressingKind;
  /** Center on the ground, from the footprint center (x east, z south). */
  pos: [number, number];
  /** Quarter turns only, in degrees. */
  rot?: number;
  /** What it holds. Defaults to the blueprint's `goods`. */
  goods?: { shape: GoodsShape; color: string };
  /** Cloth / paint colour where the piece has one. */
  color?: string;
};
/** Ground each dressing needs [w, d], to keep them out of walls and inside the lot. */
export const DRESSING_GROUND: Record<DressingKind, [number, number]> = {
  table: [1.0, 0.52],
  crate: [0.46, 0.36],
  sack: [0.5, 0.4],
  bucket: [0.3, 0.3],
  barrel: [0.34, 0.34],
  planter: [0.8, 0.26],
  shelf: [0.86, 0.4],
  cart: [1.2, 0.6],
  icebox: [0.72, 0.44],
  aboard: [0.4, 0.3],
  cafe_table: [0.9, 0.6],
  pot: [0.42, 0.42],
  lantern: [0.2, 0.2],
};

export type Blueprint = {
  version: number;
  /** Footprint in tiles; this is what occupies the plot and drives capacity rules. */
  footprint: [number, number];
  palette: BlueprintPalette;
  volumes: BlueprintVolume[];
  /**
   * Open-air place (mudflat, beach, farm field, garden, playground, campsite...):
   * the whole footprint is this ground and there need be no building at all.
   * Everything on it is made of `details`.
   */
  site?: { ground: string };
  /** Storeys added on top of the design (set only by raiseBlueprint; never read from outside). */
  raised?: number;
  /** What the place deals in, if anything: shown by every dressing that holds goods. */
  goods?: { shape: GoodsShape; color: string };
  /** Hand-modelled dressing standing outside (tables of goods, crates, buckets of flowers...). */
  props?: Dressing[];
  /**
   * Small free-form props that tell what the building is for: an anvil and a
   * glowing forge, barrels, a cart, chimney smoke, a big sign... Same soft
   * primitives as a ShapeRecipe, in the building's own coordinates.
   */
  details?: Prim[];
};

export const BLUEPRINT_LIMITS = {
  // The same for every kind of design (see MAX_DESIGN_SIDE in custom.ts).
  maxFootprint: 12,
  maxVolumes: 6,
  maxWallHeight: 4.5,
  maxRoofHeight: 2.5,
  maxElevation: 5,
  maxDetails: 26,
} as const;

/** The shared art-direction palette. Arbitrary colors are pulled toward it. */
export const DEFAULT_PALETTE: BlueprintPalette = {
  wall: '#f3e6cf',
  wall2: '#e8d2b4',
  roof: '#d9826a',
  roof2: '#b9684f',
  trim: '#fff6e6',
  wood: '#9a6b4a',
  accent: '#7fb8ad',
  stone: '#b9b2a6',
};

const HEX = /^#[0-9a-fA-F]{6}$/;

const num = (v: unknown, lo: number, hi: number, fallback: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.min(hi, Math.max(lo, n));
};

const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;

/**
 * Pulls a color into the pastel range of the art direction: caps saturation,
 * floors and caps value. Keeps hue, so the creator's intent survives.
 */
export const pastelize = (hex: string): string => {
  if (!HEX.test(hex)) return DEFAULT_PALETTE.wall;
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  const s = Math.min(max === 0 ? 0 : d / max, 0.58);
  const v = Math.min(0.97, Math.max(0.34, max));
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const rgb = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][i % 6] as [number, number, number];
  return '#' + rgb.map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('');
};

const sanitizePalette = (raw: unknown): BlueprintPalette => {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_PALETTE };
  for (const key of COLOR_KEYS) {
    const v = src[key];
    if (typeof v === 'string' && HEX.test(v)) out[key] = pastelize(v);
  }
  return out;
};

const sanitizeVolume = (raw: unknown, fw: number, fd: number): BlueprintVolume | null => {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  const shape = oneOf(v.shape, ['box', 'round'] as const, 'box');
  const sizeIn = Array.isArray(v.size) ? v.size : [];
  const maxWidth = shape === 'round' ? Math.min(fw, fd) : fw;
  const w = num(sizeIn[0], 0.4, maxWidth, Math.min(maxWidth, 2));
  const d = shape === 'round' ? w : num(sizeIn[1], 0.4, fd, Math.min(fd, 2));
  const posIn = Array.isArray(v.pos) ? v.pos : [];
  // Keep the whole volume inside the footprint.
  const px = num(posIn[0], -(fw - w) / 2, (fw - w) / 2, 0);
  const pz = num(posIn[1], -(fd - d) / 2, (fd - d) / 2, 0);
  const roofIn = (v.roof && typeof v.roof === 'object' ? v.roof : {}) as Record<string, unknown>;
  let roofType = oneOf(roofIn.type, ROOF_TYPES, shape === 'round' ? 'cone' : 'gable');
  if (shape === 'round' && (roofType === 'gable' || roofType === 'hip')) roofType = 'cone';
  const out: BlueprintVolume = {
    shape,
    pos: [px, pz],
    size: [w, d],
    height: num(v.height, 0.3, BLUEPRINT_LIMITS.maxWallHeight, 1.2),
    elevation: num(v.elevation, 0, BLUEPRINT_LIMITS.maxElevation, 0),
    taper: num(v.taper, 0, 0.45, 0),
    wall: oneOf(v.wall, COLOR_KEYS, 'wall'),
    roof: {
      type: roofType,
      height: num(roofIn.height, 0.05, BLUEPRINT_LIMITS.maxRoofHeight, 0.8),
      overhang: num(roofIn.overhang, 0, 0.4, 0.15),
      color: oneOf(roofIn.color, COLOR_KEYS, 'roof'),
      ridge: oneOf(roofIn.ridge, ['x', 'z'] as const, 'x'),
    },
  };
  const door = v.door as Record<string, unknown> | undefined;
  if (door && typeof door === 'object') {
    out.door = {
      side: oneOf(door.side, SIDES, 's'),
      style: oneOf(door.style, ['arched', 'square'] as const, 'arched'),
      color: oneOf(door.color, COLOR_KEYS, 'wood'),
    };
  }
  const win = v.windows as Record<string, unknown> | undefined;
  if (win && typeof win === 'object') {
    const sides = (Array.isArray(win.sides) ? win.sides : []).filter((s): s is Side =>
      (SIDES as readonly unknown[]).includes(s)
    );
    out.windows = {
      sides: sides.length ? [...new Set(sides)] : ['s'],
      rows: Math.round(num(win.rows, 1, 4, 1)),
      perRow: Math.round(num(win.perRow, 1, 5, 2)),
      shutters: win.shutters === true,
      flowerBox: win.flowerBox === true,
    };
  }
  const awn = v.awning as Record<string, unknown> | undefined;
  if (awn && typeof awn === 'object') {
    out.awning = {
      side: oneOf(awn.side, SIDES, 's'),
      colorA: oneOf(awn.colorA, COLOR_KEYS, 'accent'),
      colorB: oneOf(awn.colorB, COLOR_KEYS, 'trim'),
    };
  }
  const bands = v.bands as Record<string, unknown> | undefined;
  if (bands && typeof bands === 'object') {
    out.bands = { color: oneOf(bands.color, COLOR_KEYS, 'accent'), count: Math.round(num(bands.count, 1, 5, 2)) };
  }
  const sign = v.sign as Record<string, unknown> | undefined;
  if (sign && typeof sign === 'object') {
    out.sign = { side: oneOf(sign.side, SIDES, 's'), color: oneOf(sign.color, COLOR_KEYS, 'accent') };
  }
  if (v.chimney === true) out.chimney = true;
  if (v.timber === true) out.timber = true;
  if (v.lantern === true) out.lantern = true;
  return out;
};

type Box2 = { x0: number; x1: number; z0: number; z1: number };

const xzOf = (p: Prim): Box2 => {
  // A part turned about the vertical axis may swap its width and depth.
  const turned = p.rot ? Math.abs(Math.sin((p.rot[1] * Math.PI) / 180)) > 0.7 : false;
  const sx = turned ? p.size[2] : p.size[0];
  const sz = turned ? p.size[0] : p.size[2];
  return { x0: p.pos[0] - sx / 2, x1: p.pos[0] + sx / 2, z0: p.pos[2] - sz / 2, z1: p.pos[2] + sz / 2 };
};

const sunkInto = (a: Box2, b: Box2, slack: number): boolean => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > slack && Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > slack;

/**
 * Generated props often end up half inside a wall. Every part that stands on
 * the ground is moved out of the walls by the shortest way that keeps it on
 * the footprint and clear of the other volumes; whatever is stacked on it
 * moves along. A part with nowhere to go is dropped (it was hidden anyway).
 * Parts above the ground (signs, roof ornaments, smoke) are left alone.
 */
export const settleDetails = (volumes: readonly BlueprintVolume[], details: Prim[], fw: number, fd: number): Prim[] => {
  const walls: Box2[] = volumes
    .filter((v) => (v.elevation ?? 0) < 0.1 && v.height >= 0.3)
    .map((v) => {
      // A round tower leaves its corners free: use a square a little inside the circle.
      const w = v.shape === 'round' ? v.size[0] * 0.78 : v.size[0];
      const d = v.shape === 'round' ? v.size[0] * 0.78 : v.size[1];
      return { x0: v.pos[0] - w / 2, x1: v.pos[0] + w / 2, z0: v.pos[1] - d / 2, z1: v.pos[1] + d / 2 };
    });
  if (walls.length === 0 || details.length === 0) return details;
  const GAP = 0.04;
  const SLACK = 0.07;
  const grounded = details.map((p) => p.pos[1] - p.size[1] / 2 < 0.14);
  const before = details.map(xzOf);
  const shift: ([number, number] | null | undefined)[] = details.map(() => undefined);

  details.forEach((p, i) => {
    if (!grounded[i]) return;
    const box = before[i];
    if (!walls.some((w) => sunkInto(box, w, SLACK))) return;
    const sx = box.x1 - box.x0;
    const sz = box.z1 - box.z0;
    // Candidate spots: just outside each wall of each volume it touches, on either axis.
    const spots: [number, number][] = [];
    for (const w of walls) {
      if (!sunkInto(box, w, SLACK)) continue;
      spots.push([w.x0 - GAP - sx / 2, p.pos[2]], [w.x1 + GAP + sx / 2, p.pos[2]], [p.pos[0], w.z0 - GAP - sz / 2], [p.pos[0], w.z1 + GAP + sz / 2]);
    }
    let best: [number, number] | null = null;
    let bestDist = Infinity;
    for (const [x, z] of spots) {
      if (x - sx / 2 < -fw / 2 - 0.001 || x + sx / 2 > fw / 2 + 0.001 || z - sz / 2 < -fd / 2 - 0.001 || z + sz / 2 > fd / 2 + 0.001) continue;
      const moved: Box2 = { x0: x - sx / 2, x1: x + sx / 2, z0: z - sz / 2, z1: z + sz / 2 };
      if (walls.some((w) => sunkInto(moved, w, 0.01))) continue;
      // Prefer the front and the east side a little: that is where the camera looks.
      const dist = Math.hypot(x - p.pos[0], z - p.pos[2]) - (z > p.pos[2] ? 0.05 : 0) - (x > p.pos[0] ? 0.02 : 0);
      if (dist < bestDist) {
        bestDist = dist;
        best = [x - p.pos[0], z - p.pos[2]];
      }
    }
    // Nowhere to go: drop it only if it is buried (its middle is inside the wall); a prop that merely leans in stays.
    const buried = walls.some((w) => p.pos[0] > w.x0 && p.pos[0] < w.x1 && p.pos[2] > w.z0 && p.pos[2] < w.z1);
    shift[i] = best ?? (buried ? null : undefined);
  });

  const out: Prim[] = [];
  details.forEach((p, i) => {
    let move = shift[i];
    if (!grounded[i]) {
      // Riding on a ground part that moved (or was dropped)? Follow it.
      let carrier = -1;
      let carrierArea = Infinity;
      before.forEach((b, j) => {
        if (!grounded[j] || shift[j] === undefined) return;
        if (p.pos[0] < b.x0 - 0.05 || p.pos[0] > b.x1 + 0.05 || p.pos[2] < b.z0 - 0.05 || p.pos[2] > b.z1 + 0.05) return;
        const area = (b.x1 - b.x0) * (b.z1 - b.z0);
        if (area < carrierArea) {
          carrierArea = area;
          carrier = j;
        }
      });
      move = carrier >= 0 ? shift[carrier] : undefined;
    }
    if (move === null) return;
    out.push(move ? { ...p, pos: [p.pos[0] + move[0], p.pos[1], p.pos[2] + move[1]] } : p);
  });
  return out;
};

const sanitizeGoods = (raw: unknown): { shape: GoodsShape; color: string } | null => {
  const g = raw as { shape?: unknown; color?: unknown } | null;
  if (!g || typeof g !== 'object' || !(GOODS_SHAPES as readonly unknown[]).includes(g.shape)) return null;
  return { shape: g.shape as GoodsShape, color: typeof g.color === 'string' ? pastelize(g.color) : '#d9826a' };
};

export const MAX_DRESSINGS = 9;

const sanitizeDressings = (raw: unknown, fw: number, fd: number): Dressing[] => {
  const out: Dressing[] = [];
  for (const item of Array.isArray(raw) ? raw.slice(0, MAX_DRESSINGS) : []) {
    const d = item as { kind?: unknown; pos?: unknown; rot?: unknown; goods?: unknown; color?: unknown } | null;
    if (!d || typeof d !== 'object' || !(DRESSING_KINDS as readonly unknown[]).includes(d.kind)) continue;
    const kind = d.kind as DressingKind;
    const rot = typeof d.rot === 'number' && Number.isFinite(d.rot) ? ((Math.round(d.rot / 90) % 4) + 4) % 4 * 90 : 0;
    const [gw, gd] = rot % 180 === 0 ? DRESSING_GROUND[kind] : [DRESSING_GROUND[kind][1], DRESSING_GROUND[kind][0]];
    const p = Array.isArray(d.pos) ? d.pos : [];
    const lim = (v: unknown, half: number, size: number): number => {
      const n = typeof v === 'number' && Number.isFinite(v) ? v : 0;
      const m = Math.max(0, half - size / 2);
      return Math.round(Math.min(m, Math.max(-m, n)) * 100) / 100;
    };
    const piece: Dressing = { kind, pos: [lim(p[0], fw / 2, gw), lim(p[1], fd / 2, gd)] };
    if (rot) piece.rot = rot;
    const goods = sanitizeGoods(d.goods);
    if (goods) piece.goods = goods;
    if (typeof d.color === 'string') piece.color = pastelize(d.color);
    out.push(piece);
  }
  return out;
};

/** Moves dressings out of walls and off each other (nearest free spot on the lot), dropping what cannot fit. */
const settleDressings = (volumes: readonly BlueprintVolume[], list: Dressing[], fw: number, fd: number): Dressing[] => {
  const walls: Box2[] = volumes
    .filter((v) => (v.elevation ?? 0) < 0.1 && v.height >= 0.3)
    .map((v) => {
      const w = v.shape === 'round' ? v.size[0] * 0.78 : v.size[0];
      const d = v.shape === 'round' ? v.size[0] * 0.78 : v.size[1];
      return { x0: v.pos[0] - w / 2, x1: v.pos[0] + w / 2, z0: v.pos[1] - d / 2, z1: v.pos[1] + d / 2 };
    });
  const placed: Box2[] = [];
  const out: Dressing[] = [];
  const boxAt = (d: Dressing, x: number, z: number): Box2 => {
    const [gw, gd] = (d.rot ?? 0) % 180 === 0 ? DRESSING_GROUND[d.kind] : [DRESSING_GROUND[d.kind][1], DRESSING_GROUND[d.kind][0]];
    return { x0: x - gw / 2, x1: x + gw / 2, z0: z - gd / 2, z1: z + gd / 2 };
  };
  const free = (b: Box2): boolean =>
    b.x0 >= -fw / 2 - 0.001 && b.x1 <= fw / 2 + 0.001 && b.z0 >= -fd / 2 - 0.001 && b.z1 <= fd / 2 + 0.001 && !walls.some((w) => sunkInto(b, w, 0.03)) && !placed.some((p) => sunkInto(b, p, 0.03));
  for (const d of list) {
    let best: [number, number] | null = null;
    // Search outward from where it was asked for, in rings of a tenth of a tile.
    for (let r = 0; r <= 24 && !best; r++) {
      for (let k = 0; k < Math.max(1, r * 8) && !best; k++) {
        const a = (k / Math.max(1, r * 8)) * Math.PI * 2;
        const x = Math.round((d.pos[0] + Math.cos(a) * r * 0.1) * 100) / 100;
        const z = Math.round((d.pos[1] + Math.sin(a) * r * 0.1) * 100) / 100;
        if (free(boxAt(d, x, z))) best = [x, z];
      }
    }
    if (!best) continue;
    placed.push(boxAt(d, best[0], best[1]));
    out.push({ ...d, pos: best });
  }
  return out;
};

/**
 * Clamps every field to safe ranges and drops anything unknown. Never throws:
 * a hopeless input degrades to a plain one-room cottage.
 */
export const sanitizeBlueprint = (raw: unknown, requireGeometry = false): Blueprint => {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const fp = Array.isArray(src.footprint) ? src.footprint : [];
  const fw = Math.round(num(fp[0], 1, BLUEPRINT_LIMITS.maxFootprint, 2));
  const fd = Math.round(num(fp[1], 1, BLUEPRINT_LIMITS.maxFootprint, 2));
  const volumesIn = Array.isArray(src.volumes) ? src.volumes.slice(0, BLUEPRINT_LIMITS.maxVolumes) : [];
  const volumes = volumesIn
    .filter((v) => !requireGeometry || (Array.isArray(v?.size) && v.size.length >= 2 && v.size.slice(0, 2).every((n: unknown) => typeof n === 'number' && n > 0)))
    .map((v) => sanitizeVolume(v, fw, fd))
    .filter((v): v is BlueprintVolume => v !== null);
  const siteIn = src.site as Record<string, unknown> | undefined;
  const site = siteIn && typeof siteIn === 'object' && (!requireGeometry || typeof siteIn.ground === 'string') ? { ground: typeof siteIn.ground === 'string' ? pastelize(siteIn.ground) : '#c9b79a' } : null;
  // An open-air site may have no building; anything else gets at least a room.
  if (volumes.length === 0 && !site) {
    if (requireGeometry) throw new Error('Generated blueprint contained no usable building or site');
    const fallback = sanitizeVolume({ size: [fw * 0.8, fd * 0.8], door: {}, windows: {} }, fw, fd);
    if (fallback) volumes.push(fallback);
  }
  const out: Blueprint = { version: BLUEPRINT_VERSION, footprint: [fw, fd], palette: sanitizePalette(src.palette), volumes };
  if (site) out.site = site;
  const goods = sanitizeGoods(src.goods);
  if (goods) out.goods = goods;
  const props = settleDressings(volumes, sanitizeDressings(src.props, fw, fd), fw, fd);
  if (props.length > 0) out.props = props;
  const details = settleDetails(volumes, sanitizeParts(src.details, fw, fd, BLUEPRINT_LIMITS.maxDetails, requireGeometry), fw, fd);
  if (details.length > 0) out.details = details;
  return out;
};

/**
 * Physical facts derived from a blueprint. These (never the LLM's opinion, and
 * never whether the asset was paid for) feed the deterministic economy rules.
 */
export type BlueprintMetrics = {
  footprintArea: number;
  floorArea: number;
  volume: number;
  maxHeight: number;
  doorCount: number;
  windowCount: number;
  detailCount: number;
};

/** Height of one storey, in tiles (the same figure the floor-area measure uses). */
export const STOREY_HEIGHT = 1.1;

/** On stilts, an entrance at the lowest occupied level establishes the building's first floor. */
function entranceLevel(bp: Blueprint): number {
  const lowest = Math.min(...bp.volumes.map(v => v.elevation ?? 0));
  return lowest > 0 && bp.volumes.some(v => v.door && (v.elevation ?? 0) === lowest) ? lowest : 0;
}

/**
 * The same building with more storeys. Walls standing on the ground grow by
 * one storey per added floor and get another row of windows; everything that
 * sits on top of them (upper volumes, roof props, the sign over the door
 * stays where it is) is lifted by the same amount. The footprint, the door
 * and what stands outside do not change, so a building never needs more land
 * to grow: it goes up.
 */
export const raiseBlueprint = (bp: Blueprint, floors: number): Blueprint => {
  const extra = Math.max(0, Math.floor(floors) - 1);
  if (extra === 0 || bp.site || bp.volumes.length === 0) return bp;
  const lift = extra * STOREY_HEIGHT;
  const base = entranceLevel(bp);
  const ground = bp.volumes.filter(v => (v.elevation ?? 0) < base + 0.05);
  // Anything above the eaves of the lowest ground wall rides up with the roof.
  const eaves = ground.length > 0 ? base + Math.min(...ground.map((v) => v.height)) * 0.85 : Infinity;
  return {
    ...bp,
    raised: (bp.raised ?? 0) + extra,
    volumes: bp.volumes.map((v) =>
      (v.elevation ?? 0) < base + 0.05
        ? { ...v, height: v.height + lift, ...(v.windows ? { windows: { ...v.windows, rows: v.windows.rows + extra } } : {}), ...(v.bands ? { bands: { ...v.bands, count: v.bands.count + extra } } : {}) }
        : { ...v, elevation: (v.elevation ?? 0) + lift }
    ),
    ...(bp.details ? { details: bp.details.map((p) => (p.pos[1] > eaves ? { ...p, pos: [p.pos[0], p.pos[1] + lift, p.pos[2]] as [number, number, number] } : p)) } : {}),
  };
};

export const measureBlueprint = (bp: Blueprint): BlueprintMetrics => {
  const base = entranceLevel(bp);
  let floorArea = 0;
  let volume = 0;
  let maxHeight = 0;
  let doorCount = 0;
  let windowCount = 0;
  for (const v of bp.volumes) {
    const area = v.shape === 'round' ? Math.PI * (v.size[0] / 2) ** 2 : v.size[0] * v.size[1];
    // Only ground-level volumes add usable floor; a storey is ~1.1 tiles tall.
    // Added storeys count in full, whatever the height of the original walls was.
    const added = bp.raised ?? 0;
    const storeys = Math.max(1, Math.floor((v.height - added * 1.1) / 1.1)) + added;
    if ((v.elevation ?? 0) < base + 0.05) floorArea += area * storeys;
    volume += area * v.height * (1 - (v.taper ?? 0) / 2);
    maxHeight = Math.max(maxHeight, (v.elevation ?? 0) + v.height + v.roof.height);
    if (v.door) doorCount++;
    if (v.windows) windowCount += v.windows.sides.length * v.windows.rows * v.windows.perRow;
  }
  if (bp.site) {
    // Open ground is usable floor: most of the lot, whatever small hut stands on it.
    floorArea = Math.max(floorArea, bp.footprint[0] * bp.footprint[1] * 0.8);
    for (const p of bp.details ?? []) maxHeight = Math.max(maxHeight, p.pos[1] + p.size[1] / 2);
    maxHeight = Math.max(maxHeight, 0.3);
  }
  const r = (n: number): number => Math.round(n * 100) / 100;
  return {
    footprintArea: bp.footprint[0] * bp.footprint[1],
    floorArea: r(floorArea),
    volume: r(volume),
    maxHeight: r(maxHeight),
    doorCount,
    windowCount,
    detailCount: (bp.details?.length ?? 0) + (bp.props?.length ?? 0) * 3,
  };
};
