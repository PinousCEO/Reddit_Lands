import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AppDeps } from '../app';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import type { IslandDTO } from '../../shared/api/contracts';
import { businessOwnerId } from '../../shared/world/land';
import { getOrCreateWallet, walletKey } from '../services/walletService';
import { withLock, walletLock } from '../services/lock';
import { firstTee, nextGolfPrize, verifiedGolfPoints, type GolfProgress, type GolfClear } from '../../shared/world/harborGolf';
import {
  postcardHeight,
  postcardWidth,
  postcardRequest,
  subjects,
  isPhotoFrame,
  type Postcard,
  type Subject,
} from '../../shared/world/postcards';
import { islandKey } from '../services/islandService';
import { loadAssets } from '../services/marketService';
import { recordGolfClear } from '../services/championService';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const sizeLimit = 145000;
// Accept only the fixed-size JPEG produced by the postcard camera.
function cameraPrint(image: unknown): image is string {
  if (
    typeof image !== 'string' ||
    image.length > sizeLimit ||
    !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image)
  )
    return false;
  let bytes: string;
  try {
    bytes = atob(image.slice(23));
  } catch {
    return false;
  }
  const u = (i: number) => bytes.charCodeAt(i),
    word = (i: number) => (u(i) << 8) + u(i + 1);
  if (word(0) !== 0xffd8 || word(bytes.length - 2) !== 0xffd9) return false;
  for (let i = 2; i + 9 < bytes.length && u(i) === 255; ) {
    const tag = u(i + 1),
      len = word(i + 2);
    if (len < 2 || i + 2 + len > bytes.length) return false;
    if (tag === 0xc0 || tag === 0xc2) return word(i + 5) === postcardHeight && word(i + 7) === postcardWidth;
    if (tag === 0xda) return false;
    i += 2 + len;
  }
  return false;
}
export function harborGamesRoutes(deps: AppDeps) {
  const api = new Hono(),
    kv = deps.kv,
    now = deps.now ?? Date.now;
  // Like the wallet, personal golf progress follows the player across the community's islands.
  type GolfPass = GolfProgress & { last?: { id: string; clear: GolfClear } };
  const passKey = (user: string) => 'golf-pass:v1:' + user;
  const passOf = (raw: string | undefined): GolfPass => raw ? JSON.parse(raw) : firstTee;
  api.get('/golf', async (c) => {
    const { postId, userId } = await deps.getContext(c.req.raw);
    if (!postId) return c.notFound();
    const { level, points } = passOf(userId ? await kv.get(passKey(userId)) : undefined);
    return c.json({ level, points });
  });
  api.post('/golf', bodyLimit({ maxSize: 8192 }), async (c) => {
    const { postId, userId, username } = await deps.getContext(c.req.raw);
    if (!postId || !userId) return c.json({ message: 'Sign in to keep golf prizes.' }, 403);
    const data = await c.req.json().catch(() => null);
    if (!Number.isSafeInteger(data?.level) || data.level < 1 || typeof data.id !== 'string' || !uuid.test(data.id))
      return c.json({ message: 'Open your personal golf pass and play this level.' }, 400);
    const key = passKey(userId);
    return withLock(kv, walletLock(userId), async () => {
      for (let i = 0; i < 8; i++) {
        const raw = await kv.get(key);
        const { level, points, last } = passOf(raw);
        if (data.level < level) {
          const ownReceipt = data.level === level - 1 && last?.id === data.id;
          return c.json({ progress: { level, points }, clear: ownReceipt ? last!.clear : null });
        }
        if (data.level !== level) return c.json({ message: 'Finish your current level first.' }, 409);
        const earned = verifiedGolfPoints(level, data.shots);
        if (earned === null) return c.json({ message: 'Sink the ball to finish this level.' }, 400);
        const progress = { level: level + 1, points: points + earned };
        const target = nextGolfPrize(points);
        const clear: GolfClear = { points: earned };
        const expected: Record<string, string | undefined> = { [key]: raw };
        const writes: Record<string, string> = {};
        if (progress.points >= target.at) {
          clear.prize = target;
          const wallet = await getOrCreateWallet(kv, userId);
          const balance = wallet.balance + target.coins;
          if (!Number.isSafeInteger(balance)) return c.json({ message: 'Your wallet is full.' }, 409);
          expected[walletKey(userId)] = JSON.stringify(wallet);
          writes[walletKey(userId)] = JSON.stringify({ balance });
        }
        writes[key] = JSON.stringify({ ...progress, last: { id: data.id, clear } });
        if (await kv.compareAndSet(expected, writes)) {
          // Played here: the golfer who has got furthest on this island holds its golf crown.
          await recordGolfClear(kv, postId, { id: userId, name: username ?? 'Golfer' }, progress.level - 1, progress.points);
          return c.json({ progress, clear });
        }
      }
      return c.json({ message: 'Your golf pass is busy. Try saving again.' }, 409);
    });
  });
  const albumKey = (post: string, user: string) => 'postcards:' + post + ':' + user;
  api.get('/postcards', async (c) => {
    const { postId, userId } = await deps.getContext(c.req.raw);
    if (!postId) return c.notFound();
    if (!userId) return c.json({ cards: [], now: now() });
    const key = albumKey(postId, userId);
    const ids: string[] = JSON.parse((await kv.get(key)) ?? '[]');
    const values = ids.length ? await kv.getMany(ids.map((id) => key + ':' + id)) : [];
    return c.json({ cards: values.filter(Boolean).map((s) => JSON.parse(s!)), now: now() });
  });
  api.post('/postcards', bodyLimit({ maxSize: sizeLimit + 1500 }), async (c) => {
    const { postId, userId, username } = await deps.getContext(c.req.raw);
    if (!postId || !userId) return c.json({ message: 'Sign in to keep postcards.' }, 403);
    const input = await c.req.json().catch(() => null);
    if (
      !input ||
      typeof input.id !== 'string' ||
      !uuid.test(input.id) ||
      !cameraPrint(input.image) ||
      !Array.isArray(input.subjects) ||
      input.subjects.length > 4 ||
      !input.subjects.every((s: Subject) => subjects.includes(s))
    )
      return c.json({ message: 'Take a new postcard with the island camera.' }, 400);
    const key = albumKey(postId, userId),
      savedAt = now();
    const at =
      Number.isSafeInteger(input.at) && input.at >= savedAt - 86400000 && input.at <= savedAt + 3000
        ? Math.min(savedAt, input.at)
        : savedAt;
    const rawIsland = await kv.get(islandKey(postId));
    if (!rawIsland) return c.notFound();
    const seed = (JSON.parse(rawIsland) as IslandDTO).seed;
    const card: Postcard = {
      id: input.id,
      image: input.image,
      subjects: [...new Set<Subject>(input.subjects)],
      name: username ?? 'Visitor',
      at,
      stamped: postcardRequest(at, seed).every((s) => input.subjects.includes(s)),
    };
    for (let i = 0; i < 8; i++) {
      const raw = await kv.get(key),
        ids: string[] = JSON.parse(raw ?? '[]');
      if (ids.includes(card.id)) {
        const copy = await kv.get(key + ':' + card.id);
        if (copy) return c.json({ card: JSON.parse(copy) });
        continue;
      }
      const next = [card.id, ...ids];
      if (
        await kv.compareAndSet(
          { [key]: raw },
          { [key]: JSON.stringify(next.slice(0, 6)), [key + ':' + card.id]: JSON.stringify(card) },
          next.slice(6).map((id) => key + ':' + id)
        )
      )
        return c.json({ card });
    }
    return c.json({ message: 'The album changed. Try again.' }, 409);
  });
  async function shop(post: string, id: string) {
    const state = islandKey(post),
      biz = 'biz:' + post + ':' + id;
    const [raw, record] = await kv.getMany([state, biz]);
    if (!raw) return null;
    const island: IslandDTO = JSON.parse(raw),
      object = island.objects.find((o) => o.id === id);
    if (!object) return null;
    await loadAssets(kv, [object.assetId]);
    const asset = getBuiltinAsset(object.assetId);
    // A shop hangs its print outside. A photo frame is placed for nothing else.
    const display = !!asset && (isPhotoFrame(asset.id) || (!asset.community && ['building', 'landmark'].includes(asset.category)));
    if (!display) return null;
    const owner = businessOwnerId(object, record ? JSON.parse(record).operatorId : null, island.claims ?? []);
    return { owner, expected: { [state]: raw, [biz]: record }, key: 'shopPostcard:' + post + ':' + id };
  }
  const wallIndex = (post: string) => 'postcardWalls:' + post;
  api.get('/postcard-walls', async (c) => {
    const { postId } = await deps.getContext(c.req.raw);
    if (!postId) return c.notFound();
    const list = JSON.parse((await kv.get(wallIndex(postId))) ?? '{}') as Record<string, string>;
    return c.json({ walls: list });
  });
  api.get('/shop-postcard/:id', async (c) => {
    const { postId } = await deps.getContext(c.req.raw);
    if (!postId) return c.notFound();
    const wall = await shop(postId, c.req.param('id'));
    const pinned = wall?.owner ? JSON.parse((await kv.get(wall.key)) ?? 'null') : null;
    return c.json({ card: pinned && pinned.owner === wall?.owner ? pinned.card : null });
  });
  api.post('/shop-postcard/:id', bodyLimit({ maxSize: 512 }), async (c) => {
    const { postId, userId } = await deps.getContext(c.req.raw);
    if (!postId || !userId) return c.json({ message: 'Sign in to hang a postcard.' }, 403);
    const input = await c.req.json().catch(() => null);
    if (!input || !(input.cardId === null || (typeof input.cardId === 'string' && uuid.test(input.cardId))))
      return c.json({ message: 'Choose a postcard from your album.' }, 400);
    const wall = await shop(postId, c.req.param('id'));
    if (!wall || wall.owner !== userId)
      return c.json({ message: 'Only the current owner may change this frame.' }, 403);
    let pinned = null;
    if (input.cardId) {
      const card = await kv.get(albumKey(postId, userId) + ':' + input.cardId);
      if (!card) return c.json({ message: 'This print is no longer in your album.' }, 404);
      pinned = { owner: userId, card: JSON.parse(card) };
    }
    const index = wallIndex(postId),
      [before, list] = await kv.getMany([wall.key, index]);
    const walls: Record<string, string> = Object.assign(Object.create(null), JSON.parse(list ?? '{}'));
    if (pinned) walls[c.req.param('id')] = pinned.card.id;
    else delete walls[c.req.param('id')];
    const writes: Record<string, string> = { [index]: JSON.stringify(walls) };
    if (pinned) writes[wall.key] = JSON.stringify(pinned);
    const saved = await kv.compareAndSet(
      { ...wall.expected, [wall.key]: before, [index]: list },
      writes,
      pinned ? [] : [wall.key]
    );
    return saved ? c.json({ ok: true }) : c.json({ message: 'The shop changed. Please try again.' }, 409);
  });
  return api;
}
