import type { EconomyDTO, IslandDTO, WalletDTO } from '../../shared/api/contracts';
import { MAX_GRADE, countSales, freshGrade, gradeCost, gradeNeed, mayMoveUp, movedUp, type GradeRecord } from '../../shared/economy/grades';
import type { KeyValueStore } from '../ports/kv';
import { walletLock, withLock } from './lock';
import { getOrCreateWallet, walletKey } from './walletService';

/**
 * Shop grades: the stars a shop has earned and how full its gauge is (see shared/economy/grades.ts).
 * The gauge is filled from the settled books each time they are read. Call under the island lock, after settling.
 */
export const gradeKey = (postId: string, objectId: string): string => `grade:${postId}:${objectId}`;

const parse = (raw: string | undefined): GradeRecord => {
  if (!raw) return freshGrade();
  try {
    const v = JSON.parse(raw) as GradeRecord;
    if (!Number.isInteger(v.grade) || v.grade < 1 || v.grade > MAX_GRADE || !Number.isFinite(v.progress) || v.progress < 0) return freshGrade();
    const mark = v.mark && Number.isSafeInteger(v.mark.day) && Number.isFinite(v.mark.sales) ? { day: v.mark.day, sales: v.mark.sales } : null;
    return { grade: v.grade, progress: v.progress, mark };
  } catch {
    return freshGrade();
  }
};

/** The grade of each of these places (1 for one that has none yet). */
export const readGrades = async (kv: KeyValueStore, postId: string, objectIds: readonly string[]): Promise<Map<string, number>> => {
  const out = new Map<string, number>();
  if (objectIds.length === 0) return out;
  const stored = await kv.getMany(objectIds.map(id => gradeKey(postId, id)));
  objectIds.forEach((id, i) => out.set(id, parse(stored[i]).grade));
  return out;
};

/** Fills every open shop's gauge with the sales made since the books were last read, and returns the books with the gauges in them. */
export const noteShopSales = async (kv: KeyValueStore, postId: string, economy: EconomyDTO): Promise<EconomyDTO> => {
  const shops = economy.places.filter(p => p.licensed);
  if (shops.length === 0) return economy;
  const keys = shops.map(p => gradeKey(postId, p.objectId));
  const stored = await kv.getMany(keys);
  const expected: Record<string, string | undefined> = {};
  const writes: Record<string, string> = {};
  const gauges = new Map<string, GradeRecord>();
  shops.forEach((p, i) => {
    const before = parse(stored[i]);
    // The gauge belongs to the building: it counts the place's whole day, whoever ran it, and survives a sale.
    const after = countSales(before, economy.day, p.placeSalesToday, p.placeSalesYesterday);
    gauges.set(p.objectId, after);
    const next = JSON.stringify(after);
    if (next !== stored[i]) {
      expected[keys[i]] = stored[i];
      writes[keys[i]] = next;
    }
  });
  // Somebody else read the books in the same moment: their count stands, and this view shows it on the next look.
  if (Object.keys(writes).length && !await kv.compareAndSet(expected, writes)) return economy;
  return {
    ...economy,
    places: economy.places.map(p => {
      const gauge = gauges.get(p.objectId);
      if (!gauge) return p;
      const need = gradeNeed(gauge.grade);
      return { ...p, grade: gauge.grade, gradeProgress: need === null ? 0 : Math.min(need, gauge.progress), gradeNeed: need, gradeCost: gradeCost(gauge.grade) };
    }),
  };
};

export type GradeRaised = { ok: true; wallet: WalletDTO; paid: number; grade: number }
  | { ok: false; code: 'bad_request' | 'forbidden' | 'insufficient_funds'; message: string };

/** Moves a shop up a grade: only its operator, only with a full gauge, and for the fee. The star and the Coins change together. */
export const raiseGrade = async (kv: KeyValueStore, island: IslandDTO, economy: EconomyDTO, userId: string, objectId: unknown): Promise<GradeRaised> => {
  const place = typeof objectId === 'string' ? economy.places.find(p => p.objectId === objectId) : undefined;
  if (!place) return { ok: false, code: 'bad_request', message: 'There is no such shop here.' };
  if (!place.licensed || place.operatorId !== userId) return { ok: false, code: 'forbidden', message: 'Only whoever runs the shop may move it up.' };
  const key = gradeKey(island.id, place.objectId);
  const raw = await kv.get(key);
  const record = parse(raw);
  const cost = gradeCost(record.grade);
  if (cost === null) return { ok: false, code: 'forbidden', message: 'This shop already has every star.' };
  if (!mayMoveUp(record)) return { ok: false, code: 'forbidden', message: 'The gauge is not full yet: serve more guests first.' };
  const after = JSON.stringify(movedUp(record));
  const wallet = await withLock(kv, walletLock(userId), async () => {
    const purse = await getOrCreateWallet(kv, userId);
    if (purse.balance < cost) return null;
    const next = { balance: purse.balance - cost };
    if (!await kv.compareAndSet({ [key]: raw, [walletKey(userId)]: JSON.stringify(purse) }, { [key]: after, [walletKey(userId)]: JSON.stringify(next) }))
      throw new Error('Grade changed during payment');
    return next;
  });
  if (!wallet) return { ok: false, code: 'insufficient_funds', message: 'Not enough Coins to move up a grade.' };
  return { ok: true, wallet, paid: cost, grade: record.grade + 1 };
};
