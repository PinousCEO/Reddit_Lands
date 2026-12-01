import type { IslandDTO } from '../../shared/api/contracts';
import type { GuestbookResponse, GuestbookTarget, MailInboxResponse, MailMessageDTO, MailThreadDTO, MailThreadResponse } from '../../shared/api/parcelSocial';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { businessOwnerId, ownerAt, type Claim } from '../../shared/world/land';
import type { KeyValueStore } from '../ports/kv';
import { islandKey } from './islandService';
import { loadAssets } from './marketService';

export type SocialPlayer = { id: string; name: string };
type Input = Record<string, unknown>;
type Thread = Pick<MailThreadDTO, 'id' | 'postId' | 'claimId' | 'objectId' | 'location' | 'askingPrice'> & {
  members: [SocialPlayer, SocialPlayer];
  count: number;
  last: MailMessageDTO;
};
const key = (...parts: (string | number)[]) => ['social', ...parts.map(p => encodeURIComponent(String(p)))].join(':');
const threadKey = (id: string) => key('thread', id);
const indexKey = (id: string) => key('inbox', id);
const readKey = (threadId: string, reader: string) => key('read', threadId, reader);
const messageKey = (threadId: string, number: number) => key('message', threadId, number);
const PAGE = 50;
const parse = <T>(value: string | undefined, fallback: T): T => value === undefined ? fallback : JSON.parse(value) as T;
const stored = <T>(raw: string | undefined): T => {
  if (raw === undefined) throw new Error('A correspondence index references a missing record.');
  return JSON.parse(raw) as T;
};
const statuses = { unauthorized: 401, forbidden: 403, not_found: 404, bad_request: 400, conflict: 409, no_post: 400 } as const;
export class SocialError extends Error {
  constructor(readonly code: keyof typeof statuses, message: string) { super(message); }
  get status() { return statuses[this.code]; }
}
const missing = () => new SocialError('not_found', 'This conversation or place is unavailable.');
const bad = (message: string) => new SocialError('bad_request', message);

/** Add the request receipt, signed content and all indexes in one commit. The
 * watched deed/business also prevents routing to yesterday's owner during a sale. */
class Changes {
  expected: Record<string, string | undefined> = {};
  writes: Record<string, string> = {};
  constructor(private kv: KeyValueStore) {}
  async read<T>(name: string, fallback: T): Promise<T> {
    if (!(name in this.expected)) this.expected[name] = await this.kv.get(name);
    return parse(this.expected[name], fallback);
  }
  set(name: string, value: unknown) { this.writes[name] = JSON.stringify(value); }
}

const transact = async <T>(kv: KeyValueStore, run: (changes: Changes) => Promise<T>): Promise<T> => {
  for (let attempt = 0; attempt < 8; attempt++) {
    const changes = new Changes(kv);
    const result = await run(changes);
    if (!Object.keys(changes.writes).length || await kv.compareAndSet(changes.expected, changes.writes)) return result;
  }
  throw new SocialError('conflict', 'This conversation changed. Please send again.');
};

const compose = (player: SocialPlayer, input: Input, at: number, empty = false): MailMessageDTO => {
  if (typeof input.requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(input.requestId)) throw bad('A message ID is required.');
  if (typeof input.text !== 'string') throw bad('Enter a message.');
  const text = input.text.trim();
  if ((!empty && !text.length) || text.length > 600 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(text)) throw bad('Enter up to 600 characters.');
  return { id: player.id + ':' + input.requestId, senderId: player.id, senderName: player.name, text, at };
};

type Receipt = { signature: string; threadId?: string };
const receipt = async (changes: Changes, name: string, signature: string) => {
  const seen = await changes.read<Receipt | null>(name, null);
  if (seen && seen.signature !== signature) throw new SocialError('conflict', 'This message ID was already used.');
  return seen;
};
const parcel = (island: IslandDTO | null, id: unknown): Claim => {
  const claim = island?.claims?.find(c => c.id === id);
  if (!claim) throw missing();
  return claim;
};
const label = (c: Claim) => `${c.w} × ${c.d} plot at (${c.x0}, ${c.y0})`;
const shopContact = async (kv: KeyValueStore, changes: Changes, island: IslandDTO, objectId: string) => {
  const object = island.objects.find(o => o.id === objectId);
  if (!object) throw missing();
  await loadAssets(kv, [object.assetId]);
  const asset = getBuiltinAsset(object.assetId);
  if (asset?.category !== 'building' && asset?.category !== 'landmark') throw missing();
  const record = asset.community ? null : await changes.read<{operatorId: string; operatorName: string} | null>(`biz:${island.id}:${object.id}`, null);
  const claim = ownerAt(island.claims ?? [], Math.floor(object.x), Math.floor(object.z));
  const id = businessOwnerId(object, record?.operatorId, island.claims ?? []);
  if (!id) return { claim, location: asset.name, recipient: null };
  const name = record?.operatorId === id ? record.operatorName
    : object.owner === id && object.ownerName ? object.ownerName
    : claim?.owner === id ? claim.ownerName : id;
  return { claim, location: asset.name, recipient: { id, name } };
};
const peerOf = (t: Thread | null, viewer: string) => {
  if (!t || !t.members.some(p => p.id === viewer)) throw missing();
  return t.members.find(p => p.id !== viewer)!;
};
const summary = (t: Thread, viewer: string, seen: number): MailThreadDTO => {
  const peer = peerOf(t, viewer);
  return { id: t.id, claimId: t.claimId, objectId: t.objectId, postId: t.postId, location: t.location, askingPrice: t.askingPrice,
    peerId: peer.id, peerName: peer.name, lastText: t.last.text, updatedAt: t.last.at, unread: t.count > seen };
};

/** Read the most recent page, or messages with sequence number below before. */
const pageOf = async (kv: KeyValueStore, count: number, before: number | undefined, slot: (n: number) => string) => {
  const end = Math.min(count, (before ?? count + 1) - 1);
  const start = Math.max(1, end - PAGE + 1);
  const keys = Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => slot(start + i));
  const messages = (await kv.getMany(keys)).map(stored<MailMessageDTO>);
  return { messages, ...(start > 1 ? { before: start } : {}) };
};

export const inbox = async (kv: KeyValueStore, viewer: string): Promise<MailInboxResponse> => {
  const ids = parse<string[]>(await kv.get(indexKey(viewer)), []);
  const rows = await kv.getMany(ids.flatMap(id => [threadKey(id), readKey(id, viewer)]));
  const threads = ids.map((_, i) => summary(stored<Thread>(rows[i * 2]), viewer, Number(rows[i * 2 + 1] ?? 0)));
  return { threads: threads.sort((a, b) => b.updatedAt - a.updatedAt) };
};

export const mailThread = async (kv: KeyValueStore, viewer: string, id: string, before?: number): Promise<MailThreadResponse> => {
  const thread = await transact(kv, async changes => {
    const thread = await changes.read<Thread | null>(threadKey(id), null);
    if (!thread) throw missing();
    peerOf(thread, viewer);
    const mark = readKey(id, viewer);
    const seen = await changes.read(mark, 0);
    if (!before && thread.count > seen) changes.set(mark, thread.count);
    return { dto: summary(thread, viewer, before ? seen : thread.count), count: thread.count };
  });
  return { thread: thread.dto, ...await pageOf(kv, thread.count, before, n => messageKey(id, n)) };
};

export const sendMail = async (kv: KeyValueStore, post: string, player: SocialPlayer, input: Input, at: number) => {
  const message = compose(player, input, at);
  const targets = [input.threadId, input.claimId, input.objectId].filter(v => typeof v === 'string' && v.length > 0 && v.length <= 128);
  if (targets.length !== 1) throw bad('Choose one conversation, business or plot.');
  const signature = JSON.stringify([post, input.threadId, input.claimId, input.objectId, input.recipientId, message.text]);
  const stamp = key('mailReceipt', player.id, input.requestId as string);
  const id = await transact(kv, async changes => {
    const seen = await receipt(changes, stamp, signature);
    if (seen?.threadId) return seen.threadId;
    let t: Thread;
    if (typeof input.threadId === 'string') {
      const saved = await changes.read<Thread | null>(threadKey(input.threadId), null);
      if (!saved) throw missing();
      peerOf(saved, player.id);
      t = saved;
    } else {
      const island = await changes.read<IslandDTO | null>(islandKey(post), null);
      if (!island) throw missing();
      let claim: Claim | null;
      let recipient: SocialPlayer;
      let location: string;
      let objectId: string | null = null;
      if (typeof input.objectId === 'string') {
        const contact = await shopContact(kv, changes, island, input.objectId);
        if (!contact.recipient) throw missing();
        ({ claim, location } = contact);
        recipient = contact.recipient;
        objectId = input.objectId;
      } else {
        claim = parcel(island, input.claimId);
        recipient = { id: claim.owner, name: claim.ownerName };
        location = label(claim);
      }
      if (recipient.id !== input.recipientId) throw new SocialError('conflict', 'The owner changed. Reopen this place to send a message.');
      if (recipient.id === player.id) throw bad('Choose a place owned by someone else.');
      t = { id: crypto.randomUUID(), postId: post, claimId: claim?.id ?? null, objectId, location,
        askingPrice: claim?.owner === recipient.id ? claim.askingPrice ?? null : null,
        members: [player, recipient], count: 0, last: message };
      for (const member of t.members) {
        const index = indexKey(member.id);
        changes.set(index, [t.id, ...await changes.read<string[]>(index, [])]);
      }
    }
    t = { ...t, count: t.count + 1, last: message };
    changes.set(threadKey(t.id), t);
    changes.set(messageKey(t.id, t.count), message);
    changes.set(readKey(t.id, player.id), t.count);
    changes.set(stamp, { signature, threadId: t.id });
    return t.id;
  });
  return mailThread(kv, player.id, id);
};

type BookType = 'land' | 'business';
const bookFor = async (kv: KeyValueStore, changes: Changes, post: string, type: BookType, id: string) => {
  const island = await changes.read<IslandDTO | null>(islandKey(post), null);
  if (!island) throw missing();
  const shop = type === 'business' ? await shopContact(kv, changes, island, id) : null;
  const claim = shop ? shop.claim : parcel(island, id);
  const owner = shop ? shop.recipient : { id: claim!.owner, name: claim!.ownerName };
  const target: GuestbookTarget = claim && claim.owner === owner?.id ? { claimId: claim.id } : { objectId: id };
  const storageKey = (part: string | number) => 'claimId' in target
    ? key('book', post, target.claimId, part) : key('shopBook', post, target.objectId, part);
  return { target, claimId: claim?.id ?? '', ...(shop ? { objectId: id } : {}), ownerId: owner?.id ?? null, ownerName: owner?.name ?? null, storageKey };
};
export const guestbook = async (kv: KeyValueStore, post: string, type: BookType, id: string, before?: number): Promise<GuestbookResponse> => {
  const { storageKey, ...board } = await bookFor(kv, new Changes(kv), post, type, id);
  const [intro, count] = await kv.getMany([storageKey('intro'), storageKey('count')]);
  const note = parse<MailMessageDTO | null>(intro, null);
  const { messages, ...paging } = await pageOf(kv, Number(count ?? 0), before, storageKey);
  return { ...board, intro: note?.senderId === board.ownerId ? note : null,
    entries: messages.reverse(), ...paging };
};

export const writeBook = async (kv: KeyValueStore, post: string, player: SocialPlayer, type: BookType, action: 'intro' | 'sign', input: Input, at: number) => {
  const id = type === 'land' ? input.claimId : input.objectId;
  if (typeof id !== 'string') throw bad('Choose a plot or shop.');
  const message = compose(player, input, at, action === 'intro');
  const signature = JSON.stringify([post, type, id, action, message.text]);
  const stamp = key('guestReceipt', player.id, input.requestId as string);
  await transact(kv, async changes => {
    if (await receipt(changes, stamp, signature)) return;
    const { ownerId, storageKey } = await bookFor(kv, changes, post, type, id);
    if (action === 'intro') {
      if (player.id !== ownerId) throw new SocialError('forbidden', 'Only the current owner may edit this introduction.');
      const name = storageKey('intro');
      await changes.read(name, null);
      changes.set(name, message.text ? message : null);
    } else {
      const name = storageKey('count');
      const count = await changes.read(name, 0) + 1;
      changes.set(name, count);
      changes.set(storageKey(count), message);
    }
    changes.set(stamp, { signature });
  });
  return guestbook(kv, post, type, id);
};
