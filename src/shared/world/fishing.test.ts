import { describe, expect, it } from 'vitest';
import { hooked, planCast } from './fishing';

describe('cast plan timing', () => {
  // Times count from the moment the fish reaches the float; the float lands 0.68 s after the tap.
  const plans = Array.from({ length: 400 }, (_, i) => planCast('timing-' + i));

  it('takes the bait within a few seconds of reaching the float', () => {
    for (const plan of plans) {
      expect(plan.nibbles[0] ?? plan.bite).toBeGreaterThanOrEqual(0.7);
      expect(plan.bite).toBeLessThanOrEqual(1.2 + 4 * 0.62);
      expect(hooked(plan, plan.bite)).toBe(true);
    }
    const mean = plans.reduce((sum, plan) => sum + plan.bite, 0) / plans.length;
    expect(mean).toBeGreaterThan(1.5);
    expect(mean).toBeLessThan(2.4);
  });

  it('keeps each nibble a separate dip of the float before the real bite', () => {
    for (const plan of plans) {
      const contacts = [...plan.nibbles, plan.bite];
      for (let i = 1; i < contacts.length; i++) expect(contacts[i] - contacts[i - 1]).toBeGreaterThanOrEqual(0.42);
    }
  });
});
