import { expect, it } from 'vitest';
import type { InitResponse } from '../shared/api/contracts';
import { islandNameFor } from '../shared/world/islandNames';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import { cleanIslandName, getOrCreateIsland, islandNameKey, loadIsland, renameIsland } from './services/islandService';

it('accepts a name people can read on one line and nothing else', () => {
  expect(cleanIslandName('  Mango   Bay ')).toBe('Mango Bay');
  expect(cleanIslandName('우리 마을 섬')).toBe('우리 마을 섬');
  expect(cleanIslandName('<b>Cove</b>')).toBe('b Cove /b');
  expect(cleanIslandName('line\none')).toBe('line one');
  for (const bad of ['', ' ', 'x', 'y'.repeat(33), 12, null, undefined]) expect(cleanIslandName(bad)).toBeNull();
});

it('an island carries the name its post was given, and keeps it', async () => {
  const kv = createMemoryKv();
  // The post was created with this name (see createPost in the Reddit entry point).
  await kv.set(islandNameKey('t3_named'), 'Mango Bay');
  const api = createApi({ kv, getContext: () => ({ postId: 't3_named', userId: 't2_a', username: 'a', subredditName: 'sub' }) });
  const init = (await (await api.request('/init')).json()) as InitResponse;
  expect(init.island.name).toBe('Mango Bay');
  expect((await loadIsland(kv, 't3_named'))!.name).toBe('Mango Bay');
  // A second visit does not rename it.
  await kv.set(islandNameKey('t3_named'), 'Something Else');
  expect((await getOrCreateIsland(kv, 't3_named', 1)).name).toBe('Mango Bay');
});

it('only an island nobody named gets a made-up name, and a moderator can rename any island', async () => {
  const kv = createMemoryKv();
  const island = await getOrCreateIsland(kv, 't3_old', 1);
  expect(island.name).toBe(islandNameFor(island.seed));
  expect(await renameIsland(kv, 't3_old', 'x')).toBeNull();
  expect((await loadIsland(kv, 't3_old'))!.name).toBe(island.name);
  const renamed = await renameIsland(kv, 't3_old', '  Harbor of Plums ');
  expect(renamed).toMatchObject({ id: 't3_old', name: 'Harbor of Plums', revision: island.revision, objects: island.objects });
  expect((await loadIsland(kv, 't3_old'))!.name).toBe('Harbor of Plums');
  // An island that has not been opened yet takes the name when it is.
  expect(await renameIsland(kv, 't3_unopened', 'Quiet Reef')).toBeNull();
  expect((await getOrCreateIsland(kv, 't3_unopened', 1)).name).toBe('Quiet Reef');
});
