import { expect, it } from 'vitest';
import type { InitResponse, SaveIslandResponse } from '../shared/api/contracts';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import type { RequestContext } from './ports/kv';

/**
 * One wallet for a player, whichever island they are on: what is earned or spent on one post's island is there on
 * every other post in the same community. Land, buildings and their books belong to the island.
 */
it('a player has one wallet and one Gold balance across islands; each island keeps its own land and buildings', async () => {
  const kv = createMemoryKv();
  let post = 't3_first';
  const api = createApi({ kv, now: () => 8000 * 86_400_000, openBuild: () => true, getContext: (): RequestContext => ({ postId: post, userId: 't2_dana', username: 'dana', subredditName: 's' }) });
  const init = async (): Promise<InitResponse> => (await (await api.request('/init')).json()) as InitResponse;

  const first = await init();
  const start = first.wallet!.balance;
  // Spend on the first island: a bench somewhere it fits.
  let spent = 0;
  for (const [dx, dz] of [[2, 0], [0, 2], [-2, 0], [0, -2], [3, 1], [1, 3], [-3, 1], [1, -3]]) {
    const anchor = first.island.objects.find(o => o.assetId === 'builtin:cafe')!;
    const bench = { id: `bench${dx}_${dz}`, assetId: 'builtin:bench', x: Math.floor(anchor.x) + dx + 0.5, z: Math.floor(anchor.z) + dz + 0.5, rot: 0, scale: 1 };
    const saved = await api.request('/island/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: first.island.revision, grid: first.island.grid, objects: [...first.island.objects, bench] }) });
    if (saved.ok) {
      spent = ((await saved.json()) as SaveIslandResponse).charged;
      break;
    }
  }
  expect(spent).toBeGreaterThan(0);

  // Another post, another island: the same purse, already lighter by what was spent over there.
  post = 't3_second';
  const second = await init();
  expect(second.island.id).toBe('t3_second');
  expect(second.island.id).not.toBe(first.island.id);
  expect(second.wallet!.balance).toBe(start - spent);
  expect(second.gold!.balance).toBe(first.gold!.balance);
  // The bench stands on the first island only.
  expect(second.island.objects.some(o => o.owner === 't2_dana')).toBe(false);

  // And back: nothing was reset by the visit.
  post = 't3_first';
  const back = await init();
  expect(back.wallet!.balance).toBe(start - spent);
  expect(back.island.objects.filter(o => o.owner === 't2_dana')).toHaveLength(1);
});
