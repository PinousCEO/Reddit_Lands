import type { LoanDTO, WalletDTO } from '../../shared/api/contracts';
import type { KeyValueStore } from '../ports/kv';
import { walletLock, withLock } from './lock';
import type { ServiceError } from './marketService';
import { getOrCreateWallet, walletKey } from './walletService';

/**
 * A loan from the island bank: Coins now, paid back with simple interest for
 * every real day it stays open. It lets a player build a second shop before
 * the first has paid for it. While a loan is open, part of everything the
 * player's businesses earn goes to the bank first, so a debt cannot simply be
 * left standing.
 * Storage: loan:{userId} = { principal, day }.
 */
export const LOAN = { limit: 5000, step: 500, interestPercentPerDay: 3, withheldPercent: 30 } as const;

const DAY_MS = 86_400_000;
type Stored = { principal: number; day: number; carry?: number };

const fail = (code: ServiceError['code'], message: string): ServiceError => ({ ok: false, code, message });
const dayOf = (now: number): number => Math.floor(now / DAY_MS);

const read = async (kv: KeyValueStore, userId: string): Promise<Stored | null> => {
  const raw = await kv.get(`loan:${userId}`);
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<Stored> | null;
    return v && Number.isSafeInteger(v.principal) && Number.isSafeInteger(v.day) && (v.principal as number) > 0 ? { principal: v.principal as number, day: v.day as number, carry: v.carry && Number.isInteger(v.carry) && v.carry>0 && v.carry<100 ? v.carry : 0 } : null;
  } catch {
    return null;
  }
};

/** What is owed today: the principal plus interest for each day since it was last settled. */
const owedOf = (loan: Stored | null, now: number): number => (loan ? Math.ceil(loan.principal * (1 + (LOAN.interestPercentPerDay / 100) * Math.max(0, dayOf(now) - loan.day))) : 0);

const writeWithWallet = async (kv: KeyValueStore, userId: string, owed: number, now: number, before: WalletDTO, after: WalletDTO): Promise<void> => {
  const debt = `loan:${userId}`, purse = walletKey(userId);
  const writes: Record<string, string> = { [purse]: JSON.stringify(after) };
  if (owed > 0) {
    const carry = (await read(kv,userId))?.carry;
    writes[debt] = JSON.stringify({ principal:owed, day:dayOf(now), ...(carry ? {carry} : {}) });
  }
  if (!await kv.compareAndSet({ [purse]: JSON.stringify(before) }, writes, owed > 0 ? [] : [debt]))
    throw new Error('Wallet changed during loan payment');
};

const dto = (owed: number): LoanDTO => ({ owed, limit: LOAN.limit, step: LOAN.step, interestPercentPerDay: LOAN.interestPercentPerDay, withheldPercent: LOAN.withheldPercent });

export const getLoan = async (kv: KeyValueStore, userId: string, now: number): Promise<LoanDTO> => dto(owedOf(await read(kv, userId), now));

export type LoanResult = { ok: true; wallet: WalletDTO; loan: LoanDTO } | ServiceError;

export const takeLoan = async (kv: KeyValueStore, userId: string, input: { amount?: unknown }, now: number): Promise<LoanResult> => {
  const amount = input.amount;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < LOAN.step || amount % LOAN.step !== 0) return fail('bad_request', `Borrow in steps of ${LOAN.step}.`);
  return withLock(kv, walletLock(userId), async () => {
    const owed = owedOf(await read(kv, userId), now);
    if (owed + amount > LOAN.limit) return fail('forbidden', `The bank lends up to ${LOAN.limit} in all.`);
    const wallet = await getOrCreateWallet(kv, userId);
    const next = { balance: wallet.balance + amount };
    await writeWithWallet(kv, userId, owed + amount, now, wallet, next);
    return { ok: true as const, wallet: next, loan: dto(owed + amount) };
  });
};

/** Pays back as much as the wallet allows (or `amount`, if smaller). */
export const repayLoan = async (kv: KeyValueStore, userId: string, input: { amount?: unknown }, now: number): Promise<LoanResult> =>
  withLock(kv, walletLock(userId), async () => {
    const owed = owedOf(await read(kv, userId), now);
    if (owed <= 0) return fail('bad_request', 'There is nothing to pay back.');
    const wallet = await getOrCreateWallet(kv, userId);
    const wanted = typeof input.amount === 'number' && Number.isSafeInteger(input.amount) && input.amount > 0 ? input.amount : owed;
    const pay = Math.min(owed, wallet.balance, wanted);
    if (pay <= 0) return fail('insufficient_funds', 'No Coins to pay back with.');
    const next = { balance: wallet.balance - pay };
    await writeWithWallet(kv, userId, owed - pay, now, wallet, next);
    return { ok: true as const, wallet: next, loan: dto(owed - pay) };
  });

/** Called under the wallet lock, included in the same commit as the payout. */
export const incomeWithholding = async (kv: KeyValueStore, userId: string, income: number, now: number) => {
  const loan = await read(kv, userId);
  if (!loan || income <= 0 || loan.day > dayOf(now)) return { kept: 0, next: null };
  const owed = owedOf(loan, now);
  const percentCoins = income * LOAN.withheldPercent + (loan.carry ?? 0);
  const kept = Math.min(owed,Math.floor(percentCoins/100));
  const carry = percentCoins % 100;
  const remainder = owed - kept;
  return { kept, next: remainder ? JSON.stringify({ principal: remainder, day: dayOf(now), ...(carry ? {carry} : {}) }) : null };
};
