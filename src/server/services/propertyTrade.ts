import type { IslandDTO } from '../../shared/api/contracts';
import type { KeyValueStore } from '../ports/kv';
import { islandKey } from './islandService';
import { walletLock, withLock } from './lock';
import { getOrCreateWallet, walletKey } from './walletService';

export type PropertyPlayer = { id: string; name: string };
const statuses = { bad_request: 400, forbidden: 403, conflict: 409, insufficient_funds: 402, not_found: 404 } as const;
export class PropertyTradeError extends Error {
  constructor(readonly code: keyof typeof statuses, message: string) { super(message); }
  get status() { return statuses[this.code]; }
}

/** Caller holds the island lock. Commit the deed, business records and both sides of the payment together. */
export const commitPropertyTrade = async (kv: KeyValueStore, island: IslandDTO, next: IslandDTO,
  expected: Record<string, string | undefined>, writes: Record<string, string>, buyer: string, price: number, seller?: string) => {
  const state = islandKey(island.id);
  expected[state] = JSON.stringify(island);
  writes[state] = JSON.stringify(next);
  const commit = async () => {
    const wallet = await getOrCreateWallet(kv, buyer);
    if (wallet.balance < price) throw new PropertyTradeError('insufficient_funds', 'Not enough Coins for this purchase.');
    const balance = wallet.balance - price;
    if (price > 0) {
      expected[walletKey(buyer)] = JSON.stringify(wallet);
      writes[walletKey(buyer)] = JSON.stringify({ balance });
    }
    if (seller) {
      const sellerWallet = await getOrCreateWallet(kv, seller);
      const proceeds = sellerWallet.balance + price;
      if (!Number.isSafeInteger(proceeds)) throw new PropertyTradeError('bad_request', 'The seller cannot receive this amount.');
      expected[walletKey(seller)] = JSON.stringify(sellerWallet);
      writes[walletKey(seller)] = JSON.stringify({ balance: proceeds });
    }
    if (!await kv.compareAndSet(expected, writes)) throw new PropertyTradeError('conflict', 'This offer changed. Refresh it before buying.');
    return { island: next, wallet: { balance }, paid: price };
  };
  if (!price) return commit();
  if (!seller) return withLock(kv, walletLock(buyer), commit);
  const [first, second] = [buyer, seller].sort();
  return withLock(kv, walletLock(first), () => withLock(kv, walletLock(second), commit));
};
