import type { WalletDTO } from '../../shared/api/contracts';
import { GAME_CONFIG } from '../../shared/config/gameConfig';
import type { KeyValueStore } from '../ports/kv';
import { walletLock, withLock } from './lock';

/**
 * One wallet per user for the whole community (all islands share it).
 * Balances are integer Coins and only ever change through server actions.
 */

export const walletKey = (userId: string): string => `wallet:${userId}`;
export const studioGoldKey = (userId: string): string => `gold:${userId}`;

export const storedGoldBalance = (raw: string | undefined): number => {
  const n = raw === undefined ? GAME_CONFIG.wallet.startingGold : Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
};

const parse = (raw: string | undefined): WalletDTO | null => {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (v && typeof v === 'object' && Number.isSafeInteger((v as WalletDTO).balance) && (v as WalletDTO).balance >= 0) {
      return { balance: (v as WalletDTO).balance };
    }
  } catch {
    /* fall through */
  }
  return null;
};

export const getOrCreateWallet = async (kv: KeyValueStore, userId: string): Promise<WalletDTO> => {
  const existing = parse(await kv.get(walletKey(userId)));
  if (existing) return existing;
  const fresh: WalletDTO = { balance: GAME_CONFIG.wallet.startingCoins };
  await kv.setIfAbsent(walletKey(userId), JSON.stringify(fresh));
  return parse(await kv.get(walletKey(userId))) ?? fresh;
};

export const PLAYTEST_FUNDS = { coins: 1_000_000, gold: 5_000 } as const;

/** Apply the private test stipend once per identity across all posts in the installation. */
export const grantPlaytestFunds = async (kv: KeyValueStore, userId: string): Promise<void> => {
  const receipt = `playtest:funds:1:${userId}`;
  if (await kv.get(receipt)) return;
  const purse = walletKey(userId);
  const gold = studioGoldKey(userId);
  await withLock(kv, walletLock(userId), async () => {
    // Coin operations take the wallet lock. Studio purchases and spending use CAS on Gold.
    for (let attempt = 0; attempt < 12; attempt++) {
      const [claimed, coinsBefore, goldBefore] = await kv.getMany([receipt, purse, gold]);
      if (claimed !== undefined) return;
      const coinsAfter = (parse(coinsBefore)?.balance ?? GAME_CONFIG.wallet.startingCoins) + PLAYTEST_FUNDS.coins;
      const goldAfter = storedGoldBalance(goldBefore) + PLAYTEST_FUNDS.gold;
      if (!Number.isSafeInteger(coinsAfter) || !Number.isSafeInteger(goldAfter)) throw new Error('Playtest balance is full');
      const paid = await kv.compareAndSet(
        { [receipt]: undefined, [purse]: coinsBefore, [gold]: goldBefore },
        { [receipt]: '1', [purse]: JSON.stringify({ balance: coinsAfter }), [gold]: String(goldAfter) },
      );
      if (paid) return;
    }
    throw new Error('Playtest wallet is busy');
  });
};

/** Deducts Coins. Returns null (and changes nothing) if the balance is too low. */
export const spend = async (kv: KeyValueStore, userId: string, amount: number): Promise<WalletDTO | null> => {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('spend: invalid amount');
  if (amount === 0) return getOrCreateWallet(kv, userId);
  // Read and write under the wallet's lock: two purchases at once can never both spend the same Coins.
  return withLock(kv, walletLock(userId), async () => {
    const wallet = await getOrCreateWallet(kv, userId);
    if (wallet.balance < amount) return null;
    const next: WalletDTO = { balance: wallet.balance - amount };
    await kv.set(walletKey(userId), JSON.stringify(next));
    return next;
  });
};

/** Adds Coins (marketplace income, later: business revenue). */
export const earn = async (kv: KeyValueStore, userId: string, amount: number): Promise<WalletDTO> => {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('earn: invalid amount');
  if (amount === 0) return getOrCreateWallet(kv, userId);
  return withLock(kv, walletLock(userId), async () => {
    const wallet = await getOrCreateWallet(kv, userId);
    const next: WalletDTO = { balance: wallet.balance + amount };
    await kv.set(walletKey(userId), JSON.stringify(next));
    return next;
  });
};

/** Takes up to `amount` Coins, never below zero (upkeep on a slow day). Returns what was really taken. */
export const charge = async (kv: KeyValueStore, userId: string, amount: number): Promise<number> => {
  if (!Number.isSafeInteger(amount) || amount <= 0) return 0;
  return withLock(kv, walletLock(userId), async () => {
    const wallet = await getOrCreateWallet(kv, userId);
    const taken = Math.min(wallet.balance, amount);
    if (taken > 0) await kv.set(walletKey(userId), JSON.stringify({ balance: wallet.balance - taken }));
    return taken;
  });
};
