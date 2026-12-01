import type { CustomCategory } from '../../shared/assets/custom';
import type { AssetDef } from '../../shared/assets/catalog';
import type { GoldPack } from '../../shared/economy/goldPacks';

/** A safe player-facing error and whether a separate worker delivery can retry the same order. */
export class DesignProviderError extends Error {
  constructor(readonly status: number, readonly retryable: boolean, readonly playerMessage: string) {
    super('Studio provider request failed (HTTP ' + status + ')');
  }
}

/**
 * Turns a player's text into raw asset data (a Blueprint for buildings, a
 * ShapeRecipe for everything else). Output is untrusted and always sanitized.
 */
export type DesignReview = { matches: true } | { matches: false; category: CustomCategory; correction: string };
export type AssetGenerator = {
  name: string;
  /** True for the keyword-based stand-in; surfaced in the UI. */
  isMock: boolean;
  /** Resolve request-scoped configuration before reporting a mode or reserving a design. */
  resolve?: () => Promise<AssetGenerator>;
  /** `footprint` is the ground size the player asked for, when they chose one. */
  generate: (prompt: string, category: CustomCategory, footprint?: [number, number], correction?: string, previousCandidate?: AssetDef) => Promise<unknown>;
  /** A fresh judgement on the rendered, sanitized model. Templates have no visual reviewer. */
  review?: (prompt: string, asset: AssetDef) => Promise<DesignReview>;
  /**
   * Proposes what the described thing is ({ category, community }). Untrusted like everything a model
   * returns: the server accepts only known kinds and falls back to its keyword rules otherwise.
   */
  classify?: (prompt: string, footprint?: [number, number]) => Promise<unknown>;
};

/**
 * Premium currency (Reddit Gold) used only to pay for creating assets.
 * It can never be bought with, or converted into, in-game Coins.
 */
export type PaymentProvider = {
  name: string;
  /** True while no real payment backend is connected. */
  sandbox: boolean;
  /** What can be bought with Reddit Gold, when purchases are connected. */
  packs?: readonly GoldPack[];
  balance: (userId: string) => Promise<number>;
  /** A debit to include in the same storage transaction that issues the owner's design. */
  designDebit: (userId: string, amount: number) => Promise<{
    balance: number; expected: Record<string, string | undefined>; writes: Record<string, string>;
  } | null>;
  /** Deducts gold. Returns the new balance, or null if there was not enough. */
  charge: (userId: string, amount: number, ref: string) => Promise<number | null>;
  /** Gives gold back after a failed creation. Returns the new balance. */
  refund: (userId: string, amount: number, ref: string) => Promise<number>;
};
