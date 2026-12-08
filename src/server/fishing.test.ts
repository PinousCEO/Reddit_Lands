import { describe, expect, it, vi } from 'vitest';
import { planCast, hooked, SPECIES } from '../shared/world/fishing';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';

function harbor() {
  const state = { at: Date.UTC(2026, 11, 6, 16), post: 'island-a', user: 'willow' as string | null };
  const api = createApi({
    kv: createMemoryKv(),
    now: () => state.at,
    getContext: (req) => ({
      postId: state.post,
      userId: req.headers.get('test-angler') ?? state.user,
      username: req.headers.get('test-angler') ?? state.user,
      subredditName: 'shore',
    }),
  });
  const request = async (route: string, body?: object, angler?: string) =>
    api.request(
      '/fishing' + route,
      body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(angler && { 'test-angler': angler }) },
            body: JSON.stringify(body),
          }
        : {}
    );
  return { state, request };
}

function successfulCast(id: string) {
  const plan = planCast(id);
  return { id, hook: plan.bite + 0.25 };
}

describe('pier fishing', () => {
  it('varies the biting contact from first to fifth and accepts only the full plunge', () => {
    const counts = new Set<number>();
    for (let i = 0; i < 100; i++) {
      const plan = planCast('shore-' + i);
      counts.add(plan.nibbles.length + 1);
      for (const at of plan.nibbles) expect(hooked(plan, at)).toBe(false);
      expect(hooked(plan, plan.bite)).toBe(true);
      expect(hooked(plan, plan.bite + plan.window + 0.001)).toBe(false);
    }
    expect([...counts].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('records a timed catch once on this island and starts fresh on Monday UTC', async () => {
    const { request, state } = harbor();
    const { id } = await (await request('/cast', {})).json();
    const catchInput = successfulCast(id);
    expect((await request('/land', catchInput)).status).toBe(400);
    state.at += 30_000;
    expect((await request('/land', { ...catchInput, hook: 0 })).status).toBe(400);
    expect((await request('/land', { ...catchInput, hook: catchInput.hook + 2 })).status).toBe(400);
    state.user = 'juniper';
    expect((await request('/land', catchInput)).status).toBe(409);
    state.user = 'willow';
    const plan = planCast(id);
    const record = { name: 'willow', species: SPECIES[plan.species], cm: plan.cm, user: 'willow' };
    const saved = await Promise.all([request('/land', catchInput), request('/land', catchInput)]);
    for (const r of saved)
      expect(await r.json()).toMatchObject({
        record,
        champion: record,
        journal: { [record.species]: { count: 1, best: record.cm } },
        award: { champion: true, discovery: true },
      });
    state.post = 'another-island';
    expect(await (await request('')).json()).toMatchObject({
      champion: null,
      journal: { [record.species]: { count: 1 } },
    });
    state.post = 'island-a';
    state.user = null;
    expect(await (await request('')).json()).toEqual({ record, champion: record, journal: null });
    expect((await request('/cast', {})).status).toBe(403);
    state.post = 'island-b';
    expect(await (await request('')).json()).toEqual({ record: null, champion: null, journal: null });
    state.post = 'island-a';
    state.at = Date.UTC(2026, 11, 7);
    expect(await (await request('')).json()).toEqual({ record: null, champion: record, journal: null });
  });

  it('awards the pearl float once, preserves ties and transfers the record to a larger catch', async () => {
    const { request, state } = harbor();
    let serial = 0;
    async function land(species: number, cm: number) {
      let id: ReturnType<typeof crypto.randomUUID>, plan;
      do {
        id = `00000000-0000-4000-8000-${String(serial++).padStart(12, '0')}`;
        plan = planCast(id);
      } while (plan.species !== species || plan.cm !== cm);
      const random = vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(id);
      try {
        expect(await (await request('/cast', {})).json()).toEqual({ id });
      } finally {
        random.mockRestore();
      }
      state.at += 20000;
      const input = successfulCast(id);
      const result = await (await request('/land', input)).json();
      expect(await (await request('/land', input)).json()).toEqual(result);
      return result;
    }
    expect((await land(0, 40)).award.champion).toBe(true);
    state.user = 'rowan';
    const tie = await land(2, 40);
    expect(tie.award.champion).toBe(false);
    expect(tie.champion.name).toBe('willow');
    state.user = 'willow';
    expect((await land(1, 28)).award.pearl).toBe(false);
    const full = await land(2, 45);
    expect(full.award.pearl).toBe(true);
    expect(full.journal['Sea bass']).toEqual({ count: 1, best: 45 });
    expect((await land(2, 35)).award).toMatchObject({ pearl: false, personalBest: false, discovery: false });
    state.user = 'rowan';
    const trophy = await land(2, 72);
    expect(trophy.champion).toEqual({ name: 'rowan', species: 'Sea bass', cm: 72, user: 'rowan' });
    expect(trophy.journal).toEqual({ 'Sea bass': { count: 2, best: 72 } });
    state.user = 'willow';
    state.at += 7 * 86400_000;
    expect(await (await request('')).json()).toMatchObject({
      record: null,
      champion: trophy.champion,
      journal: { 'Sea bass': { count: 2, best: 45 } },
    });
  });

  it('keeps the larger of simultaneous catches and credits the week the fish was landed', async () => {
    const { request, state } = harbor();
    state.at = Date.UTC(2026, 11, 6, 23, 59, 55);
    const names = ['poppy', 'birch'];
    const casts = await Promise.all(names.map(async (name) => (await request('/cast', {}, name)).json()));
    state.at += 30000;
    const catches = await Promise.all(
      casts.map(async ({ id }, i) => (await request('/land', successfulCast(id), names[i])).json())
    );
    for (const [i, receipt] of catches.entries()) {
      const fish = planCast(casts[i].id);
      expect(receipt.journal[SPECIES[fish.species]]).toEqual({ count: 1, best: fish.cm });
    }
    const board = await (await request('')).json();
    expect(board.record.cm).toBe(Math.max(...casts.map(({ id }) => planCast(id).cm)));
    expect(board.champion).toEqual(board.record);
  });

  it('starts the nibble sequence when a patrolling fish finally notices a distant float', async () => {
    const { request, state } = harbor();
    const { id } = await (await request('/cast', {})).json();
    const plan = planCast(id);
    const noticedAt = 5;
    state.at += 24_000;
    expect((await request('/land', { id, noticedAt, hook: plan.bite + 0.2 })).status).toBe(400);
    expect((await request('/land', { id, noticedAt: -1, hook: plan.bite })).status).toBe(400);
    expect((await request('/land', { id, noticedAt, hook: noticedAt + plan.bite + 0.2 })).status).toBe(200);
  });

  it('keeps boarding places stable across heartbeats and reuses empty berths', async () => {
    const { request } = harbor();
    const join = async (name: string, leave = false) => (await request('/company',
      {seat:'offshore-launch', session:name, leave}, name)).json();
    const crew = ['Willow','River','Juniper','Marina'];
    const assigned = await Promise.all(crew.map(name => join(name)));
    expect(assigned.map(x => x.berth).sort()).toEqual([0,1,2,3]);
    const berth = assigned[1].berth;
    await join('River', true);
    expect((await join('Bay')).berth).toBe(berth);
    expect((await join('Marina')).berth).toBe(assigned[3].berth);
    const shore = await (await request('/shore')).json();
    expect(shore.anglers.find((a: {name:string}) => a.name === 'Bay').berth).toBe(berth);
  });

  it('seats players at the same pier, and clears departed and inactive neighbors', async () => {
    const { request, state } = harbor();
    const sit = async (seat: string, session: string, leave = false) =>
      (await request('/company', { seat, session, leave })).json();
    expect(await sit('west', 'one')).toEqual({ neighbor: null });
    state.user = 'juniper';
    expect(await sit('east', 'two')).toEqual({ neighbor: null });
    expect(await sit('west', 'two')).toEqual({ neighbor: 'willow' });
    expect((await (await request('/shore')).json()).anglers).toEqual([{seat:'west',name:'juniper'},{seat:'west',name:'willow'}]);
    state.post='another-island';
    expect((await (await request('/shore')).json()).anglers).toEqual([]);
    state.post='island-a';
    await sit('west', 'two', true);
    expect((await (await request('/shore')).json()).anglers).toEqual([{seat:'west',name:'willow'}]);
    state.user = 'willow';
    expect(await sit('west', 'one')).toEqual({ neighbor: null });
    state.at += 36_000;
    expect((await (await request('/shore')).json()).anglers).toEqual([]);
    state.user = 'juniper';
    expect(await sit('west', 'two')).toEqual({ neighbor: null });
  });
});
