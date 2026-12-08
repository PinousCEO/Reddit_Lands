import { expect, it } from 'vitest';
import type { EconomyResponse } from '../shared/api/contracts';
import { SLICE_MS, SLICES_PER_DAY } from '../shared/economy/sim';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import { bulletinText } from './services/bulletin';
import { createIsland, storeIsland } from './services/islandService';

it('the island bulletin reports the day, the head count and the real books, without pinging anyone', async () => {
  const kv = createMemoryKv();
  let now = 4000 * SLICES_PER_DAY * SLICE_MS;
  const island = createIsland('t3_bulletin', now, 'Mango *Bay*');
  const cafe = island.objects.find(o => o.assetId === 'builtin:cafe')!;
  await storeIsland(kv, island);
  const api = createApi({ kv, now: () => now, getContext: () => ({ postId: island.id, userId: 't2_rowan', username: 'rowan_[x]', subredditName: 'test' }) });
  const economy = async () => ((await (await api.request('/economy')).json()) as EconomyResponse).economy;

  // Before anybody has opened a shop it says so, and invents no numbers.
  const empty = bulletinText(island.name, await economy());
  expect(empty).toContain('Mango \\*Bay\\* · island bulletin');
  expect(empty).toContain('**0** places open');
  expect(empty).toContain('There are no shops open here right now.');
  expect(empty).not.toMatch(/Top owners/);

  // Rowan gets the cafe: it opens as a cafe by itself. Describing it again is still possible.
  cafe.owner = 't2_rowan';
  cafe.ownerName = 'rowan_[x]';
  await storeIsland(kv, island);
  const opened = await api.request('/business/validate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ objectId: cafe.id, description: 'Coffee and cake' }) });
  expect(opened.ok).toBe(true);
  const opening = bulletinText(island.name, await economy());
  expect(opening).toContain('**1** place open');
  expect(opening).toContain('waiting for its first visitor of the day');
  expect(opening).not.toContain('no shops open');
  now += (SLICES_PER_DAY - 2) * SLICE_MS;
  const firstDay = await economy();
  const today = bulletinText(island.name, firstDay);
  expect(today).toContain('**1** place open');
  expect(today).toContain('**Top owners today, so far**');
  const earned = firstDay.ranking[0].today;
  expect(earned).toBeGreaterThan(0);
  // Markup in a name is escaped, so the name reads as it was written, and nobody is mentioned with "u/".
  expect(today).toContain(`1. rowan\\_\\[x\\]: +${earned.toLocaleString('en-US')} Coins from 1 place`);
  expect(today).not.toMatch(/u\/|(?<!\\)\[x|(?<!\\)\*Bay/);

  // After midnight it reports yesterday's closed books, and the newcomers a busy place brought.
  now += 4 * SLICE_MS;
  const nextDay = await economy();
  const closed = bulletinText(island.name, nextDay);
  expect(closed).toContain(`day ${firstDay.day + 1}`);
  expect(closed).toContain('**Top owners yesterday**');
  expect(closed).toContain(`+${nextDay.ownerNet.t2_rowan.yesterday!.toLocaleString('en-US')} Coins`);
  const fame = nextDay.places.find(p => p.objectId === cafe.id)!.fame;
  expect(fame).toBeGreaterThan(0);
  expect(closed).toContain(`well known, it brought ${fame} new residents`);
  expect(closed).toMatch(/Today is \*\*.+\*\*\. .+ Tomorrow: /);
  // What the island has become, and how far the next step is, when the caller knows it.
  expect(closed).not.toMatch(/This island is a/);
  const grown = bulletinText(island.name, { ...nextDay, population: 74 }, 1);
  expect(grown).toContain("This island is a **Village**. 6 more residents and it becomes a Town; the island's contributors then receive founders' grants.");
  expect(bulletinText(island.name, nextDay, 5)).toContain('This island is a **Capital**: as large as an island gets.');
});
