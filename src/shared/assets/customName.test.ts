import { expect, it } from 'vitest';
import { makeCustomAsset } from './custom';

const meta = (prompt: string, name?: string) => ({ prompt, creatorId: 'u', creatorName: 'u', ...(name ? { name } : {}) });

it('names a design after the thing, never after the size of its lot', () => {
  expect(makeCustomAsset('gen:a', 'building', null, meta('A 4x3 cafe')).name).toBe('Cafe');
  expect(makeCustomAsset('gen:b', 'building', null, meta('A 4×3 tile flower shop')).name).toBe('Flower Shop');
  expect(makeCustomAsset('gen:c', 'decor', null, meta('a 2 x 2 stone lantern with moss')).name).toBe('Stone Lantern');
  expect(makeCustomAsset('gen:d', 'building', null, meta('a bakery', '3x2 Sunny Bakery')).name).toBe('Sunny Bakery');
});
