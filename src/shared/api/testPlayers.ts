/**
 * Test players: extra identities a moderator of a small test community can play as, so that
 * two-player situations (a neighbour's building appearing, buying from each other) can be tried
 * with one Reddit account in two browser tabs. They are separate players in every respect:
 * own wallet, own land, own buildings. Whether a caller may use them is decided by the server.
 */
export const TEST_PLAYER_HEADER = 'x-test-player';
export const TEST_PLAYER_PARAM = 'landsPlayer';
export const TEST_PLAYER_SLOTS: readonly number[] = [2, 3];
/** Only communities below this size offer test players (Reddit's own limit for unpublished test apps). */
export const TEST_PLAYER_MAX_MEMBERS = 200;

export type Identity = { userId: string; username: string };

/** The slot a request asks for, or null when it asks for none or for one that does not exist. */
export const requestedTestSlot = (header: string | null | undefined): number | null => {
  const slot = Number(header);
  return header && TEST_PLAYER_SLOTS.includes(slot) ? slot : null;
};

/** Called after the platform has established that this Reddit user may use test slots. */
export const requestTestPlayer = (request: Request): number | null =>
  requestedTestSlot(new URL(request.url).searchParams.get(TEST_PLAYER_PARAM) ?? request.headers.get(TEST_PLAYER_HEADER));

/** The identity of test player `slot` of a real account. It can never equal a real Reddit id (those are base 36 after "t2_"). */
export const testIdentity = (real: Identity, slot: number): Identity => ({
  userId: `t2_test${slot}-${real.userId.replace(/^t2_/, '')}`,
  username: `${real.username}_player${slot}`,
});
