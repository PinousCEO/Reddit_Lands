import { hash2, hashString } from '../../../shared/core/rng';

export const OUTFITS = ['plain', 'sailor', 'gardener', 'rambler', 'staff', 'baker'] as const;
export type Outfit = (typeof OUTFITS)[number] | 'angler';
type Palette = readonly [shirt: string, hat: string, band: string, skin: string, hair: string, shorts: string, stripe: string];
export type Character = { seed: number; id: number; role: 'resident' | 'staff' | 'passenger'; shop?: string };
export type Look = Character & { outfit: Outfit; colors: Palette; scale: number };

const COMPLEXIONS = ['#f2c7a5', '#e9b493', '#dba581', '#c68d6b', '#ab7456', '#895e4a'];
const HAIR = ['#493b39', '#64453b', '#8e5742', '#b28259', '#655e58'];
const STREET: readonly Outfit[] = ['plain', 'rambler', 'sailor', 'gardener', 'baker'];
// Garment, headwear, trim, trousers and woven stripe. Keep each outfit readable from overhead.
type Fabrics = readonly [string, string, string, string, string];
const FABRICS: Record<Outfit, readonly Fabrics[]> = {
  plain: [
    ['#517d83', '#e6c599', '#345c66', '#475568', '#dccfb2'],
    ['#bc806c', '#eacb9a', '#8b594e', '#59566a', '#f3ddae'],
  ],
  sailor: [
    ['#76a4b7', '#fff1d5', '#526a7c', '#384e65', '#f3e7ca'],
    ['#f3e2bd', '#fff1d5', '#526a7c', '#3f6379', '#708d9e'],
  ],
  gardener: [
    ['#e4b873', '#e7bf7e', '#557d69', '#555e51', '#f3dfbc'],
    ['#eee1be', '#dab276', '#6f8260', '#5b6256', '#e2c086'],
  ],
  rambler: [
    ['#a36778', '#edc090', '#8a6b81', '#535b70', '#f1d6bd'],
    ['#638f99', '#e6bd8c', '#516e7b', '#4d606c', '#e5dcca'],
  ],
  staff: [
    ['#507691', '#d28e68', '#385669', '#505762', '#f5daae'],
    ['#72968b', '#c38564', '#4c716b', '#545965', '#f1d1aa'],
  ],
  angler: [
    ['#248f99', '#ff6746', '#255968', '#294653', '#f4eccd'],
    ['#328ba8', '#ff7647', '#304c68', '#283d52', '#fff0d4'],
  ],
  baker: [
    ['#f1e0bf', '#fbebd3', '#a56451', '#635858', '#dbc69e'],
    ['#f5ead2', '#fff0d7', '#5e8792', '#586474', '#b7c6b9'],
  ],
};

export function chibiLook(seed: number, id: number, staff = false): Look {
  const pick = (salt: number, n: number) => Math.floor(hash2(id, salt, seed) * n);
  const outfit = staff ? 'staff' : STREET[pick(12, STREET.length)];
  const options = FABRICS[outfit];
  const [shirt, hat, band, shorts, stripe] = options[pick(11, options.length)];
  return {
    seed, id, role: staff ? 'staff' : 'resident',
    outfit,
    colors: [shirt, hat, band, COMPLEXIONS[pick(13, COMPLEXIONS.length)], HAIR[pick(14, HAIR.length)], shorts, stripe],
    scale: .55 + hash2(id, 15, seed) * .045,
  };
}

export function anglerLook(name: string): Look {
  const look = chibiLook(hashString(name), 3);
  const [shirt, hat, band, pants, trim] = FABRICS.angler[look.seed % FABRICS.angler.length];
  return { ...look, outfit: 'angler', scale: .74,
    colors: [shirt, hat, band, look.colors[3], look.colors[4], pants, trim] };
}
