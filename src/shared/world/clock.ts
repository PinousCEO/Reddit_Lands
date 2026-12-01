/** The visible island clock completes a day every 24 real minutes. */
export const ISLAND_DAY_MS = 24 * 60 * 1000;
export const islandHour = (nowMs: number): number => ((nowMs % ISLAND_DAY_MS) / ISLAND_DAY_MS) * 24;
