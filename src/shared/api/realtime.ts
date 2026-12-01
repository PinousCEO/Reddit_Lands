/** Realtime channel of one island. Channel names may only hold letters, digits and underscores. */
export const islandChannel = (postId: string): string => `island_${postId.replace(/[^a-zA-Z0-9_]/g, '_')}`;

/** "Something on this island changed." Carries no state: whoever hears it re-reads the server. */
export type IslandSignal = { changed: true; by: string | null; at: number };
