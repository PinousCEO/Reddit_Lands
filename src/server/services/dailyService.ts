import type { KeyValueStore } from '../ports/kv';
import { walletLock, withLock } from './lock';
import { getOrCreateWallet, walletKey } from './walletService';

/**
 * The daily gift: once per real (UTC) day a returning player gets Coins, more
 * for each day in a row. This is what keeps a player who spent everything
 * from being stuck, and the reason to come back tomorrow.
 * The first visit also records which game session should show the tutorial.
 */
export const DAILY = { base: 500, perStreakDay: 100, maxBonusDays: 5 } as const;

const DAY_MS = 86_400_000;

export type DailyGift = { amount: number; streak: number };

export const dailyAmount = (streak: number): number => DAILY.base + DAILY.perStreakDay * Math.min(Math.max(0, streak - 1), DAILY.maxBonusDays);

type VisitRecord = { day: number; streak: number; firstSession?: string };
type VisitResult = { gift: DailyGift | null; firstVisit: boolean };

const readStreak = (raw: string | undefined): VisitRecord | null => {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && Number.isSafeInteger(v.day) && Number.isSafeInteger(v.streak) && v.streak > 0 ? v : null;
  } catch {
    return null;
  }
};

/** How many days in a row the player has come, counting today or, before today's visit is recorded, up to yesterday. */
export const streakOf = async (kv: KeyValueStore, userId: string, now: number): Promise<number> => {
  const record = readStreak(await kv.get(`daily:${userId}`));
  return record && record.day >= Math.floor(now / DAY_MS) - 1 ? record.streak : 0;
};

/**
 * Grants today's gift if it is due. A player's very first visit grants
 * nothing extra: the starting Coins are the welcome.
 */
export const recordDailyVisit = async (kv: KeyValueStore, userId: string, now: number, session?: string): Promise<VisitResult> => {
  const key = `daily:${userId}`;
  const day = Math.floor(now / DAY_MS);
  const sameDay = (record: VisitRecord): VisitResult => ({
    gift: null, firstVisit: !!session && session === record.firstSession,
  });
  const latest = readStreak(await kv.get(key));
  if (latest && latest.day >= day) return sameDay(latest);
  return withLock(kv, walletLock(userId), async () => {
    const raw = await kv.get(key);
    const record = readStreak(raw);
    if (record && record.day >= day) return sameDay(record);
    const streak = record?.day === day - 1 ? record.streak + 1 : 1;
    const expected: Record<string, string | undefined> = { [key]: raw };
    // Old records already represent an expanded visit; feed previews never write this key.
    const firstSession = raw === undefined && session && /^[A-Za-z0-9-]{1,64}$/.test(session) ? session : undefined;
    const writes = { [key]: JSON.stringify({ day, streak, firstSession }) };
    let gift: DailyGift | null = null;
    // Older versions kept a receipt per day. Honor it if its separate streak write never finished.
    if (record && !await kv.get(`dailylock:${userId}:${day}`)) {
      const wallet = await getOrCreateWallet(kv, userId);
      gift = { amount: dailyAmount(streak), streak };
      expected[walletKey(userId)] = JSON.stringify(wallet);
      writes[walletKey(userId)] = JSON.stringify({ balance: wallet.balance + gift.amount });
    }
    if (!await kv.compareAndSet(expected, writes)) throw new Error('Daily gift changed during payment');
    return { gift, firstVisit: firstSession !== undefined };
  });
};
