import { fbm2 } from '../core/noise';
import { createRng, hashString, type Rng } from '../core/rng';
import { getBuiltinAsset } from '../assets/catalog';
import { Terrain, createGrid, getTile, setTile, type TerrainGrid, type TerrainType } from './terrain';

/** A placed object. x/z are tile-space coordinates of the object's center. */
export type PlacedObject = {
  id: string;
  assetId: string;
  x: number;
  z: number;
  /** Rotation around Y in radians. */
  rot: number;
  scale: number;
  /** Current owner. Set by the server on placement or transfer. */
  owner?: string;
  ownerName?: string;
  /** Server timestamp when a marine sculpture opened at its current location. */
  coastalSince?: number;
  /** A listing for this placed building. Its revision identifies the offer the buyer saw. */
  sale?: { sellerId: string; price: number; listedRevision: number };
  /** Storeys, when a building has been built up (2 or more). Set by the server only, when a floor is paid for. */
  floors?: number;
};

export type GeneratedIsland = {
  seed: number;
  grid: TerrainGrid;
  objects: PlacedObject[];
};

export type IslandPreset =
  /** Bare land with a few trees: what a brand-new post starts with. */
  | 'pristine'
  /** A small founded hamlet used as the graphics test scene. */
  | 'showcase';

export type IslandGenOptions = {
  seed: number | string;
  size?: number;
  preset?: IslandPreset;
};

const DIRS: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export const generateIsland = (opts: IslandGenOptions): GeneratedIsland => {
  const seed = typeof opts.seed === 'string' ? hashString(opts.seed) : opts.seed >>> 0;
  const size = opts.size ?? 40;
  const preset = opts.preset ?? 'pristine';
  const rng = createRng(seed);
  const grid = createGrid(size, size, Terrain.Sea);
  const c = size / 2;
  const radius = size * 0.33;

  // 1. Land mask: radial falloff bent by low-frequency noise -> organic outline.
  const elevation = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - c;
      const dy = y + 0.5 - c;
      const dist = Math.hypot(dx * 0.92, dy * 1.06) / radius;
      const n = fbm2(x * 0.11, y * 0.11, seed, 4) - 0.5;
      elevation[y * size + x] = 1 - dist + n * 0.75;
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const e = elevation[y * size + x];
      if (e <= 0) continue;
      // Wider beaches on the south side, thin rim elsewhere.
      const south = Math.max(0, (y + 0.5 - c) / radius);
      const beach = 0.085 + south * 0.11;
      let t: TerrainType = e < beach ? Terrain.Sand : Terrain.Grass;
      if (t === Terrain.Grass) {
        const stone = fbm2(x * 0.23 + 40, y * 0.23 - 13, seed + 7, 3);
        const dirt = fbm2(x * 0.2 - 71, y * 0.2 + 5, seed + 19, 3);
        if (stone > 0.69 && e > 0.3) t = Terrain.Stone;
        else if (dirt > 0.7) t = Terrain.Dirt;
      }
      setTile(grid, x, y, t);
    }
  }
  // Remove single-tile specks so the coast reads cleanly.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const t = getTile(grid, x, y);
      let same = 0;
      for (const [dx, dy] of DIRS) if ((getTile(grid, x + dx, y + dy) === Terrain.Sea) === (t === Terrain.Sea)) same++;
      if (same === 0) setTile(grid, x, y, t === Terrain.Sea ? Terrain.Sand : Terrain.Sea);
    }
  }

  const objects: PlacedObject[] = [];
  const occupied = new Uint8Array(size * size);
  let nextId = 1;

  const isFree = (x0: number, y0: number, w: number, d: number, allowWater = false): boolean => {
    for (let y = y0; y < y0 + d; y++) {
      for (let x = x0; x < x0 + w; x++) {
        if (x < 0 || y < 0 || x >= size || y >= size) return false;
        if (occupied[y * size + x]) return false;
        const t = getTile(grid, x, y);
        if (t === Terrain.Road) return false;
        if (!allowWater && t === Terrain.Sea) return false;
      }
    }
    return true;
  };

  /** Places an asset with its footprint's min corner at tile (x0, y0). */
  const place = (assetId: string, x0: number, y0: number, quarterTurns = 0, scale = 1, force = false): boolean => {
    const def = getBuiltinAsset(assetId);
    if (!def) throw new Error(`unknown asset ${assetId}`);
    const odd = quarterTurns % 2 !== 0;
    const w = odd ? def.footprint[1] : def.footprint[0];
    const d = odd ? def.footprint[0] : def.footprint[1];
    if (!force && !isFree(x0, y0, w, d, def.onWater === true)) return false;
    for (let y = y0; y < y0 + d; y++) for (let x = x0; x < x0 + w; x++) if (x >= 0 && y >= 0 && x < size && y < size) occupied[y * size + x] = 1;
    objects.push({
      id: `o${nextId++}`,
      assetId,
      x: x0 + w / 2,
      z: y0 + d / 2,
      rot: (quarterTurns * Math.PI) / 2,
      scale,
    });
    return true;
  };

  if (preset === 'showcase') buildHamlet(grid, rng, place, isFree, occupied);
  scatterNature(grid, rng, seed, objects, occupied, () => `o${nextId++}`, preset);

  return { seed, grid, objects };
};

type PlaceFn = (assetId: string, x0: number, y0: number, quarterTurns?: number, scale?: number, force?: boolean) => boolean;
type FreeFn = (x0: number, y0: number, w: number, d: number, allowWater?: boolean) => boolean;

const buildHamlet = (grid: TerrainGrid, rng: Rng, place: PlaceFn, isFree: FreeFn, occupied: Uint8Array): void => {
  const size = grid.width;
  const cx = Math.floor(size / 2);
  const cy = Math.floor(size / 2);
  const road = (x: number, y: number): void => {
    if (getTile(grid, x, y) !== Terrain.Sea) setTile(grid, x, y, Terrain.Road);
  };

  // Plaza.
  for (let y = cy - 1; y <= cy + 2; y++) for (let x = cx - 1; x <= cx + 2; x++) road(x, y);

  // Main street: plaza -> south shore, with a gentle meander.
  let x = cx;
  let shoreY = cy + 2;
  for (let y = cy + 3; y < size; y++) {
    if (getTile(grid, x, y) === Terrain.Sea) break;
    if (y % 4 === 0) {
      const nx = x + (rng.chance(0.5) ? 1 : -1);
      if (getTile(grid, nx, y) !== Terrain.Sea && Math.abs(nx - cx) <= 1) {
        road(x, y);
        x = nx;
      }
    }
    road(x, y);
    shoreY = y;
  }
  const pierX = x;

  // East and west lanes.
  for (let ex = cx + 3; ex < size; ex++) {
    const ey = cy + (ex > cx + 6 ? -1 : 0);
    if (getTile(grid, ex, ey) === Terrain.Sea || getTile(grid, ex + 2, ey) === Terrain.Sea) break;
    road(ex, ey);
    if (ex === cx + 6) road(ex, ey - 1);
  }
  for (let wx = cx - 2; wx >= 0; wx--) {
    const wy = cy + 1 + (wx < cx - 5 ? 1 : 0);
    if (getTile(grid, wx, wy) === Terrain.Sea || getTile(grid, wx - 2, wy) === Terrain.Sea) break;
    road(wx, wy);
    if (wx === cx - 5) road(wx, wy + 1);
  }
  // North path.
  for (let ny = cy - 2; ny >= 0; ny--) {
    if (getTile(grid, cx + 1, ny) === Terrain.Sea || getTile(grid, cx + 1, ny - 3) === Terrain.Sea) break;
    road(cx + 1, ny);
  }

  // Buildings face the streets. Rotation 0 = door to the south (+z).
  place('builtin:fountain', cx, cy, 0, 1, true);
  place('builtin:cafe', cx + 3, cy + 1, 2) || place('builtin:cafe', cx + 3, cy + 2, 2);
  place('builtin:bakery', cx - 5, cy - 2, 0) || place('builtin:bakery', cx - 5, cy - 3, 0);
  place('builtin:townhouse', cx + 3, cy - 3, 0);
  place('builtin:cottage', cx - 3, cy + 4, 1) || place('builtin:cottage', cx - 4, cy + 4, 1);
  place('builtin:cottage', cx + 2, cy + 5, 3);
  place('builtin:cottage', cx - 2, cy - 5, 0);
  place('builtin:well', cx - 2, cy + 3);
  place('builtin:stall', cx + 3, cy + 3, 0) || place('builtin:stall', cx + 4, cy + 4, 0);
  place('builtin:table_set', cx + 6, cy + 1) || place('builtin:table_set', cx + 6, cy + 2);
  place('builtin:table_set', cx + 5, cy + 3);
  place('builtin:bench', cx - 2, cy - 1, 1);
  place('builtin:bench', cx + 3, cy - 1, 3) || place('builtin:bench', cx + 3, cy + 0, 3);
  place('builtin:crates', cx - 2, cy + 0);
  place('builtin:signpost', pierX + 1, shoreY - 1);

  // Lamps along the main street.
  for (let y = cy + 4; y < shoreY; y += 3) place('builtin:lamp', pierX + (y % 2 === 0 ? 1 : -1), y);
  place('builtin:lamp', cx - 2, cy + 2);
  place('builtin:lamp', cx + 3, cy - 0);

  // Pier + boat off the south shore.
  let seaStart = shoreY + 1;
  while (seaStart < size && getTile(grid, pierX, seaStart) !== Terrain.Sea) seaStart++;
  if (seaStart + 4 < size) {
    place('builtin:pier', pierX, seaStart - 1, 0, 1, true);
    place('builtin:boat', pierX + 1, seaStart + 1, 0, 1, true);
  }

  // Lighthouse on the land tile that sticks out farthest east.
  let best: [number, number] | null = null;
  for (let yy = 2; yy < size - 3; yy++) {
    for (let xx = size - 3; xx > cx + 5; xx--) {
      if (isFree(xx - 1, yy - 1, 4, 4)) {
        if (!best || xx > best[0]) best = [xx, yy];
        break;
      }
    }
  }
  if (best) {
    for (let yy = best[1] - 1; yy <= best[1] + 2; yy++)
      for (let xx = best[0] - 1; xx <= best[0] + 2; xx++)
        if (getTile(grid, xx, yy) !== Terrain.Sea && getTile(grid, xx, yy) !== Terrain.Road) setTile(grid, xx, yy, Terrain.Stone);
    place('builtin:lighthouse', best[0], best[1], 1, 1.1);
  }

  // Garden fence in front of the first cottage.
  for (let i = 0; i < 3; i++) place('builtin:fence', cx - 5 + i, cy + 6);

  // Keep a clear ring around roads so trees do not swallow the streets.
  for (let y = 0; y < size; y++) {
    for (let xx = 0; xx < size; xx++) {
      if (getTile(grid, xx, y) === Terrain.Road && !occupied[y * size + xx]) occupied[y * size + xx] = 2;
    }
  }
};

const scatterNature = (
  grid: TerrainGrid,
  rng: Rng,
  seed: number,
  objects: PlacedObject[],
  occupied: Uint8Array,
  newId: () => string,
  preset: IslandPreset
): void => {
  const size = grid.width;
  const density = preset === 'showcase' ? 1 : 0.55;
  // Trees keep their distance from what was built, not from each other.
  const built = occupied.slice();
  const nearOccupied = (x: number, y: number, r: number): boolean => {
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < size && yy < size && built[yy * size + xx]) return true;
      }
    return false;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (occupied[y * size + x]) continue;
      const t = getTile(grid, x, y);
      if (t === Terrain.Sea || t === Terrain.Road) continue;
      const grove = fbm2(x * 0.16 + 9, y * 0.16 + 31, seed + 53, 3);
      const roll = rng.next();
      let assetId: string | null = null;
      if (t === Terrain.Grass) {
        if (nearOccupied(x, y, 1)) {
          if (roll < 0.05 * density) assetId = 'builtin:bush';
        } else {
          const p = (grove > 0.54 ? 0.5 : grove > 0.46 ? 0.2 : 0.05) * density;
          if (roll < p) {
            const kind = rng.next();
            assetId = kind < 0.56 ? 'builtin:tree_round' : kind < 0.8 ? 'builtin:tree_pine' : 'builtin:tree_blossom';
          } else if (roll < p + 0.045 * density) assetId = 'builtin:bush';
          else if (roll < p + 0.06 * density) assetId = 'builtin:rock';
        }
      } else if (t === Terrain.Stone) {
        if (roll < 0.2 && !nearOccupied(x, y, 0)) assetId = 'builtin:rock';
        else if (roll < 0.27 && !nearOccupied(x, y, 1)) assetId = 'builtin:tree_pine';
      } else if (t === Terrain.Sand) {
        if (roll < 0.035) assetId = 'builtin:rock';
      } else if (t === Terrain.Dirt) {
        if (roll < 0.06) assetId = 'builtin:bush';
      }
      if (!assetId) continue;
      occupied[y * size + x] = 1;
      objects.push({
        id: newId(),
        assetId,
        x: x + 0.5 + rng.range(-0.28, 0.28),
        z: y + 0.5 + rng.range(-0.28, 0.28),
        rot: rng.range(0, Math.PI * 2),
        scale: rng.range(0.78, 1.28),
      });
    }
  }
};
