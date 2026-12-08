import { describe, expect, it } from 'vitest';
import { FACILITIES } from '../shared/validation/business';
import type { EconomyResponse } from '../shared/api/contracts';
import { SLICES_PER_DAY, advance, newEcoState, type SimBusiness } from '../shared/economy/sim';
import { createMemoryKv } from './adapters/memoryKv';
import { createApi } from './app';
import { crownsOf, fishingChampionKey, readChampions, recordGolfClear } from './services/championService';
import { setFixtureBuildingOwner } from './testing/buildings';

const coffee: SimBusiness['offers'][number] = {
  id: 'drink', name: 'Coffee', mode: 'product', price: 9, priceRange: [6, 16], unitCost: 3,
  dailyLimit: FACILITIES.kitchen.output, satisfies: { thirst: 0.7, rest: 0.15 },
};
const shop = (id: string, x: number, over: Partial<SimBusiness> = {}): SimBusiness => ({
  objectId: id, name: id, operatorId: 't2_' + id, operatorName: id, x, z: 20,
  attraction: 30, quality: 0.6, dailyUpkeep: 11, offers: [coffee], ...over,
});
/** Sales of each of two equal cafés across a few seeds, one of them run by a champion or not. */
const day = (crowned: boolean) => {
  let mine = 0, theirs = 0;
  for (const seed of [3, 7, 11, 19, 23]) {
    const state = advance(newEcoState(0), seed, [shop('mine', 20, crowned ? { crown: ['fishing'] } : {}), shop('theirs', 23)], SLICES_PER_DAY - 1).state;
    mine += state.today.mine?.sales ?? 0;
    theirs += state.today.theirs?.sales ?? 0;
  }
  return { mine, theirs };
};

describe('island champions', () => {
  it('a champion\'s café sells clearly more than the same café next door, without swallowing the street', () => {
    const plain = day(false), crowned = day(true);
    // Equal cafés split the street; the champion's one now takes the larger share.
    expect(Math.abs(plain.mine - plain.theirs) / (plain.mine + plain.theirs)).toBeLessThan(0.15);
    const lift = crowned.mine / plain.mine;
    // About half as much again (1.49 over five seeds when tuned): worth winning, not a monopoly.
    expect(lift).toBeGreaterThan(1.3);
    expect(lift).toBeLessThan(1.7);
    expect(crowned.mine).toBeGreaterThan(crowned.theirs);
  });

  it('knows its champions by account, or by name for a record from before accounts were kept', async () => {
    const kv = createMemoryKv();
    await kv.set(fishingChampionKey('isle'), JSON.stringify({ name: 'MossHeron', species: 'Sea bass', cm: 68 }));
    expect(await recordGolfClear(kv, 'isle', { id: 't2_wren', name: 'Wren' }, 3, 120)).toBe(true);
    // A shorter run does not take the crown; the holder going further keeps it.
    expect(await recordGolfClear(kv, 'isle', { id: 't2_olive', name: 'Olive' }, 2, 400)).toBe(false);
    expect(await recordGolfClear(kv, 'isle', { id: 't2_wren', name: 'Wren' }, 4, 160)).toBe(true);
    const champions = await readChampions(kv, 'isle');
    expect(champions).toEqual([
      { game: 'fishing', userId: null, name: 'MossHeron', detail: 'Sea bass · 68 cm' },
      { game: 'golf', userId: 't2_wren', name: 'Wren', detail: 'Level 4' },
    ]);
    expect(crownsOf(champions, 't2_mossheron', 'mossheron')).toEqual(['fishing']);
    expect(crownsOf(champions, 't2_wren', 'someone else')).toEqual(['golf']);
    expect(crownsOf(champions, 't2_olive', 'Olive')).toEqual([]);
  });

  it('the island economy marks the champion\'s shop and lists who holds each crown', async () => {
    const kv = createMemoryKv();
    const api = createApi({ kv, now: () => Date.UTC(2026, 11, 8, 12), getContext: req => ({
      postId: 't3_crown', userId: req.headers.get('user'), username: req.headers.get('user')?.slice(3) ?? null, subredditName: 'test',
    }) });
    const init = await (await api.request('/init', { headers: { user: 't2_angler' } })).json();
    const cafe = init.island.objects.find((o: { assetId: string }) => o.assetId === 'builtin:cafe');
    await setFixtureBuildingOwner(kv, init.island.id, cafe.id, 't2_angler');
    await kv.set(fishingChampionKey(init.island.id), JSON.stringify({ name: 'angler', species: 'Mackerel', cm: 41, user: 't2_angler' }));
    const { economy }: EconomyResponse = await (await api.request('/economy', { headers: { user: 't2_angler' } })).json();
    expect(economy.champions).toEqual([{ game: 'fishing', userId: 't2_angler', name: 'angler', detail: 'Mackerel · 41 cm' }]);
    expect(economy.places.find(p => p.objectId === cafe.id)?.crown).toEqual(['fishing']);
    expect(economy.places.filter(p => p.crown).length).toBe(1);
  });
});
