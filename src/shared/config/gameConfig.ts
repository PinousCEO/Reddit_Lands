import type { IslandPreset } from '../world/islandGenerator';

/**
 * Tunable game constants. Nothing here is a secret; it ships to the client.
 * The project name is intentionally a single placeholder value.
 */
export const GAME_CONFIG = {
  /** Working title. Change here only; never hardcode a name elsewhere. */
  displayName: 'Lands',
  /** Bumped whenever economy / validation rules change (see ECONOMY_RULES.md). */
  rulesVersion: 1,
  island: {
    size: 40,
    /**
     * Phase 1 uses the showcase hamlet so the art direction can be judged.
     * Switch to 'pristine' when plot merging (Phase 2) lands.
     */
    newIslandPreset: 'showcase' as IslandPreset,
  },
  plot: {
    /** Starting plot edge length in tiles. */
    size: 8,
  },
  wallet: {
    startingCoins: 5000,
    startingGold: 100,
  },
} as const;
