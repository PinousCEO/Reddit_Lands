import { createRng } from '../core/rng';

const HEADS = ['Willow', 'Peach', 'Clover', 'Honey', 'Marigold', 'Pebble', 'Lark', 'Juniper', 'Saffron', 'Thistle', 'Maple', 'Primrose', 'Sorrel', 'Amber', 'Plum', 'Fennel'];
const TAILS = ['mere', 'cove', 'haven', 'wick', 'stead', 'brook', 'holm', 'reach', 'combe', 'bay', 'rest', 'shore'];

/** Deterministic storybook place name for a seed. The island owner can rename it later. */
export const islandNameFor = (seed: number): string => {
  const rng = createRng(seed ^ 0x51ed270b);
  return `${rng.pick(HEADS)}${rng.pick(TAILS)}`;
};
