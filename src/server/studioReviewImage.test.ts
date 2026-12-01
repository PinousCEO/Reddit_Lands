import { inflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { buildAssetModel } from '../client/render/kit/assetModel';
import type { AssetDef } from '../shared/assets/catalog';
import { fitDesignToLot, makeCustomAsset, mockGenerate, type CustomCategory } from '../shared/assets/custom';
import { renderStudioReviewImage } from './adapters/studioReviewImage';

function example(prompt: string, category: CustomCategory): AssetDef {
  return makeCustomAsset('custom:same-slot', category, mockGenerate(prompt, category), {
    prompt, creatorId: 'fixture', creatorName: 'Fixture',
  });
}

// Read the lossless RGB scanlines, so a base64 string or four blank frames cannot pass.
function readPanes(asset: AssetDef): Buffer[] {
  const uri = renderStudioReviewImage(asset);
  expect(uri).toMatch(/^data:image\/png;base64,/);
  const png = Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64');
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const width = png.readUInt32BE(16);
  expect(width).toBe(512);
  expect(png.readUInt32BE(20)).toBe(width);
  const compressed: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const size = png.readUInt32BE(at);
    if (png.toString('ascii', at + 4, at + 8) === 'IDAT') compressed.push(png.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const scanlines = inflateSync(Buffer.concat(compressed));
  const tile = width / 2;
  const panes = Array.from({ length: 4 }, () => Buffer.alloc(3 * tile * tile));
  for (let y = 0; y < width; y++) {
    const start = y * (1 + width * 3);
    expect(scanlines[start]).toBe(0);
    for (let column = 0; column < 2; column++) {
      const x = start + 1 + column * tile * 3;
      scanlines.copy(panes[2 * Math.floor(y / tile) + column], (y % tile) * tile * 3, x, x + tile * 3);
    }
  }
  return panes;
}

it.each([
  ['Wooden gladius pendant', 'decor'],
  ['Large oceanview cafe with a broad deck', 'building'],
  ['Cruise liner', 'landmark'],
] as const)('renders four distinct, nonempty views of %s', (prompt, category) => {
  const panes = readPanes(example(prompt, category));
  for (const pane of panes) {
    const background = pane.readUIntBE(0, 3);
    let painted = 0;
    for (let p = 0; p < pane.length; p += 3) if (pane.readUIntBE(p, 3) !== background) painted++;
    expect(painted).toBeGreaterThan(1500);
    expect(painted).toBeLessThan(256 * 256 - 1000);
  }
  expect(new Set(panes.map(pane => pane.toString('base64'))).size).toBe(4);
});

it('reviews material and geometry from the submitted asset even when the catalog id and description are identical', () => {
  const pendant = example('Wooden gladius pendant', 'decor');
  const recolored = { ...pendant, recipe: { ...pendant.recipe!, parts: pendant.recipe!.parts.map(p => ({ ...p, color: '#163dc1' })) } };
  const cafe = { ...example('Large oceanview cafe', 'building'), id: pendant.id, name: pendant.name, prompt: pendant.prompt };
  const original = renderStudioReviewImage(pendant);
  expect(renderStudioReviewImage(recolored)).not.toBe(original);
  expect(renderStudioReviewImage(cafe)).not.toBe(original);
  expect(renderStudioReviewImage(pendant)).toBe(original);
});

it('rejects absent geometry and stops baking when the review worker reaches its vertex budget', () => {
  const pendant = example('Wooden gladius pendant', 'decor');
  expect(() => renderStudioReviewImage({ ...pendant, recipe: undefined })).toThrow(/no game geometry/);
  expect(() => buildAssetModel(pendant, { remaining: 8 })).toThrow(/geometry limit/);
});

it('fits the actual approved mesh and its fixtures on a 4×3 lot, including an oversized stored candidate', () => {
  const raw = { footprint: [5, 3], volumes: [{ size: [5, 3], roof: { overhang: .4 }, awning: {}, windows: {}, chimney: true }] };
  const meta = { prompt: 'Cafe', creatorId: 'fixture', creatorName: 'Fixture' };
  const original = makeCustomAsset('gen:1', 'building', raw, meta);
  const recovered = fitDesignToLot(original, [4, 3]);
  expect(original.blueprint!.footprint).toEqual([5, 3]);
  expect(fitDesignToLot(recovered, [4, 3])).toBe(recovered);
  for (const asset of [recovered, makeCustomAsset('gen:2', 'building', raw, { ...meta, footprint: [4, 3] })]) {
    expect(asset.footprint).toEqual([4, 3]);
    expect(asset.blueprint!.footprint).toEqual([4, 3]);
    const model = buildAssetModel(asset)!;
    for (const geometry of [model.body, model.glow!]) {
      const box = geometry.boundingBox!;
      expect(Math.max(-box.min.x, box.max.x)).toBeLessThanOrEqual(2.00001);
      expect(Math.max(-box.min.z, box.max.z)).toBeLessThanOrEqual(1.50001);
      geometry.dispose();
    }
  }
});
