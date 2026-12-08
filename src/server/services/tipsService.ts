import type { EconomyDTO, IslandDTO, TipsDTO, WalletDTO } from '../../shared/api/contracts';
import { emptiedTipLedger, tipJar, tipRecordFor } from '../../shared/economy/progress';
import type { KeyValueStore } from '../ports/kv';
import { walletLock, withLock } from './lock';
import { getOrCreateWallet, walletKey } from './walletService';

/**
 * Tip jars: what guests left at each shop, waiting for its owner to collect it.
 * The amounts come from the settled books; this service remembers only what was taken out, per operator.
 * A place's revenue in the books is its current operator's (since they took it over), so a jar never hands the
 * previous owner's tips to a buyer.
 * Call it under the island lock, after settling.
 */
export const tipsKey = (postId: string, objectId: string): string => `tips:${postId}:${objectId}`;

const parse = (raw: string | undefined): unknown => {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

/** The jars of the shops this player runs. Empty jars are left out. */
export const tipsFor = async (kv: KeyValueStore, island: IslandDTO, economy: EconomyDTO, userId: string | null): Promise<TipsDTO> => {
  if (!userId) return {};
  const mine = economy.places.filter(p => p.licensed && p.operatorId === userId);
  if (mine.length === 0) return {};
  const stored = await kv.getMany(mine.map(p => tipsKey(island.id, p.objectId)));
  const out: TipsDTO = {};
  mine.forEach((p, i) => {
    const jar = tipJar(tipRecordFor(parse(stored[i]), userId, economy.day), p.revenueToday, p.revenueYesterday, p.grade);
    if (jar > 0) out[p.objectId] = jar;
  });
  return out;
};

export type TipsCollected = { ok: true; tips: TipsDTO; wallet: WalletDTO; paid: number } | { ok: false; code: 'bad_request' | 'forbidden'; message: string };

/** Empties one jar into its owner's wallet. The receipt and the wallet are written together, so a jar pays once. */
export const collectTips = async (kv: KeyValueStore, island: IslandDTO, economy: EconomyDTO, userId: string, objectId: unknown): Promise<TipsCollected> => {
  const place = typeof objectId === 'string' ? economy.places.find(p => p.objectId === objectId) : undefined;
  if (!place) return { ok: false, code: 'bad_request', message: 'There is no such shop here.' };
  if (!place.licensed || place.operatorId !== userId) return { ok: false, code: 'forbidden', message: 'Only whoever runs the shop may empty its tip jar.' };
  const key = tipsKey(island.id, place.objectId);
  const raw = await kv.get(key);
  const paid = tipJar(tipRecordFor(parse(raw), userId, economy.day), place.revenueToday, place.revenueYesterday, place.grade);
  if (paid <= 0) return { ok: false, code: 'forbidden', message: 'The tip jar is empty.' };
  const after = JSON.stringify(emptiedTipLedger(parse(raw), userId, economy.day, place.revenueToday, place.revenueYesterday));
  const wallet = await withLock(kv, walletLock(userId), async () => {
    const purse = await getOrCreateWallet(kv, userId);
    const next = { balance: purse.balance + paid };
    if (!await kv.compareAndSet({ [key]: raw, [walletKey(userId)]: JSON.stringify(purse) }, { [key]: after, [walletKey(userId)]: JSON.stringify(next) }))
      throw new Error('Tip jar changed during payment');
    return next;
  });
  return { ok: true, tips: await tipsFor(kv, island, economy, userId), wallet, paid };
};
