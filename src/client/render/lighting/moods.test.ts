import { describe, expect, it } from 'vitest';
import { islandHour } from '../../time';
import { MOODS, moodAtHour, moodNameAtHour } from './moods';

describe('light through the island day', () => {
  it('one island day takes 24 real minutes', () => {
    expect(islandHour(0)).toBe(0);
    expect(islandHour(60_000)).toBeCloseTo(1, 6);
    expect(islandHour(12 * 60_000)).toBeCloseTo(12, 6);
    expect(islandHour(24 * 60_000)).toBe(0);
  });

  it('midday is the day mood, late afternoon turns golden, night is dusk', () => {
    expect(moodNameAtHour(12)).toBe('day');
    expect(moodNameAtHour(18)).toBe('golden');
    expect(moodNameAtHour(6.5)).toBe('golden');
    expect(moodNameAtHour(23)).toBe('dusk');
    expect(moodNameAtHour(2)).toBe('dusk');
    expect(moodAtHour(12).sunIntensity).toBeCloseTo(MOODS.day.sunIntensity, 5);
    expect(moodAtHour(1).glow).toBeCloseTo(MOODS.dusk.glow, 5);
  });

  it('the sun rises in the east, is highest after midday and sets in the west', () => {
    const morning = moodAtHour(7);
    const noon = moodAtHour(12.75);
    const evening = moodAtHour(19);
    expect(morning.sunAzimuth).toBeLessThan(noon.sunAzimuth);
    expect(noon.sunAzimuth).toBeLessThan(evening.sunAzimuth);
    expect(noon.sunElevation).toBeGreaterThan(morning.sunElevation + 15);
    expect(noon.sunElevation).toBeGreaterThan(evening.sunElevation + 15);
  });

  it('never jumps: every value moves a little from one island minute to the next, all day round', () => {
    const step = 1 / 60;
    let prev = moodAtHour(0);
    for (let h = step; h <= 24 + step; h += step) {
      const m = moodAtHour(h);
      // The light keeps to the sky (shadows never flip under the ground) and turns steadily.
      expect(m.sunElevation).toBeGreaterThanOrEqual(9.9);
      const turn = Math.abs((((m.sunAzimuth - prev.sunAzimuth) % 360) + 540) % 360 - 180);
      expect(turn, `azimuth at ${h.toFixed(2)}`).toBeLessThan(1.2);
      expect(Math.abs(m.sunElevation - prev.sunElevation), `elevation at ${h.toFixed(2)}`).toBeLessThan(0.6);
      expect(Math.abs(m.sunIntensity - prev.sunIntensity), `intensity at ${h.toFixed(2)}`).toBeLessThan(0.05);
      expect(Math.abs(m.exposure - prev.exposure)).toBeLessThan(0.01);
      prev = m;
    }
  });
});
