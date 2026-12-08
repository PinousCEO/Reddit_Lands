import type { AssetDef } from './catalog';

export type CoastalUse = NonNullable<AssetDef['coastalUse']>;
export const coastalPurpose = (use: CoastalUse) => ({
  category: use === 'lodging' ? 'building' as const : use === 'sculpture' ? 'landmark' as const : 'decor' as const,
  coastalUse: use,
});

/** Local Studio preview and immediate terrain hint. A seaside hotel on dry land remains an ordinary hotel. */
export function coastalSubject(prompt: string): CoastalUse | undefined {
  const subject = prompt.normalize('NFC').toLowerCase().split(/\b(?:beside|near|next to|featuring|with)\b|옆에|근처에/u)[0];
  if (/\b(?:poster|sign|miniature|painting|model of|themed)\b|간판|포스터|모형/u.test(subject)) return;
  if (/\b(?:fish farm|aquaculture farm|fish pens?|net pens?|oyster farm|salmon farm)\b|양식장/u.test(subject)) return 'fishery';
  if (!/\b(?:floating|offshore|overwater|over-water|marine|at sea|on (?:the )?water|in the (?:sea|ocean|water))\b|해양|해상|수상|바다\s*(?:위|에)|물\s*위/u.test(subject)) return;
  if (/\b(?:inn|resort|hotel|guesthouse|lodging|bungalow)\b|펜션|호텔|리조트|민박/u.test(subject)) return 'lodging';
  if (/\b(?:sculpture|monument|statue|art installation)\b|조형물|조각상|기념비|동상/u.test(subject)) return 'sculpture';
}

