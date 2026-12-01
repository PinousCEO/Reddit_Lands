/**
 * Thin wrapper around the Reddit (Devvit) client API so the rest of the client
 * also runs as a plain web page. The module is preloaded because
 * requestExpandedMode must be called synchronously inside a trusted click.
 */

import { TEST_PLAYER_HEADER, TEST_PLAYER_PARAM, requestedTestSlot } from '../../shared/api/testPlayers';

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
const TEST_PLAYER_KEY = 'islands.testPlayer';

/** The test player this browser tab plays as (0 = the account itself). Kept per tab, so two tabs can be two players. */
export const testPlayerSlot = (): number => {
  const pageSlot = new URLSearchParams(window.location.hash.slice(1)).get(TEST_PLAYER_PARAM);
  if (pageSlot !== null) return requestedTestSlot(pageSlot) ?? 0;
  try {
    return requestedTestSlot(sessionStorage.getItem(TEST_PLAYER_KEY)) ?? 0;
  } catch {
    return 0;
  }
};

export const setTestPlayerSlot = (slot: number): boolean => {
  const url = new URL(window.location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  fragment.set(TEST_PLAYER_PARAM, String(slot));
  url.hash = fragment.toString();
  try { history.replaceState(history.state, '', url); } catch { /* Some hosts restrict history. */ }
  try {
    if (slot) sessionStorage.setItem(TEST_PLAYER_KEY, String(slot));
    else sessionStorage.removeItem(TEST_PLAYER_KEY);
  } catch { /* The tab URL also carries the choice when storage is unavailable. */ }
  return testPlayerSlot() === slot;
};

/** Keep the chosen test identity on every game request, including through an embedded host proxy. */
export const gameRequest = (path: string, init: RequestInit = {}): Promise<Response> => {
  const slot = new Headers(init.headers).get(TEST_PLAYER_HEADER);
  if (!slot) return fetch(path, init);
  const url = new URL(path, window.location.origin);
  url.searchParams.set(TEST_PLAYER_PARAM, slot);
  return fetch(url.pathname + url.search, init);
};

export const apiHeaders = (): Record<string, string> => {
  const slot = testPlayerSlot();
  if (client) {
    return slot ? { 'x-test-player': String(slot) } : {};
  }
  const params = new URLSearchParams(window.location.search);
  const post = params.get('post');
  const user = params.get('user');
  // ?openland=1 (standalone only) turns land ownership off, as it was before land existed.
  const open = params.get('openland') === '1';
  const players = params.get('testplayers') === '1';
  return { ...(post ? { 'x-dev-post': post } : {}), ...(user ? { 'x-dev-user': user } : {}), ...(open ? { 'x-dev-open-land': '1' } : {}),
    ...(players && { 'x-dev-test-players': '1' }), ...(slot && { [TEST_PLAYER_HEADER]: String(slot) }) };
};
