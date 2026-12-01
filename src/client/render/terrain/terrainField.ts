import * as THREE from 'three';
import { fbm2 } from '../../../shared/core/noise';
import { TERRAIN_HEIGHT, Terrain, getTile, type TerrainGrid, type TerrainType } from '../../../shared/world/terrain';

/**
 * Turns the hard tile grid into smooth continuous fields:
 *  - per-terrain blend weights (domain-warped, then blurred) -> organic borders
 *  - a height field derived from those weights -> rounded shores and banks
 *  - an occlusion field under objects -> contact shadows / grounding
 *
 * Two copies exist:
 *  - the TARGET fields: what the grid says right now. Sampled on the CPU for
 *    gameplay (placement heights, vegetation scatter).
 *  - the SHOWN fields: what is on screen. Every frame tick() moves them toward
 *    the target (weights ease, height is a damped spring so new land pops up
 *    with a little bounce) and uploads them as textures. Terrain, water and
 *    grass shaders all read these textures, so an edit animates everywhere.
 *
 * Edits only recompute a window around the changed tiles.
 */

export type FlattenRect = { x: number; z: number; w: number; d: number };
export type OcclusionBlob = { x: number; z: number; radius: number; strength: number };
export type FieldHints = { flatten?: FlattenRect[]; occluders?: OcclusionBlob[] };
/** Inclusive tile rectangle. */
export type TileRect = { x0: number; y0: number; x1: number; y1: number };

export type TerrainField = {
  /** Tiles per side. */
  size: number;
  /** Field samples per tile. */
  res: number;
  dim: number;
  seed: number;
  splatA: THREE.DataTexture;
  splatB: THREE.DataTexture;
  heightTex: THREE.DataTexture;
  /**
   * Recomputes the target for an edited grid. `dirty` is the tile rectangle
   * that changed (null = tiles unchanged); `hintsChanged` says the object
   * hints (flattening, occlusion) differ from the previous call.
   */
  update: (grid: TerrainGrid, hints: FieldHints, dirty: TileRect | null, hintsChanged: boolean) => void;
  /** Advances the shown fields toward the target. Returns true while animating. */
  tick: (dt: number) => boolean;
  /** Target samplers, world space (world origin = grid center). */
  heightAt: (wx: number, wz: number) => number;
  weightAt: (type: TerrainType, wx: number, wz: number) => number;
  occlusionAt: (wx: number, wz: number) => number;
  /** Grass weight currently on screen (for keeping blades alive while they shrink). */
  shownGrassAt: (wx: number, wz: number) => number;
  dispose: () => void;
};

type PxRect = { x0: number; y0: number; x1: number; y1: number };

/** In-place separable box blur over a w x h buffer; `tmp` is scratch of the same size. */
const boxBlur = (a: Float32Array, tmp: Float32Array, w: number, h: number, radius: number, passes: number): void => {
  const inv = 1 / (radius * 2 + 1);
  const lx = w - 1;
  const ly = h - 1;
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let acc = a[row] * (radius + 1);
      for (let i = 1; i <= radius; i++) acc += a[row + (i > lx ? lx : i)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = acc * inv;
        const add = x + radius + 1;
        const sub = x - radius;
        acc += a[row + (add > lx ? lx : add)] - a[row + (sub < 0 ? 0 : sub)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = tmp[x] * (radius + 1);
      for (let i = 1; i <= radius; i++) acc += tmp[(i > ly ? ly : i) * w + x];
      for (let y = 0; y < h; y++) {
        a[y * w + x] = acc * inv;
        const add = y + radius + 1;
        const sub = y - radius;
        acc += tmp[(add > ly ? ly : add) * w + x] - tmp[(sub < 0 ? 0 : sub) * w + x];
      }
    }
  }
};

export type FieldOptions = FieldHints & { res?: number; seed: number };

const SPRING = 150;
const DAMPING = 13;
const WEIGHT_RATE = 9;

export const buildTerrainField = (grid: TerrainGrid, opts: FieldOptions): TerrainField => {
  const size = grid.width;
  const res = opts.res ?? 8;
  const dim = size * res;
  const seed = opts.seed;
  const count = dim * dim;
  const half = size / 2;
  const H = TERRAIN_HEIGHT;
  const BLUR_PASSES = 3;
  const radius = Math.max(1, Math.round(res * 0.34));
  const reach = radius * BLUR_PASSES;

  // ---- Tile-independent noise, computed once ----
  const warpX = new Float32Array(count);
  const warpY = new Float32Array(count);
  const relief = new Float32Array(count);
  const crag = new Float32Array(count);
  for (let j = 0; j < dim; j++) {
    for (let i = 0; i < dim; i++) {
      const k = j * dim + i;
      const tx = (i + 0.5) / res;
      const ty = (j + 0.5) / res;
      warpX[k] = tx + (fbm2(tx * 0.55 + 11.3, ty * 0.55 - 4.1, seed + 301, 3) - 0.5) * 0.95;
      warpY[k] = ty + (fbm2(tx * 0.55 - 27.9, ty * 0.55 + 8.6, seed + 302, 3) - 0.5) * 0.95;
      const gx = i / res;
      const gy = j / res;
      relief[k] = (fbm2(gx * 0.17 + 5.5, gy * 0.17 + 1.5, seed + 77, 3) - 0.42) * 0.62 + (fbm2(gx * 0.9, gy * 0.9, seed + 78, 2) - 0.5) * 0.06;
      crag[k] = (fbm2(gx * 0.6, gy * 0.6, seed + 79, 2) - 0.3) * 0.3;
    }
  }

  // ---- Target ----
  const weights: Float32Array[] = [];
  for (let t = 0; t < 6; t++) weights.push(new Float32Array(count));
  const wSea = weights[Terrain.Sea];
  const wGrass = weights[Terrain.Grass];
  const wDirt = weights[Terrain.Dirt];
  const wSand = weights[Terrain.Sand];
  const wStone = weights[Terrain.Stone];
  const wRoad = weights[Terrain.Road];
  const base = new Float32Array(count); // height before flattening
  const height = new Float32Array(count);
  const occlusion = new Float32Array(count);

  // ---- Shown (animated) ----
  const sA = new Float32Array(count * 4); // grass, dirt, sand, stone
  const sB = new Float32Array(count * 3); // road, sea, occlusion
  const sH = new Float32Array(count);
  const vH = new Float32Array(count);
  const a = new Uint8Array(count * 4);
  const b = new Uint8Array(count * 4).fill(255);
  const hh = new Uint16Array(count);

  // Scratch for windowed updates.
  const win = new Float32Array(count);
  const winTmp = new Float32Array(count);
  const winType = new Uint8Array(count);

  const mk = (data: Uint8Array): THREE.DataTexture => {
    const t = new THREE.DataTexture(data, dim, dim, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.colorSpace = THREE.NoColorSpace;
    return t;
  };
  const splatA = mk(a);
  const splatB = mk(b);
  const heightTex = new THREE.DataTexture(hh, dim, dim, THREE.RedFormat, THREE.HalfFloatType);
  heightTex.magFilter = THREE.LinearFilter;
  heightTex.minFilter = THREE.LinearFilter;
  heightTex.wrapS = heightTex.wrapT = THREE.ClampToEdgeWrapping;
  const toHalf = THREE.DataUtils.toHalfFloat;

  const WHOLE: PxRect = { x0: 0, y0: 0, x1: dim - 1, y1: dim - 1 };
  const clampRect = (r: PxRect): PxRect => ({
    x0: Math.max(0, r.x0),
    y0: Math.max(0, r.y0),
    x1: Math.min(dim - 1, r.x1),
    y1: Math.min(dim - 1, r.y1),
  });
  const grow = (r: PxRect, n: number): PxRect => clampRect({ x0: r.x0 - n, y0: r.y0 - n, x1: r.x1 + n, y1: r.y1 + n });
  const union = (p: PxRect | null, q: PxRect): PxRect =>
    p ? { x0: Math.min(p.x0, q.x0), y0: Math.min(p.y0, q.y0), x1: Math.max(p.x1, q.x1), y1: Math.max(p.y1, q.y1) } : q;
  const intersects = (p: PxRect, q: PxRect): boolean => p.x0 <= q.x1 && q.x0 <= p.x1 && p.y0 <= q.y1 && q.y0 <= p.y1;

  /** Recomputes blend weights inside `out`, reading tiles from a window `reach` wider. */
  const computeWeights = (g: TerrainGrid, out: PxRect): void => {
    const inp = grow(out, reach);
    const w = inp.x1 - inp.x0 + 1;
    const h = inp.y1 - inp.y0 + 1;
    for (let y = 0; y < h; y++) {
      const row = (inp.y0 + y) * dim + inp.x0;
      for (let x = 0; x < w; x++) winType[y * w + x] = getTile(g, Math.floor(warpX[row + x]), Math.floor(warpY[row + x]));
    }
    const n = w * h;
    const ox = out.x0 - inp.x0;
    const oy = out.y0 - inp.y0;
    const ow = out.x1 - out.x0 + 1;
    const oh = out.y1 - out.y0 + 1;
    for (let t = 0; t < 6; t++) {
      let any = false;
      for (let i = 0; i < n; i++) {
        const v = winType[i] === t ? 1 : 0;
        win[i] = v;
        if (v) any = true;
      }
      const dst = weights[t];
      if (any) boxBlur(win, winTmp, w, h, radius, BLUR_PASSES);
      for (let y = 0; y < oh; y++) {
        const src = (oy + y) * w + ox;
        const to = (out.y0 + y) * dim + out.x0;
        if (any) for (let x = 0; x < ow; x++) dst[to + x] = win[src + x];
        else dst.fill(0, to, to + ow);
      }
    }
  };

  const computeBase = (r: PxRect): void => {
    for (let y = r.y0; y <= r.y1; y++) {
      for (let k = y * dim + r.x0, end = y * dim + r.x1; k <= end; k++) {
        let h =
          wSea[k] * H[Terrain.Sea] +
          wGrass[k] * H[Terrain.Grass] +
          wDirt[k] * H[Terrain.Dirt] +
          wSand[k] * H[Terrain.Sand] +
          wStone[k] * H[Terrain.Stone] +
          wRoad[k] * H[Terrain.Road];
        const land = 1 - wSea[k];
        const calm = 1 - wRoad[k] * 0.85 - wSand[k] * 0.6;
        h += land * land * calm * relief[k] + wStone[k] * crag[k];
        // Rolling hills must never dip inland ground below the water line.
        if (land > 0.85 && h < 0.07) h = 0.07;
        base[k] = h;
      }
    }
  };

  const pad = res * 0.9;
  const paddedRect = (f: FlattenRect): PxRect =>
    clampRect({
      x0: Math.floor(f.x * res - (f.w / 2) * res - pad),
      y0: Math.floor(f.z * res - (f.d / 2) * res - pad),
      x1: Math.ceil(f.x * res + (f.w / 2) * res + pad),
      y1: Math.ceil(f.z * res + (f.d / 2) * res + pad),
    });

  /** height = base, then level the ground under buildings, inside `r`. */
  const computeHeight = (r: PxRect, flatten: FlattenRect[]): void => {
    for (let y = r.y0; y <= r.y1; y++) {
      const s = y * dim + r.x0;
      height.set(base.subarray(s, s + (r.x1 - r.x0 + 1)), s);
    }
    for (const f of flatten) {
      const p = paddedRect(f);
      if (!intersects(p, r)) continue;
      const cx = f.x * res;
      const cz = f.z * res;
      const hw = (f.w / 2) * res;
      const hd = (f.d / 2) * res;
      let sum = 0;
      let n = 0;
      for (let j = p.y0; j <= p.y1; j++)
        for (let i = p.x0; i <= p.x1; i++)
          if (Math.abs(i - cx) <= hw && Math.abs(j - cz) <= hd) {
            sum += base[j * dim + i];
            n++;
          }
      if (n === 0) continue;
      const level = Math.max(0.1, sum / n);
      const x0 = Math.max(p.x0, r.x0);
      const x1 = Math.min(p.x1, r.x1);
      const y0 = Math.max(p.y0, r.y0);
      const y1 = Math.min(p.y1, r.y1);
      for (let j = y0; j <= y1; j++)
        for (let i = x0; i <= x1; i++) {
          const dx = Math.max(0, Math.abs(i - cx) - hw) / pad;
          const dz = Math.max(0, Math.abs(j - cz) - hd) / pad;
          const d = Math.min(1, Math.hypot(dx, dz));
          const m = 1 - d * d * (3 - 2 * d);
          const k = j * dim + i;
          height[k] += (level - height[k]) * m;
        }
    }
  };

  const computeOcclusion = (occluders: OcclusionBlob[]): void => {
    occlusion.fill(0);
    for (const o of occluders) {
      const cx = o.x * res;
      const cz = o.z * res;
      const rr = o.radius * res;
      const x0 = Math.max(0, Math.floor(cx - rr));
      const x1 = Math.min(dim - 1, Math.ceil(cx + rr));
      const z0 = Math.max(0, Math.floor(cz - rr));
      const z1 = Math.min(dim - 1, Math.ceil(cz + rr));
      for (let j = z0; j <= z1; j++)
        for (let i = x0; i <= x1; i++) {
          const d = Math.hypot(i + 0.5 - cx, j + 0.5 - cz) / rr;
          if (d >= 1) continue;
          const f = (1 - d * d) * o.strength;
          const k = j * dim + i;
          if (f > occlusion[k]) occlusion[k] = f;
        }
    }
    boxBlur(occlusion, winTmp, dim, dim, 1, 2);
  };

  // ---- Animation of the shown fields ----
  let anim: PxRect | null = null;
  let quiet = 0;

  const pack = (r: PxRect): void => {
    for (let y = r.y0; y <= r.y1; y++) {
      for (let k = y * dim + r.x0, end = y * dim + r.x1; k <= end; k++) {
        const k4 = k * 4;
        const k3 = k * 3;
        a[k4] = sA[k4] * 255;
        a[k4 + 1] = sA[k4 + 1] * 255;
        a[k4 + 2] = sA[k4 + 2] * 255;
        a[k4 + 3] = sA[k4 + 3] * 255;
        b[k4] = sB[k3] * 255;
        b[k4 + 1] = sB[k3 + 1] * 255;
        const oc = sB[k3 + 2];
        b[k4 + 2] = (oc > 1 ? 1 : oc) * 255;
        hh[k] = toHalf(sH[k]);
      }
    }
    splatA.needsUpdate = true;
    splatB.needsUpdate = true;
    heightTex.needsUpdate = true;
  };

  const snap = (): void => {
    for (let k = 0; k < count; k++) {
      const k4 = k * 4;
      const k3 = k * 3;
      sA[k4] = wGrass[k];
      sA[k4 + 1] = wDirt[k];
      sA[k4 + 2] = wSand[k];
      sA[k4 + 3] = wStone[k];
      sB[k3] = wRoad[k];
      sB[k3 + 1] = wSea[k];
      sB[k3 + 2] = occlusion[k];
      sH[k] = height[k];
      vH[k] = 0;
    }
    pack(WHOLE);
    anim = null;
  };

  const tick = (dt: number): boolean => {
    if (!anim) return false;
    const step = Math.min(dt, 1 / 30);
    const kw = 1 - Math.exp(-step * WEIGHT_RATE);
    const r = anim;
    let moving = 0;
    for (let y = r.y0; y <= r.y1; y++) {
      for (let k = y * dim + r.x0, end = y * dim + r.x1; k <= end; k++) {
        const k4 = k * 4;
        const k3 = k * 3;
        const dGrass = wGrass[k] - sA[k4];
        sA[k4] += dGrass * kw;
        sA[k4 + 1] += (wDirt[k] - sA[k4 + 1]) * kw;
        sA[k4 + 2] += (wSand[k] - sA[k4 + 2]) * kw;
        sA[k4 + 3] += (wStone[k] - sA[k4 + 3]) * kw;
        sB[k3] += (wRoad[k] - sB[k3]) * kw;
        const dSea = wSea[k] - sB[k3 + 1];
        sB[k3 + 1] += dSea * kw;
        sB[k3 + 2] += (occlusion[k] - sB[k3 + 2]) * kw;
        // Damped spring: land rises with a small overshoot and settles.
        const dh = height[k] - sH[k];
        const v = (vH[k] + dh * SPRING * step) * (1 - DAMPING * step);
        vH[k] = v;
        sH[k] += v * step;
        const m = Math.abs(dh) + Math.abs(v) * 0.05 + Math.abs(dSea) + Math.abs(dGrass);
        if (m > moving) moving = m;
      }
    }
    pack(r);
    // Stop once everything inside the rectangle has settled for a moment.
    if (moving < 0.002) {
      quiet += dt;
      if (quiet > 0.15) {
        for (let y = r.y0; y <= r.y1; y++)
          for (let k = y * dim + r.x0, end = y * dim + r.x1; k <= end; k++) {
            sH[k] = height[k];
            vH[k] = 0;
          }
        pack(r);
        anim = null;
      }
    } else quiet = 0;
    return true;
  };

  let flatten: FlattenRect[] = [];
  let first = true;

  const update = (g: TerrainGrid, hints: FieldHints, dirty: TileRect | null, hintsChanged: boolean): void => {
    let changed: PxRect | null = null;
    if (first) {
      computeWeights(g, WHOLE);
      computeBase(WHOLE);
      changed = WHOLE;
    } else if (dirty) {
      // Texels whose (warped) tile lookup can land in the dirty tiles, plus blur reach.
      const out = grow(
        { x0: Math.floor((dirty.x0 - 0.6) * res) - 1, y0: Math.floor((dirty.y0 - 0.6) * res) - 1, x1: Math.ceil((dirty.x1 + 1.6) * res) + 1, y1: Math.ceil((dirty.y1 + 1.6) * res) + 1 },
        reach
      );
      computeWeights(g, out);
      computeBase(out);
      changed = out;
    }
    if (first || hintsChanged) {
      flatten = hints.flatten ?? [];
      computeOcclusion(hints.occluders ?? []);
      computeHeight(WHOLE, flatten);
      changed = WHOLE;
    } else if (changed) {
      // A leveled building pad depends on the mean of its whole footprint.
      let area = changed;
      for (const f of flatten) {
        const p = paddedRect(f);
        if (intersects(p, changed)) area = union(area, p);
      }
      computeHeight(area, flatten);
      changed = area;
    }
    if (first) {
      first = false;
      snap();
      return;
    }
    if (changed) {
      anim = union(anim, changed);
      quiet = 0;
    }
  };

  const sample = (field: Float32Array, stride: number, offset: number, wx: number, wz: number, outside: number): number => {
    const fx = (wx + half) * res - 0.5;
    const fz = (wz + half) * res - 0.5;
    if (fx < -1 || fz < -1 || fx > dim || fz > dim) return outside;
    const x0 = Math.min(dim - 1, Math.max(0, Math.floor(fx)));
    const z0 = Math.min(dim - 1, Math.max(0, Math.floor(fz)));
    const x1 = Math.min(dim - 1, x0 + 1);
    const z1 = Math.min(dim - 1, z0 + 1);
    const tx = Math.min(1, Math.max(0, fx - x0));
    const tz = Math.min(1, Math.max(0, fz - z0));
    const p = field[(z0 * dim + x0) * stride + offset] * (1 - tx) + field[(z0 * dim + x1) * stride + offset] * tx;
    const q = field[(z1 * dim + x0) * stride + offset] * (1 - tx) + field[(z1 * dim + x1) * stride + offset] * tx;
    return p * (1 - tz) + q * tz;
  };

  update(grid, opts, null, true);

  return {
    size,
    res,
    dim,
    seed,
    splatA,
    splatB,
    heightTex,
    update,
    tick,
    heightAt: (wx, wz) => sample(height, 1, 0, wx, wz, H[Terrain.Sea]),
    weightAt: (type, wx, wz) => sample(weights[type], 1, 0, wx, wz, type === Terrain.Sea ? 1 : 0),
    occlusionAt: (wx, wz) => sample(occlusion, 1, 0, wx, wz, 0),
    shownGrassAt: (wx, wz) => sample(sA, 4, 0, wx, wz, 0),
    dispose: () => {
      splatA.dispose();
      splatB.dispose();
      heightTex.dispose();
    },
  };
};
