import type { CrownGame, IslandChampionDTO } from '../../shared/api/contracts';
import type { FishingRecord } from '../../shared/world/fishing';
import type { KeyValueStore } from '../ports/kv';

/**
 * The island's mini-game champions. The angler who landed the biggest fish here (kept by the fishing routes), and
 * the golfer who has cleared the most levels while playing on this island. A champion's places draw more residents
 * (see PULL.crown in sim.ts): word gets round, and people come to see where the champion works.
 */
export const fishingChampionKey = (post: string): string => 'angling:champion:' + post;
export const golfChampionKey = (post: string): string => 'golf:champion:' + post;

/** Levels cleared and points, recorded when a golfer clears a level on this island. */
export type GolfChampion = { user: string; name: string; cleared: number; points: number };

const parse = <T>(raw: string | undefined): T | null => {
  try { return raw ? JSON.parse(raw) as T : null; } catch { return null; }
};

export const readChampions = async (kv: KeyValueStore, postId: string): Promise<IslandChampionDTO[]> => {
  const [fishRaw, golfRaw] = await kv.getMany([fishingChampionKey(postId), golfChampionKey(postId)]);
  const fish = parse<FishingRecord>(fishRaw), golf = parse<GolfChampion>(golfRaw);
  const out: IslandChampionDTO[] = [];
  if (fish?.name && Number.isFinite(fish.cm)) {
    out.push({ game: 'fishing', userId: fish.user ?? null, name: fish.name, detail: `${fish.species} · ${fish.cm} cm` });
  }
  if (golf?.user && golf.cleared > 0) out.push({ game: 'golf', userId: golf.user, name: golf.name, detail: `Level ${golf.cleared}` });
  return out;
};

/** The crowns someone holds: by account, or by name for a record kept from before records carried the account. */
export const crownsOf = (champions: readonly IslandChampionDTO[], userId: string | null, name: string | null): CrownGame[] => {
  if (!userId && !name) return [];
  const lower = name?.toLowerCase();
  return champions.filter(c => c.userId ? c.userId === userId : !!lower && c.name.toLowerCase() === lower).map(c => c.game);
};

/** After a cleared level on this island: the golfer who has got furthest here holds the island's golf crown. */
export const recordGolfClear = async (kv: KeyValueStore, postId: string, user: { id: string; name: string }, cleared: number, points: number): Promise<boolean> => {
  const key = golfChampionKey(postId);
  for (let attempt = 0; attempt < 6; attempt++) {
    const raw = await kv.get(key);
    const held = parse<GolfChampion>(raw);
    const better = !held || cleared > held.cleared || (cleared === held.cleared && points > held.points && held.user !== user.id);
    const same = held?.user === user.id && (cleared > held.cleared || points > held.points);
    if (!better && !same) return false;
    if (await kv.compareAndSet({ [key]: raw }, { [key]: JSON.stringify({ user: user.id, name: user.name, cleared, points }) })) return true;
  }
  return false;
};
