import type { BoardDTO, DayNoteDTO, EconomyDTO } from '../../shared/api/contracts';
import { ISLAND_LEVELS, type IslandLevelId } from '../../shared/economy/progress';
import { dayOf, sliceOf } from '../../shared/economy/sim';
import type { KeyValueStore } from '../ports/kv';

/**
 * A player's day, shared in the island post's comments: one reply under the island bulletin, written by the app
 * from the island's settled books. The player types nothing, so there is nothing to moderate, and the same
 * player can share once an island day.
 *
 * Names are written without "u/", as in the bulletin: a note must not ping anybody.
 */

/** Posts a note where the island's community reads it. On Reddit that is the post's comments. */
export type DayCrier = {
  /** True when nothing leaves this server (the standalone game). The interface says so. */
  isMock: boolean;
  post: (postId: string, text: string) => Promise<{ id: string | null; url: string | null }>;
};

/** The standalone game has no comments to post to: notes are kept here, and the interface says they were not posted. */
export const createMockCrier = (): DayCrier & { notes: { postId: string; text: string }[] } => {
  const notes: { postId: string; text: string }[] = [];
  return {
    isMock: true,
    notes,
    post: async (postId, text) => {
      notes.push({ postId, text });
      return { id: null, url: null };
    },
  };
};

export type DayNoteFacts = {
  name: string; island: string; level: IslandLevelId; day: number;
  places: number; visitors: number; net: number;
  /** Place on today's ranking, from 1; 0 when the ranking does not list the player. */
  rank: number; owners: number;
  met: number; asked: number; streak: number;
};

const LEVELS: Record<IslandLevelId, string> = { hamlet: 'Hamlet', village: 'Village', town: 'Town', harbor: 'Port', city: 'City', capital: 'Capital' };
const plain = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 40).replace(/([\\`*_~[\]()<>#|/])/g, '\\$1');
const signed = (n: number): string => `${n < 0 ? '−' : '+'}${Math.abs(Math.round(n)).toLocaleString('en-US')}`;

/** The island's own day number: 1 on the day it was founded. */
export const islandDayOf = (day: number, founded: number): number => Math.max(1, day - dayOf(sliceOf(founded)) + 1);

/** What the player's day amounts to so far. Null when they run no place here: there is no day to share yet. */
export const dayNoteFacts = (
  name: string, island: { name: string; createdAt: number }, economy: EconomyDTO, board: BoardDTO, userId: string, streak: number,
): DayNoteFacts | null => {
  const at = economy.ranking.findIndex(row => row.userId === userId);
  const mine = economy.ownerNet[userId];
  const places = at >= 0 ? economy.ranking[at].places : economy.places.filter(p => p.operatorId === userId && p.licensed).length;
  if (places <= 0) return null;
  return {
    // Days are counted from the island's founding, as the ledger counts them.
    name, island: island.name, level: (ISLAND_LEVELS[board.level] ?? ISLAND_LEVELS[0]).id, day: islandDayOf(economy.day, island.createdAt),
    places, visitors: Math.max(0, Math.round(mine?.visitorsToday ?? 0)), net: Math.round(mine?.today ?? (at >= 0 ? economy.ranking[at].today : 0)),
    rank: at >= 0 ? at + 1 : 0, owners: economy.ranking.length,
    met: board.requests.filter(r => r.progress >= r.target).length, asked: board.requests.length, streak,
  };
};

/** The facts as short lines, for the game's own card. */
export const dayNoteLines = (f: DayNoteFacts): string[] => {
  const lines = [
    `${f.places} ${f.places === 1 ? 'place' : 'places'} open · ${f.visitors.toLocaleString('en-US')} ${f.visitors === 1 ? 'visitor' : 'visitors'} · ${signed(f.net)} Coins after costs`,
  ];
  if (f.rank > 0 && f.owners > 1) lines.push(`#${f.rank} of ${f.owners} owners today`);
  if (f.asked > 0) lines.push(`${f.met} of ${f.asked} island requests met`);
  if (f.streak >= 2) lines.push(`${f.streak} days in a row`);
  return lines;
};

/** The comment itself (Reddit Markdown). */
export const dayNoteText = (f: DayNoteFacts): string => [
  `**${plain(f.name)}** · day ${f.day} on ${plain(f.island)} (${LEVELS[f.level]}), so far`,
  '',
  ...dayNoteLines(f).map(line => `- ${line}`),
].join('\n');

/**
 * A plot or a building put up for sale, announced once a real day per property: taking it off the market and
 * listing it again the same day says nothing new.
 */
export const landSaleText = (seller: string, island: string, plot: { w: number; d: number; x0: number; y0: number }, price: number): string => [
  `**${plain(seller)}** is selling a ${plot.w} × ${plot.d} plot on ${plain(island)} for **${Math.round(price).toLocaleString('en-US')} Coins** · map (${plot.x0}, ${plot.y0})`,
  '',
  '*Open the post, then Market → Land, to see it and buy it.*',
].join('\n');
/** `building` is null for a design covered up by moderation: such a design is not named in public. */
export const buildingSaleText = (seller: string, island: string, building: string | null, price: number): string => [
  `**${plain(seller)}** is selling ${building ? plain(building) : 'a building'} on ${plain(island)} for **${Math.round(price).toLocaleString('en-US')} Coins**`,
  '',
  '*Open the post and tap the building to see it and buy it.*',
].join('\n');

/** Posts a sale notice unless this property was already announced today. Never throws: a listing must not fail over its notice. */
export const announceSale = async (kv: KeyValueStore, crier: DayCrier, postId: string, property: string, text: string, now: number): Promise<boolean> => {
  try {
    const key = `salenote:${postId}:${property}`, today = String(Math.floor(now / 86_400_000));
    if (await kv.get(key) === today) return false;
    await kv.set(key, today);
    await crier.post(postId, text);
    return true;
  } catch (error) {
    console.error('sale notice failed', error);
    return false;
  }
};

const noteKey = (postId: string, userId: string): string => `daynote:${postId}:${userId}`;
export const dayNoteLock = (postId: string, userId: string): string => `daynote:${postId}:${userId}`;

type Saved = { day: number; url: string | null };
const read = (raw: string | undefined): Saved | null => {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Saved;
    return v && Number.isSafeInteger(v.day) ? { day: v.day, url: typeof v.url === 'string' ? v.url : null } : null;
  } catch {
    return null;
  }
};

/** Where the player's note stands today. */
export const dayNoteFor = async (kv: KeyValueStore, crier: DayCrier, postId: string, userId: string, day: number, canShare: boolean): Promise<DayNoteDTO> => {
  const saved = read(await kv.get(noteKey(postId, userId)));
  const shared = saved?.day === day;
  return { day, shared, url: shared ? saved.url : null, mock: crier.isMock, canShare };
};

export const saveDayNote = (kv: KeyValueStore, postId: string, userId: string, day: number, url: string | null): Promise<void> =>
  kv.set(noteKey(postId, userId), JSON.stringify({ day, url } satisfies Saved));
