import { Buffer } from 'node:buffer';
import { crc32, deflateSync } from 'node:zlib';
import type { BufferGeometry } from 'three';
import { buildAssetModel } from '../../client/render/kit/assetModel';
import type { AssetDef } from '../../shared/assets/catalog';

// A 512 px sheet retains its full resolution in a low-detail vision input.
const TILE = 256;
const WIDTH = TILE * 2;
const MAX_VERTICES = 360_000;
const DIRECTIONS = [
  [.7, .65, 1],     // Island / market angle.
  [0, .10, 1],     // Front elevation: silhouette, signage, faces and flat ornaments.
  [-.75, .5, -1],  // Other side and rear.
  [.15, 1, .24],   // Decks, roofs and floor plans.
] as const;

// GeoBuilder emits linear-light vertex colours; the PNG is viewed in sRGB.
const gamma = Uint8Array.from({ length: 4096 }, (_, i) => {
  const c = i / 4095;
  return Math.round(255 * (c <= .0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - .055));
});
const srgb = (linear: number) => gamma[Math.max(0, Math.min(4095, Math.round(linear * 4095)))];

function shade(geometry: BufferGeometry, glass: boolean) {
  const points = geometry.getAttribute('position').array;
  const normals = geometry.getAttribute('normal').array;
  const colors = geometry.getAttribute('color').array;
  const lit = new Uint8Array(points.length);
  for (let i = 0; i < points.length; i += 3) {
    // Hemisphere bounce and a directional key from the game's market viewer.
    const sky = .44 + .14 * normals[i + 1];
    const sun = Math.max(0, (-3 * normals[i] + 6 * normals[i + 1] + 4 * normals[i + 2]) / Math.sqrt(61));
    const light = sky + .54 * sun;
    if (glass) {
      // The market shader mixes cool day glass with its warm emissive colour.
      lit[i] = srgb((.32 + .30 * colors[i]) * light + colors[i] * .33);
      lit[i + 1] = srgb((.43 + .30 * colors[i + 1]) * light + colors[i + 1] * .33);
      lit[i + 2] = srgb((.52 + .30 * colors[i + 2]) * light + colors[i + 2] * .33);
    } else {
      lit[i] = srgb(colors[i] * light);
      lit[i + 1] = srgb(colors[i + 1] * light);
      lit[i + 2] = srgb(colors[i + 2] * light);
    }
  }
  return { points, lit, projected: new Float32Array(points.length) };
}

type Mesh = ReturnType<typeof shade>;
type Frame = { rgb: Buffer; depth: Float32Array };

function drawView(meshes: Mesh[], frame: Frame, view: number): number {
  const [x, y, z] = DIRECTIONS[view];
  const length = Math.hypot(x, y, z);
  const horizontal = Math.hypot(x, z);
  const rightX = z / horizontal, rightZ = -x / horizontal;
  const upX = -x * y / (length * horizontal), upY = horizontal / length, upZ = -z * y / (length * horizontal);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { points, projected } of meshes) {
    for (let i = 0; i < points.length; i += 3) {
      const px = points[i], py = points[i + 1], pz = points[i + 2];
      const sx = rightX * px + rightZ * pz;
      const sy = -(upX * px + upY * py + upZ * pz);
      projected[i] = sx;
      projected[i + 1] = sy;
      projected[i + 2] = (x * px + y * py + z * pz) / length;
      minX = Math.min(minX, sx);
      maxX = Math.max(maxX, sx);
      minY = Math.min(minY, sy);
      maxY = Math.max(maxY, sy);
    }
  }
  const span = Math.max(maxX - minX, maxY - minY);
  if (!Number.isFinite(span) || span <= 0) throw new Error('Model has no drawable extent.');
  const scale = (TILE - 24) / span;
  const left = (view % 2) * TILE, top = Math.floor(view / 2) * TILE;
  const offsetX = left + TILE / 2 - scale * (minX + maxX) / 2;
  const offsetY = top + TILE / 2 - scale * (minY + maxY) / 2;
  let sampled = 0;
  let visible = 0;
  for (const { projected: p, lit } of meshes) {
    for (let i = 0; i < p.length; i += 3) {
      p[i] = p[i] * scale + offsetX;
      p[i + 1] = p[i + 1] * scale + offsetY;
    }
    // GeoBuilder provides unindexed, counterclockwise front faces. Screen y points down.
    for (let i = 0; i < p.length; i += 9) {
      const ax = p[i], ay = p[i + 1], az = p[i + 2];
      const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
      const cx = p[i + 6], cy = p[i + 7], cz = p[i + 8];
      const abx = bx - ax, aby = by - ay, acx = cx - ax, acy = cy - ay;
      const area = abx * acy - aby * acx;
      if (area >= -.00001) continue;
      const x0 = Math.max(left, Math.ceil(Math.min(ax, bx, cx) - .5));
      const y0 = Math.max(top, Math.ceil(Math.min(ay, by, cy) - .5));
      const x1 = Math.min(left + TILE - 1, Math.floor(Math.max(ax, bx, cx) - .5));
      const y1 = Math.min(top + TILE - 1, Math.floor(Math.max(ay, by, cy) - .5));
      if (x1 < x0 || y1 < y0) continue;
      sampled += (x1 - x0 + 1) * (y1 - y0 + 1);
      if (sampled > 20_000_000) throw new Error('Model exceeds the visual review raster limit.');
      for (let row = y0; row <= y1; row++) {
        const dy = row + .5 - ay;
        for (let col = x0; col <= x1; col++) {
          const dx = col + .5 - ax;
          const b = (dx * acy - dy * acx) / area;
          const c = (abx * dy - aby * dx) / area;
          const a = 1 - b - c;
          if (a < 0 || b < 0 || c < 0) continue;
          const pixel = row * WIDTH + col;
          const depth = a * az + b * bz + c * cz;
          if (depth <= frame.depth[pixel]) continue;
          if (frame.depth[pixel] === -Infinity) visible++;
          frame.depth[pixel] = depth;
          for (let channel = 0; channel < 3; channel++) {
            frame.rgb[pixel * 3 + channel] = Math.round(a * lit[i + channel] + b * lit[i + 3 + channel] + c * lit[i + 6 + channel]);
          }
        }
      }
    }
  }
  return visible;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.allocUnsafe(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, data.length + 8)), data.length + 8);
  return chunk;
}

function encodePng(rgb: Buffer): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(WIDTH, 4);
  header[8] = 8;
  header[9] = 2; // Truecolour, 8 bits per channel.
  const stride = 3 * WIDTH;
  const rows = Buffer.allocUnsafe(WIDTH * (stride + 1));
  for (let y = 0; y < WIDTH; y++) {
    const offset = y * (stride + 1);
    rows[offset] = 0; // PNG filter None.
    rgb.copy(rows, offset + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows, { level: 3 })), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Directly renders the sanitized design, without catalog mutation, a GPU or remote image storage. */
export function renderStudioReviewImage(asset: AssetDef): string {
  const model = buildAssetModel(asset, { remaining: MAX_VERTICES });
  if (!model) throw new Error('Design has no game geometry to review.');
  try {
    const meshes = [shade(model.body, false)];
    if (model.glow) meshes.push(shade(model.glow, true));
    const frame = { rgb: Buffer.alloc(WIDTH * WIDTH * 3, Buffer.from([232, 235, 230])), depth: new Float32Array(WIDTH * WIDTH).fill(-Infinity) };
    let visible = 0;
    for (let view = 0; view < DIRECTIONS.length; view++) visible += drawView(meshes, frame, view);
    if (visible < 64) throw new Error('Model has no visible surface to review.');
    return 'data:image/png;base64,' + encodePng(frame.rgb).toString('base64');
  } finally {
    model.body.dispose();
    model.glow?.dispose();
  }
}
