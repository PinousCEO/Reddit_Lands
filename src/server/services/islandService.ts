import type { IslandDTO, SaveIslandRequest } from '../../shared/api/contracts';
import { GAME_CONFIG } from '../../shared/config/gameConfig';
import { hashString } from '../../shared/core/rng';
import { generateIsland } from '../../shared/world/islandGenerator';
import { chooseFishingCourt } from '../../shared/world/fishingCourt';
import { islandNameFor } from '../../shared/world/islandNames';
import { editCost, validateEdit } from '../../shared/world/editor';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import { MAX_CLAIM_SIDE, MAX_TILES_PER_PLAYER, canClaim, checkEditOnOwnLand, newLandIn, type Claim } from '../../shared/world/land';
import { decodeGrid, encodeGrid, type TerrainGrid } from '../../shared/world/terrain';
import type { KeyValueStore } from '../ports/kv';

/**
 * Island (post-scope) persistence. One Reddit post owns exactly one island.
 * Key layout is documented in ARCHITECTURE.md ("Storage keys").
 */

export const islandKey = (postId: string): string => `island:${postId}:state`;
export const ISLAND_COUNT_KEY = 'world:islandCount';
/** The name an island's post was given when it was made. The island takes it when it is first opened. */
export const islandNameKey = (postId: string): string => `island:${postId}:name`;

/** An island's name as people may write it: one line, no markup, 2 to 32 characters. Null when it is not a name. */
export const cleanIslandName = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const name = raw.normalize('NFC').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  return name.length >= 2 && [...name].length <= 32 ? name : null;
};

const isIslandDTO = (v: unknown): v is IslandDTO => {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === 'string' && typeof o.seed === 'number' && typeof o.grid === 'object' && o.grid !== null && Array.isArray(o.objects);
};

export const createIsland = (postId: string, now: number, name?: string | null): IslandDTO => {
  const seed = hashString(postId);
  const gen = generateIsland({ seed, size: GAME_CONFIG.island.size, preset: GAME_CONFIG.island.newIslandPreset });
  return {
    id: postId,
    // The name its post was given. Only an island nobody named (a test island, an old post) falls back to a made-up one.
    name: cleanIslandName(name) ?? islandNameFor(seed),
    seed,
    grid: encodeGrid(gen.grid),
    objects: gen.objects,
    createdAt: now,
    revision: 1,
    rulesVersion: GAME_CONFIG.rulesVersion,
  };
};

export const loadIsland = async (kv: KeyValueStore, postId: string): Promise<IslandDTO | null> => {
  const raw = await kv.get(islandKey(postId));
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isIslandDTO(parsed)) return null;
    decodeGrid(parsed.grid); // throws on corrupt terrain
    return parsed;
  } catch {
    return null;
  }
};

/**
 * Returns the island of a post, creating it on first visit. Safe under
 * concurrent first visits: creation is deterministic from the post id and
 * written with set-if-absent, and the stored copy is always the one returned.
 */
async function reserveCourt(kv: KeyValueStore, island: IslandDTO): Promise<IslandDTO> {
  const key = islandKey(island.id);
  const offshore = (live: IslandDTO) => {
    const saved = live.grid.fishingCourt, site = chooseFishingCourt(live);
    return saved && saved.x0 === site.x0 && saved.y0 === site.y0 && saved.w === site.w && saved.d === site.d;
  };
  if (offshore(island)) return island;
  for (let attempt = 0; attempt < 8; attempt++) {
    const raw = await kv.get(key);
    if (!raw) throw Error('Island disappeared during fishing monument placement');
    const live: IslandDTO = JSON.parse(raw);
    if (offshore(live)) return live;
    const next = { ...live, revision: live.revision + (live.grid.fishingCourt ? 1 : 0), grid: { ...live.grid, fishingCourt: chooseFishingCourt(live) } };
    if (await kv.compareAndSet({ [key]: raw }, { [key]: JSON.stringify(next) })) return next;
  }
  throw Error('Island changed during fishing monument placement');
}
export const getOrCreateIsland = async (kv: KeyValueStore, postId: string, now: number): Promise<IslandDTO> => {
  const existing = await loadIsland(kv, postId);
  if (existing) return reserveCourt(kv,existing);
  const fresh = createIsland(postId, now, await kv.get(islandNameKey(postId)));
  const wrote = await kv.setIfAbsent(islandKey(postId), JSON.stringify(fresh));
  if (wrote) await kv.incrBy(ISLAND_COUNT_KEY, 1);
  const stored = await loadIsland(kv, postId);
  if (stored) return reserveCourt(kv,stored);
  // The stored value was unreadable (corrupt): replace it with a fresh island.
  await kv.set(islandKey(postId), JSON.stringify(fresh));
  return reserveCourt(kv,fresh);
};

export type EditPlan =
  | { ok: true; next: IslandDTO; cost: number }
  | { ok: false; code: 'conflict' | 'bad_request' | 'invalid_edit' | 'forbidden'; details: string[] };

const cleanObjects = (raw: unknown): PlacedObject[] | null => {
  if (!Array.isArray(raw)) return null;
  const out: PlacedObject[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    const o = item as Record<string, unknown>;
    if (typeof o.id !== 'string' || typeof o.assetId !== 'string') return null;
    if (typeof o.x !== 'number' || typeof o.z !== 'number' || typeof o.rot !== 'number' || typeof o.scale !== 'number') return null;
    // Copy only known fields: nothing else from the client is ever stored.
    out.push({ id: o.id, assetId: o.assetId, x: o.x, z: o.z, rot: o.rot, scale: o.scale });
  }
  return out;
};

/**
 * Validates a submitted edit against the stored island and prices it.
 * Pure: it writes nothing. The caller charges the wallet and stores `next`.
 */
export const planIslandEdit = (current: IslandDTO, body: unknown, userId: string, landRules = true, builderName?: string): EditPlan => {
  if (!body || typeof body !== 'object') return { ok: false, code: 'bad_request', details: ['missing body'] };
  const req = body as Partial<SaveIslandRequest>;
  if (req.revision !== current.revision) return { ok: false, code: 'conflict', details: ['the island changed since you started editing'] };
  const objects = cleanObjects(req.objects);
  let grid: TerrainGrid;
  try {
    if (!req.grid || typeof req.grid !== 'object' || typeof req.grid.t !== 'string') throw new Error('grid');
    grid = decodeGrid({ w: req.grid.w, h: req.grid.h, t: req.grid.t, fishingCourt: current.grid.fishingCourt });
  } catch {
    return { ok: false, code: 'bad_request', details: ['invalid terrain'] };
  }
  if (!objects) return { ok: false, code: 'bad_request', details: ['invalid objects'] };
  // Ownership is decided here, never by the client: existing objects keep
  // their owner, new ones belong to the builder.
  const previous = new Map(current.objects.map((o) => [o.id, o]));
  for (const o of objects) {
    const before = previous.get(o.id);
    const owner = before ? before.owner : userId;
    if (owner) o.owner = owner;
    const ownerName = before ? before.ownerName : builderName;
    if (owner && ownerName) o.ownerName = ownerName;
    // A normal save cannot invent or reprice a listing. A move or replacement withdraws the old offer.
    if (before?.sale && before.assetId === o.assetId && before.x === o.x && before.z === o.z && before.scale === o.scale && before.rot === o.rot) o.sale = before.sale;
    // Storeys are bought, not sent: an object keeps the floors it has (unless it became a different design).
    if (before?.floors && before.assetId === o.assetId) o.floors = before.floors;
  }
  // What another player built may not be moved, changed or removed.
  const submitted = new Map(objects.map((o) => [o.id, o]));
  for (const before of current.objects) {
    if (current.rental?.objectId === before.id) {
      const retained = submitted.get(before.id);
      if (!retained || retained.assetId !== before.assetId || retained.x !== before.x || retained.z !== before.z ||
        retained.rot !== before.rot || retained.scale !== before.scale)
        return { ok:false,code:'forbidden',details:['This lodge is reserved for daily rentals.'] };
    }
    const owner = before.owner ?? before.sale?.sellerId;
    if (!owner || owner === userId) continue;
    const now = submitted.get(before.id);
    if (!now || now.assetId !== before.assetId || now.x !== before.x || now.z !== before.z || now.rot !== before.rot || now.scale !== before.scale) {
      return { ok: false, code: 'forbidden', details: ['you can only change what you built'] };
    }
  }
  const before = { grid: decodeGrid(current.grid), objects: current.objects };
  if (landRules) {
    const offLand = checkEditOnOwnLand(before, { grid, objects }, current.claims ?? [], userId);
    if (offLand.length) return { ok: false, code: 'forbidden', details: offLand };
  }
  const errors = validateEdit(before, { grid, objects });
  if (errors.length) return { ok: false, code: 'invalid_edit', details: errors.slice(0, 10) };
  return {
    ok: true,
    cost: editCost(current.objects, objects, userId),
    next: { ...current, grid: encodeGrid(grid), objects, revision: current.revision + 1 },
  };
};

/** Gives an island a new name. Call under the island lock. Returns the island, or null when the name is not usable or there is no island yet. */
export const renameIsland = async (kv: KeyValueStore, postId: string, raw: unknown): Promise<IslandDTO | null> => {
  const name = cleanIslandName(raw);
  if (!name) return null;
  await kv.set(islandNameKey(postId), name);
  const island = await loadIsland(kv, postId);
  if (!island) return null;
  const renamed = { ...island, name };
  await kv.set(islandKey(postId), JSON.stringify(renamed));
  return renamed;
};

export const storeIsland = async (kv: KeyValueStore, island: IslandDTO): Promise<void> => {
  await kv.set(islandKey(island.id), JSON.stringify(island));
};

export type LandPlan = { ok: true; next: IslandDTO; price: number; /** What was marked, and how many of its tiles are new. */ rect: { x0: number; y0: number; w: number; d: number }; tiles: number } | { ok: false; code: 'conflict' | 'bad_request' | 'forbidden'; message: string };

const LAND_MESSAGES: Record<string, string> = {
  size: `A purchase can be at most ${MAX_CLAIM_SIDE} × ${MAX_CLAIM_SIDE} tiles.`,
  bounds: 'That reaches past the edge of the island.',
  taken: 'Part of that land already belongs to someone.',
  occupied: 'Something that is not yours stands there.',
  limit: `This purchase would exceed your limit of ${MAX_TILES_PER_PLAYER} tiles on this island.`,
  owned: 'All of that land is already yours.',
};

/** Validates a land purchase and prices it. Pure: the caller charges the wallet and stores `next`. */
export const planLandPurchase = (current: IslandDTO, body: unknown, user: { id: string; name: string }): LandPlan => {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  // No revision is asked for: on an island many people build on, something always changed a moment ago.
  // The purchase is checked against the island as it is now, and the caller commits it atomically.
  const n = (v: unknown): number => (typeof v === 'number' ? v : NaN);
  const rect = { x0: n(b.x0), y0: n(b.y0), w: n(b.w), d: n(b.d) };
  const claims = current.claims ?? [];
  const check = canClaim(current.grid.w, current.objects, claims, rect, user.id, current.grid.fishingCourt);
  if (!check.ok) return { ok: false, code: check.reason === 'size' ? 'bad_request' : 'forbidden', message: LAND_MESSAGES[check.reason] };
  // Where the marked rectangle runs over land this player already has, only the rest is added (as one or more pieces).
  const added: Claim[] = newLandIn(claims, user.id, rect).map((piece, i) => ({ id: `c${claims.length + 1 + i}_${current.revision}`, owner: user.id, ownerName: user.name, ...piece }));
  return { ok: true, price: check.price, rect, tiles: check.tiles, next: { ...current, claims: [...claims, ...added], revision: current.revision + 1 } };
};
