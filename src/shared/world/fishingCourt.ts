import type { IslandDTO } from '../api/contracts';
import type { Rect } from './editor';

/** Grid coordinates. The fishing trophy stands on its own caisson beyond the last row of plots. */
export function chooseFishingCourt({ grid }: Pick<IslandDTO, 'grid'>): Rect {
  return { x0: Math.floor(grid.w * .46) - 2, y0: grid.h, w: 5, d: 5 };
}
