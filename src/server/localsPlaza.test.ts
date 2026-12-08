import { expect, it } from 'vitest';
import { seedHarbor } from '../../tools/harborPreview/seed';
import { REGULARS_POST, seedRegulars } from '../../tools/harborPreview/regulars';
import { createMemoryKv } from './adapters/memoryKv';
import { loadIsland } from './services/islandService';
import { loadAssets } from './services/marketService';
import { rectOf } from '../shared/world/editor';
import { overlaps } from '../shared/world/land';

it('installs one complete lantern sculpture on an open public lot in Locals Harbor', async () => {
  const kv = createMemoryKv();
  const now = Date.UTC(2026, 11, 6, 12);
  await seedHarbor(kv, now);
  await seedRegulars(kv, now);
  const island = (await loadIsland(kv, REGULARS_POST))!;
  const works = island.objects.filter(o => o.assetId === 'gen:lanternsail');
  expect(works).toHaveLength(1);
  const [art] = await loadAssets(kv, [works[0].assetId]);
  expect(art.footprint).toEqual([2, 2]);
  expect(art.recipe?.parts.filter(p => p.shape === 'mesh')).toHaveLength(3);
  expect(art.recipe?.parts.some(p => p.glow)).toBe(true);
  expect(island.claims?.some(c => overlaps(c, rectOf(works[0], art)))).toBe(false);
  await seedRegulars(kv, now + 60000);
  const reloaded = (await loadIsland(kv, REGULARS_POST))!;
  expect(reloaded.objects).toEqual(island.objects);
  expect(reloaded.revision).toBe(island.revision);
});
