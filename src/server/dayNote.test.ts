import { expect, it } from 'vitest';
import type { DayNoteResponse, EconomyResponse } from '../shared/api/contracts';
import { SLICE_MS, SLICES_PER_DAY } from '../shared/economy/sim';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import type { DayCrier } from './services/dayNote';
import { createIsland, storeIsland } from './services/islandService';

it('a shop owner shares the day once: the note is written from the books, pings nobody and is not posted twice', async () => {
  const kv = createMemoryKv();
  let now = 4000 * SLICES_PER_DAY * SLICE_MS;
  const island = createIsland('t3_note', now, 'Mango *Bay*');
  const cafe = island.objects.find(o => o.assetId === 'builtin:cafe')!;
  await storeIsland(kv, island);
  const posted: { postId: string; text: string }[] = [];
  const crier: DayCrier = {
    isMock: false,
    post: async (postId, text) => {
      posted.push({ postId, text });
      return { id: 't1_note' + posted.length, url: 'https://www.reddit.com/r/test/comments/note/_/n' + posted.length };
    },
  };
  let who = { userId: 't2_rowan', username: 'rowan_[x]' };
  const api = createApi({ kv, now: () => now, crier, getContext: () => ({ postId: island.id, ...who, subredditName: 'test' }) });
  const view = async () => (await (await api.request('/economy')).json()) as EconomyResponse;
  const share = () => api.request('/share/day', { method: 'POST' });

  // With no place of their own there is no day to share, and nothing is posted.
  expect((await view()).note).toEqual({ day: (await view()).economy.day, shared: false, url: null, mock: false, canShare: false });
  expect((await share()).status).toBe(400);
  expect(posted).toHaveLength(0);

  // Rowan gets the cafe and trades for most of a day.
  cafe.owner = 't2_rowan';
  cafe.ownerName = 'rowan_[x]';
  await storeIsland(kv, island);
  await api.request('/business/validate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ objectId: cafe.id, description: 'Coffee and cake' }) });
  now += (SLICES_PER_DAY - 2) * SLICE_MS;
  const before = await view();
  expect(before.note).toMatchObject({ shared: false, canShare: true });
  const mine = before.economy.ownerNet.t2_rowan;
  expect(mine.today).toBeGreaterThan(0);

  const first = await share();
  expect(first.status).toBe(200);
  const reply = (await first.json()) as DayNoteResponse;
  expect(reply.note).toMatchObject({ shared: true, url: 'https://www.reddit.com/r/test/comments/note/_/n1', mock: false });
  expect(posted).toHaveLength(1);
  expect(posted[0].postId).toBe(island.id);
  const text = posted[0].text;
  // Every figure is the island's own, the name is escaped, and nobody is mentioned with "u/".
  // The day is the island's own: it was founded today, so this is day 1.
  expect(text).toContain('**rowan\\_\\[x\\]** · day 1 on Mango \\*Bay\\* (Hamlet), so far');
  expect(text).toContain('1 place open');
  expect(text).toContain(`+${mine.today.toLocaleString('en-US')} Coins after costs`);
  expect(text).toMatch(/\d+ of 3 island requests met/);
  expect(text).not.toMatch(/u\//);
  expect(reply.lines[0]).toContain('1 place open');

  // Asking again the same day returns the note already posted.
  const again = (await (await share()).json()) as DayNoteResponse;
  expect(again.note).toMatchObject({ shared: true, url: reply.note.url });
  expect(posted).toHaveLength(1);
  expect((await view()).note).toMatchObject({ shared: true, url: reply.note.url });

  // A new island day: the note may be shared again.
  now += 4 * SLICE_MS;
  expect((await view()).note).toMatchObject({ shared: false, url: null, canShare: true });
  expect((await share()).status).toBe(200);
  expect(posted).toHaveLength(2);

  // A logged-out visitor cannot post.
  who = { userId: null as unknown as string, username: null as unknown as string };
  expect((await share()).status).toBe(401);
});

it('without comments to post to, the note is marked as a mock and no link is given', async () => {
  const kv = createMemoryKv();
  let now = 4000 * SLICES_PER_DAY * SLICE_MS;
  const island = createIsland('t3_mocknote', now, 'Quiet Cove');
  const cafe = island.objects.find(o => o.assetId === 'builtin:cafe')!;
  cafe.owner = 't2_ada';
  cafe.ownerName = 'ada';
  await storeIsland(kv, island);
  const api = createApi({ kv, now: () => now, getContext: () => ({ postId: island.id, userId: 't2_ada', username: 'ada', subredditName: 'test' }) });
  await api.request('/business/validate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ objectId: cafe.id, description: 'Coffee and cake' }) });
  now += 6 * SLICE_MS;
  const reply = (await (await api.request('/share/day', { method: 'POST' })).json()) as DayNoteResponse;
  expect(reply.note).toMatchObject({ shared: true, url: null, mock: true });
});
