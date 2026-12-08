import type { BoardClaimRequest, BoardDTO, EconomyDTO, IslandDTO, WalletDTO } from '../../shared/api/contracts';
import { ISLAND_LEVELS, REQUEST_KINDS, bonusReward, dayFactor, levelFor, ownerDays, requestKindsFor, requestReward, requestTarget, type RequestKind } from '../../shared/economy/progress';
import { SLICE_MS, SLICES_PER_DAY } from '../../shared/economy/sim';
import type { KeyValueStore } from '../ports/kv';
import { walletLock, withLock } from './lock';
import { getOrCreateWallet, walletKey } from './walletService';

/**
 * The island board: how far the island has grown and what is asked of each owner today.
 * Everything is read from the settled books; this service only remembers what was reached and what was paid.
 * Call it under the island lock, after settling.
 */
const growthKey = (postId: string): string => `island:${postId}:growth`;
const requestsKey = (postId: string, userId: string): string => `requests:${postId}:${userId}`;
const builtKey = (postId: string, userId: string): string => `built:${postId}:${userId}`;
const grantsKey = (postId: string, userId: string): string => `grants:${postId}:${userId}`;

/** Every key the board keeps for an island and these players (for the self-check, which starts from nothing). */
export const boardKeys = (postId: string, userIds: readonly string[]): string[] =>
  [growthKey(postId), ...userIds.flatMap(id => [requestsKey(postId, id), builtKey(postId, id), grantsKey(postId, id)])];

/** The most residents the island has had, and who ran a place there when each level was reached. */
export type Growth = { peak: number; reached: Record<string, { day: number; owners: string[] }> };
type RequestRecord = { day: number; targets: Partial<Record<RequestKind, number>>; claimed: RequestKind[]; bonus?: boolean };

const parse = <T>(raw: string | undefined): T | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

/** Records a new peak and, when it carries the island to a new level, the owners who were there. */
export const noteGrowth = async (kv: KeyValueStore, postId: string, economy: EconomyDTO): Promise<Growth> => {
  const stored = parse<Growth>(await kv.get(growthKey(postId)));
  const growth: Growth = stored && Number.isFinite(stored.peak) && stored.reached ? stored : { peak: 0, reached: {} };
  if (economy.population <= growth.peak) return growth;
  const before = levelFor(growth.peak), after = levelFor(economy.population);
  const owners = [...new Set([...(economy.growthContributors ?? []), ...economy.places.flatMap(p => p.operatorId && (p.licensed || p.residents > 0 || (p.coastalBusiness && p.revenueToday > 0)) ? [p.operatorId] : [])])];
  const next: Growth = { peak: economy.population, reached: { ...growth.reached } };
  for (let level = before + 1; level <= after; level++) next.reached[level] = { day: economy.day, owners };
  await kv.set(growthKey(postId), JSON.stringify(next));
  return next;
};

/** Remembers that this player added something to the island on this island day. */
export const noteBuilt = (kv: KeyValueStore, postId: string, userId: string, day: number): Promise<void> =>
  kv.set(builtKey(postId, userId), String(day));

type Loaded = { board: BoardDTO; growth: Growth; record: RequestRecord | null; recordRaw: string | undefined; grantsRaw: string | undefined; collected: number[] };

const load = async (kv: KeyValueStore, island: IslandDTO, economy: EconomyDTO, userId: string | null, now: number): Promise<Loaded> => {
  const growth = await noteGrowth(kv, island.id, economy);
  const level = levelFor(growth.peak);
  const base = {
    level, peak: growth.peak, population: economy.population, day: economy.day,
    resetsInMs: (economy.day + 1) * SLICES_PER_DAY * SLICE_MS - now,
  };
  if (!userId) return { board: { ...base, grants: [], requests: [], bonus: { amount: bonusReward(level), claimed: false } }, growth, record: null, recordRaw: undefined, grantsRaw: undefined, collected: [] };

  const [recordRaw, builtRaw, grantsRaw] = await kv.getMany([requestsKey(island.id, userId), builtKey(island.id, userId), grantsKey(island.id, userId)]);
  const days = ownerDays(economy, userId, Number(builtRaw) === economy.day);
  let record = parse<RequestRecord>(recordRaw ?? undefined);
  let raw = recordRaw ?? undefined;
  // Asked of what the owner can do when the day's requests are first fixed (no variety of a one-item shop).
  let kinds = requestKindsFor(island.seed, economy.day, days.offers);
  if (!record || record.day !== economy.day || !record.targets || !Array.isArray(record.claimed)) {
    // The first look of the day fixes what is asked, so a target does not move while it is being chased.
    const factor = dayFactor(island.seed, economy.day);
    record = { day: economy.day, targets: Object.fromEntries(kinds.map(kind => [kind, requestTarget(kind, days.yesterday, factor, days.offers)])), claimed: [] };
    const fresh = JSON.stringify(record);
    if (await kv.compareAndSet({ [requestsKey(island.id, userId)]: raw }, { [requestsKey(island.id, userId)]: fresh })) raw = fresh;
    else {
      raw = await kv.get(requestsKey(island.id, userId));
      record = parse<RequestRecord>(raw) ?? record;
    }
  }
  const asked = record;
  // Once fixed, the day's three stay the same even if the menu changes, so a request cannot be swapped for another.
  const fixed = Object.keys(asked.targets).filter((kind): kind is RequestKind => (REQUEST_KINDS as readonly string[]).includes(kind));
  if (fixed.length === kinds.length) kinds = fixed;
  const collected = (parse<number[]>(grantsRaw ?? undefined) ?? []).filter(Number.isInteger);
  const grants = Object.entries(growth.reached)
    .map(([step, reached]) => ({ level: Number(step), reached }))
    .filter(({ level: step, reached }) => ISLAND_LEVELS[step]?.grant > 0 && reached.owners.includes(userId) && !collected.includes(step))
    .map(({ level: step }) => ({ level: step, amount: ISLAND_LEVELS[step].grant }));
  return {
    board: {
      ...base,
      grants,
      requests: kinds.map(kind => ({
        id: kind, target: asked.targets[kind] ?? requestTarget(kind, null, 1, days.offers), progress: Math.max(0, Math.round(days.today[kind])),
        reward: requestReward(kind, level), claimed: asked.claimed.includes(kind),
      })),
      bonus: { amount: bonusReward(level), claimed: asked.bonus === true },
    },
    growth, record: asked, recordRaw: raw, grantsRaw: grantsRaw ?? undefined, collected,
  };
};

/** The board as this viewer sees it. A logged-out viewer sees the island's growth only. */
export const boardFor = async (kv: KeyValueStore, island: IslandDTO, economy: EconomyDTO, userId: string | null, now: number): Promise<BoardDTO> =>
  (await load(kv, island, economy, userId, now)).board;

export type BoardClaim = { ok: true; board: BoardDTO; wallet: WalletDTO; paid: number } | { ok: false; code: 'bad_request' | 'forbidden'; message: string };

/**
 * Pays a met request, the bonus for all three, or a founders' grant: once each. What was met is decided here from
 * the settled books, never by the client. The receipt and the wallet are written together.
 */
export const claimBoard = async (kv: KeyValueStore, island: IslandDTO, economy: EconomyDTO, userId: string, body: BoardClaimRequest | null, now: number): Promise<BoardClaim> => {
  const refuse = (code: 'bad_request' | 'forbidden', message: string): BoardClaim => ({ ok: false, code, message });
  const { board, record, recordRaw, grantsRaw, collected } = await load(kv, island, economy, userId, now);
  let paid = 0;
  let key: string, before: string | undefined, after: string;
  if (body?.what === 'request') {
    const request = board.requests.find(r => r.id === body.id);
    if (!request || !record || !REQUEST_KINDS.includes(request.id)) return refuse('bad_request', 'That is not one of today’s requests.');
    if (request.claimed) return refuse('forbidden', 'That request has already been paid.');
    if (request.progress < request.target) return refuse('forbidden', 'That request has not been met yet.');
    paid = request.reward;
    key = requestsKey(island.id, userId), before = recordRaw, after = JSON.stringify({ ...record, claimed: [...record.claimed, request.id] } satisfies RequestRecord);
  } else if (body?.what === 'bonus') {
    if (!record || board.requests.length === 0) return refuse('bad_request', 'There are no requests today.');
    if (board.bonus.claimed) return refuse('forbidden', 'Today’s bonus has already been paid.');
    if (board.requests.some(r => r.progress < r.target)) return refuse('forbidden', 'Not every request has been met yet.');
    paid = board.bonus.amount;
    key = requestsKey(island.id, userId), before = recordRaw, after = JSON.stringify({ ...record, bonus: true } satisfies RequestRecord);
  } else if (body?.what === 'grant') {
    const grant = board.grants.find(g => g.level === body.level);
    if (!grant) return refuse('forbidden', 'There is no grant to collect for that.');
    paid = grant.amount;
    key = grantsKey(island.id, userId), before = grantsRaw, after = JSON.stringify([...collected, grant.level]);
  } else return refuse('bad_request', 'Nothing to collect.');

  const wallet = await withLock(kv, walletLock(userId), async () => {
    const purse = await getOrCreateWallet(kv, userId);
    const next = { balance: purse.balance + paid };
    if (!await kv.compareAndSet({ [key]: before, [walletKey(userId)]: JSON.stringify(purse) }, { [key]: after, [walletKey(userId)]: JSON.stringify(next) }))
      throw new Error('Board changed during payment');
    return next;
  });
  return { ok: true, board: (await load(kv, island, economy, userId, now)).board, wallet, paid };
};
