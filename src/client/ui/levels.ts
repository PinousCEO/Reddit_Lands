import type { BoardDTO } from '../../shared/api/contracts';
import { ISLAND_LEVELS } from '../../shared/economy/progress';
import { t } from '../i18n';
import type { MessageKey } from '../i18n/en';

/** What the island's board says in short, for the tag, the feed card and the board itself. */
export const levelName = (level: number): string => t(`level.${ISLAND_LEVELS[Math.max(0, Math.min(ISLAND_LEVELS.length - 1, level))].id}` as MessageKey);

/** How far along the island is to its next level, 0..1, and what that level is (null at the top). */
export const growthOf = (board: BoardDTO): { next: number | null; goal: number; share: number } => {
  const next = board.level + 1 < ISLAND_LEVELS.length ? board.level + 1 : null;
  if (next === null) return { next, goal: ISLAND_LEVELS[board.level].residents, share: 1 };
  const from = ISLAND_LEVELS[board.level].residents, goal = ISLAND_LEVELS[next].residents;
  return { next, goal, share: Math.max(0, Math.min(1, (board.population - from) / (goal - from))) };
};

/** How many things wait to be collected: met requests, the bonus for all three, and founders' grants. */
export const collectable = (board: BoardDTO | null): number => !board ? 0
  : board.requests.filter(r => !r.claimed && r.progress >= r.target).length + board.grants.length
    + (board.requests.length > 0 && !board.bonus.claimed && board.requests.every(r => r.progress >= r.target) ? 1 : 0);
