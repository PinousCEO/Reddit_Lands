/**
 * Game Gold sold for Reddit Gold. The SKUs and prices must match `payments.products` in devvit.json,
 * and `price` must be one of the tiers Reddit allows (5, 25, 50, 100, 150, 200, 250, ...).
 * Game Gold only pays for creating designs; it is never converted to or from Coins.
 */
export type GoldPack = { sku: string; /** Game Gold delivered. */ gold: number; /** Price in Reddit Gold. */ price: number };

export const GOLD_PACKS: readonly GoldPack[] = [
  { sku: 'studio_gold_50', gold: 50, price: 50 },
  { sku: 'studio_gold_150', gold: 150, price: 100 },
  { sku: 'studio_gold_500', gold: 500, price: 250 },
];

export const goldPack = (sku: string): GoldPack | undefined => GOLD_PACKS.find((p) => p.sku === sku);
