import { hash2 } from '../core/rng';
import type { Need } from '../model/models';

const given = 'Ada Ari Bea Ben Cleo Dara Eli Esme Faye Finn Gia Gus Hana Hugo Iris Ivo Jae June Kai Kit Leo Lina Mae Milo Nell Nico Nora Otis Remy Rosa Theo Wren'.split(' ');
const family = 'Alder Ash Bay Beck Bell Birch Bloom Brook Cedar Clay Clover Cove Dale Dawn Dell Dove Fern Field Finch Fleet Frost Gale Glenn Grove Haven Hill Lake Lark Marsh Pike Reed Vale'.split(' ');

/** An odd stride permutes the 1,024 name pairs. Every resident on one island has a distinct name. */
export function residentName(seed: number, id: number): string {
  const key = (id * (2 * Math.floor(hash2(0, 27, seed) * 512) + 1) + Math.floor(hash2(0, 28, seed) * 1024)) & 1023;
  return given[key & 31] + ' ' + family[key >> 5];
}

export const temperament = (seed: number, id: number) =>
  (['curious', 'steadfast', 'thrifty'] as const)[Math.floor(hash2(id, 151, seed) * 3)];

export const interest: Record<Need, string> = {
  hunger: 'food', thirst: 'drinks', rest: 'quiet places', fun: 'entertainment', health: 'wellness',
  knowledge: 'learning', culture: 'culture', luxury: 'luxuries', adventure: 'exploring', social: 'company',
  art: 'art', nature: 'nature',
};

/** Oldest first, up to twelve completed shopping visits per resident. */
export type VisitMemory = Record<number, string[]>;
export type Regular = { id: number; visits: number; lastShop: string };
export const MEMORY_LENGTH = 12;

export const REGULAR_VISITS = 2;
export const visitsTo = (history: readonly string[], shop: string): number =>
  history.reduce((visits, id) => visits + Number(id === shop), 0);

export function regularsFor(memory: VisitMemory, objectId: string): Regular[] {
  const rows: Regular[] = [];
  for (const [id, shops] of Object.entries(memory)) {
    const visits = visitsTo(shops, objectId);
    if (visits >= REGULAR_VISITS) rows.push({ id: Number(id), visits, lastShop: shops[shops.length - 1] });
  }
  return rows.sort((a,b) => b.visits - a.visits || a.id - b.id);
}
