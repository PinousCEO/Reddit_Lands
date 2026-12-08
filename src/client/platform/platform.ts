/**
 * Thin wrapper around the Reddit (Devvit) client API so the rest of the client
 * also runs as a plain web page. The module is preloaded because
 * requestExpandedMode must be called synchronously inside a trusted click.
 */


type DevvitClient = typeof import('@devvit/web/client');

let client: DevvitClient | null = null;

export const platformReady: Promise<void> = import('@devvit/web/client')
  .then((m) => {
    // Outside Reddit the module loads but has no post context.
    try {
      if (m.context && m.context.postId) client = m;
    } catch {
      client = null;
    }
  })
  .catch(() => {
    client = null;
  });

export const isReddit = (): boolean => client !== null;

/** Opens a page outside the game: through Reddit inside a post, a new tab elsewhere. */
export const openLink = (url: string): void => {
  if (client) {
    try { client.navigateTo(url); return; } catch { /* fall through to a tab */ }
  }
  window.open(url, '_blank', 'noopener');
};

/** Opens the full game. Must be called directly from a click handler. */
export const enterGame = (event: MouseEvent, islandId?: string, objectId?: string): void => {
  const params = new URLSearchParams(window.location.search);
  if (objectId) params.set('visit', objectId);
  if (islandId && client) {
    try {
      const key = `islands.visit.${islandId}`;
      if (objectId) localStorage.setItem(key, JSON.stringify({ objectId, at: Date.now() }));
      else localStorage.removeItem(key);
    } catch { /* The island can still open when storage is unavailable. */ }
  }
  if (client) {
    client.requestExpandedMode(event, 'game');
    return;
  }
  window.location.href = `game.html?${params}`;
};

/**
 * Hears "this island changed" from the server (Reddit only). Returns a function that stops listening.
 * Standalone has no realtime service; the regular poll covers it there.
 */
export const onIslandChanged = (channel: string, viewerId: string | null, heard: () => void): (() => void) => {
  if (!client) return () => undefined;
  const devvit = client;
  try {
    devvit.connectRealtime<{ changed: true; by: string | null; at: number }>({
      channel,
      onMessage: (message) => {
        // What this player did is already on their screen.
        if (message.by !== null && message.by === viewerId) return;
        heard();
      },
    });
    return () => {
      try {
        devvit.disconnectRealtime(channel);
      } catch { /* Already closed. */ }
    };
  } catch (error) {
    console.error('Realtime is unavailable', error);
    return () => undefined;
  }
};

/** Buys a Gold pack with Reddit Gold (Reddit only). True once Reddit reports the order as paid. */
export const purchaseGold = async (sku: string): Promise<boolean> => {
  if (!client) return false;
  const result = await client.purchase(sku);
  return result.status === client.OrderResultStatus.STATUS_SUCCESS;
};

export const takeVisit = (islandId: string): string | null => {
  const url = new URL(window.location.href);
  const visit = url.searchParams.get('visit');
  if (visit) {
    url.searchParams.delete('visit');
    history.replaceState(null, '', url);
    return visit;
  }
  try {
    const key = `islands.visit.${islandId}`;
    const raw = localStorage.getItem(key);
    localStorage.removeItem(key);
    const pending = raw && JSON.parse(raw);
    return pending && Date.now() - pending.at < 120_000 ? pending.objectId : null;
  } catch { return null; }
};

/** In standalone mode ?post=<id> selects the island and ?user=<name> selects who you are. */
export const gameRequest = (path: string, init: RequestInit = {}): Promise<Response> => fetch(path, init);

export const apiHeaders = (): Record<string, string> => {
  if (client) return {};
  const params = new URLSearchParams(window.location.search);
  const post = params.get('post');
  const user = params.get('user');
  // ?openland=1 (standalone only) turns land ownership off, as it was before land existed.
  const open = params.get('openland') === '1';
  return { ...(post ? { 'x-dev-post': post } : {}), ...(user ? { 'x-dev-user': user } : {}), ...(open ? { 'x-dev-open-land': '1' } : {}) };
};
