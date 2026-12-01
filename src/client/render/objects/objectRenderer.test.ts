import { expect, it } from 'vitest';
import { getBuiltinAsset, registerAssets, type AssetDef } from '../../../shared/assets/catalog';
import type { TerrainField } from '../terrain/terrainField';
import { buildObjects, getKitModel } from './objectRenderer';

it('updates a placed design and its floor variants after registration, a model edit, or a moderation cover', () => {
  const id = 'custom:render-refresh';
  const field = { size: 40, heightAt: () => 0 } as TerrainField;
  const object = { id: 'placed', assetId: id, x: 20, z: 20, rot: 0, scale: 1, floors: 2 };
  const late = buildObjects([object], field);
  const def = { ...structuredClone(getBuiltinAsset('builtin:cottage')!), id };
  registerAssets([def]);
  expect(late.assetsChanged()).toBe(true);
  late.dispose();

  const original = getKitModel(id, 2)!;
  const placed = buildObjects([object], field);
  try {
    registerAssets([structuredClone(def)]);
    expect(placed.assetsChanged()).toBe(false);
    expect(getKitModel(id, 2)).toBe(original);

    const edited = structuredClone(def);
    edited.blueprint!.palette.roof = '#17aeff';
    registerAssets([edited]);
    expect(placed.assetsChanged()).toBe(true);
    expect(getKitModel(id, 2)).not.toBe(original);

    const cover: AssetDef = { ...def, hidden: true, blueprint: undefined, recipe: {
      version: 1, footprint: [2, 2], parts: [{ shape: 'box', pos: [0, 0.3, 0], size: [1, 0.6, 1], color: '#b9b2a4' }],
    } };
    registerAssets([cover]);
    expect(getKitModel(id, 2)!.height).toBeLessThan(original.height);
    registerAssets([def]);
    expect(getKitModel(id, 2)!.height).toBe(original.height);
  } finally {
    placed.dispose();
  }
});
