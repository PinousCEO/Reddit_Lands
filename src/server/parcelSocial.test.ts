import { describe, expect, it } from 'vitest';
import type { GuestbookResponse, MailInboxResponse, MailThreadResponse } from '../shared/api/parcelSocial';
import { createMemoryKv } from './adapters/memoryKv';
import { setFixtureBuildingOwner } from './testing/buildings';
import { createApi } from './app';
import { createIsland, storeIsland } from './services/islandService';

const fixture = async () => {
  const kv = createMemoryKv();
  const island = createIsland('island', 0);
  const claim = { id: 'quiet', x0: 8, y0: 11, w: 2, d: 3, owner: 'bob', ownerName: 'Bob' };
  await storeIsland(kv, { ...island, claims: [claim] });
  const api = createApi({ kv, getContext: req => ({ postId: 'island', userId: req.headers.get('user'),
    username: req.headers.get('user')?.toUpperCase() ?? null, subredditName: 'community' }) });
  const call = async <T>(user: string, url: string, input?: unknown) => {
    const r = await api.request(url, { method: input ? 'POST' : 'GET', headers: { ...(user ? { user } : {}), 'content-type': 'application/json' },
      ...(input ? { body: JSON.stringify(input) } : {}) });
    return { code: r.status, data: await r.json() as T };
  };
  return { call, kv, island, claim };
};

describe('parcel correspondence', () => {
  it.each(['founding', 'legacy'])('lets a visitor sign a %s building without a known owner or private recipient', async kind => {
    const { call, island, kv } = await fixture();
    const bakery = island.objects.find(o => o.assetId === 'builtin:bakery')!;
    const objectId = kind === 'founding' ? bakery.id : 'placed-before-ownership';
    await storeIsland(kv, { ...island, claims: [], objects: [{ ...bakery, id: objectId }] });
    const note = { objectId, text: 'This bakery is lovely.', requestId: 'village_note_1' };
    const signed = await call<GuestbookResponse>('ann', '/business/guestbook/sign', note);
    expect(signed.code).toBe(200);
    expect(signed.data).toMatchObject({ ownerId: null, ownerName: null, entries: [{ senderId: 'ann', text: note.text }] });
    expect((await call('ann', '/business/guestbook/intro', { ...note, requestId: 'village_intro' })).code).toBe(403);
    expect((await call('ann', '/mail/send', { ...note, requestId: 'village_mail', recipientId: 'village' })).code).toBe(404);
  });
  it('keeps a deed owner’s board and messages separate from an independently operated shop on the same plot', async () => {
    const { call, island, claim, kv } = await fixture();
    const cafe = island.objects.find(o => o.assetId === 'builtin:cafe')!;
    const deed = { ...claim, x0: Math.floor(cafe.x) - 1, y0: Math.floor(cafe.z) - 1, w: 4, d: 4, askingPrice: 750 };
    await setFixtureBuildingOwner(kv, island.id, cafe.id, 'pat');
    expect((await call('pat', '/business/validate', { objectId: cafe.id, description: 'A cafe serving coffee' })).code).toBe(200);
    // Pat already operates the cafe when a separate owner's deed surrounds it.
    await storeIsland(kv, { ...island, claims: [deed] });
    expect((await call('bob', '/business/validate', { objectId: cafe.id, description: 'A bakery' })).code).toBe(403);
    const input = { requestId: 'shop-intro', objectId: cafe.id, text: 'I run the cafe.' };
    expect((await call('bob', '/business/guestbook/intro', input)).code).toBe(403);
    expect((await call('pat', '/business/guestbook/intro', input)).code).toBe(200);
    await call('bob', '/land/guestbook/intro', { requestId: 'deed-intro', claimId: deed.id, text: 'I own the land.' });
    const shop = (await call<GuestbookResponse>('ann', '/business/guestbook/' + cafe.id)).data;
    const land = (await call<GuestbookResponse>('ann', '/land/guestbook/' + deed.id)).data;
    expect(shop).toMatchObject({ target: { objectId: cafe.id }, claimId: deed.id, ownerId: 'pat', intro: {text: input.text} });
    expect(land).toMatchObject({ target: { claimId: deed.id }, ownerId: 'bob', intro: {text: 'I own the land.'} });
    const send = async (book: GuestbookResponse, requestId: string) => call<MailThreadResponse>('ann', '/mail/send', {
      ...book.target, recipientId: book.ownerId, requestId, text: 'Could we talk?',
    });
    expect((await send(shop, 'send-shop')).data.thread).toMatchObject({ peerId: 'pat', askingPrice: null });
    expect((await send(land, 'send-deed')).data.thread).toMatchObject({ peerId: 'bob', askingPrice: 750 });
    // If the operator acquires the parcel, both entry points now open its public guestbook.
    await storeIsland(kv, { ...island, claims: [{ ...deed, owner: 'pat', ownerName: 'Pat', askingPrice: undefined }] });
    const shared = await call<GuestbookResponse>('pat', '/business/guestbook/intro', { ...input, requestId: 'acquired1', text: 'My new plot.' });
    expect(shared.data).toMatchObject({ target: { claimId: deed.id }, ownerId: 'pat', intro: {text: 'My new plot.'} });
    expect((await call<GuestbookResponse>('ann', '/land/guestbook/' + deed.id)).data.intro).toEqual(shared.data.intro);
  });

  it('retains older entries and messages in consecutive pages without duplicates', async () => {
    const { call } = await fixture();
    const initial = await call<MailThreadResponse>('ann', '/mail/send', {
      claimId: 'quiet', recipientId: 'bob', requestId: 'first-msg', text: 'First',
    });
    const threadId = initial.data.thread.id;
    for (let i = 1; i <= 52; i++) {
      const entry = { text: 'Entry ' + i, requestId: 'page-item-' + i };
      await Promise.all([call('ann', '/mail/send', { ...entry, threadId }), call('ann', '/land/guestbook/sign', { ...entry, claimId: 'quiet' })]);
    }
    const messages = (await call<MailThreadResponse>('bob', '/mail/' + threadId)).data;
    expect(messages.messages.map(m => m.text)).toEqual(Array.from({ length: 50 }, (_, i) => 'Entry ' + (i + 3)));
    const older = (await call<MailThreadResponse>('bob', '/mail/' + threadId + '?before=' + messages.before)).data;
    expect(older.messages.map(m => m.text)).toEqual(['First', 'Entry 1', 'Entry 2']);
    expect(older.before).toBeUndefined();
    const book = (await call<GuestbookResponse>('', '/land/guestbook/quiet')).data;
    expect(book.entries.map(m => m.text)).toEqual(Array.from({ length: 50 }, (_, i) => 'Entry ' + (52 - i)));
    const earlier = (await call<GuestbookResponse>('', '/land/guestbook/quiet?before=' + book.before)).data;
    expect(earlier.entries.map(m => m.text)).toEqual(['Entry 2', 'Entry 1']);
    expect(earlier.before).toBeUndefined();
  });

  it('delivers a private inquiry for an unlisted plot exactly once and keeps concurrent replies and read receipts', async () => {
    const { call } = await fixture();
    const initial = { claimId: 'quiet', recipientId: 'bob', requestId: 'inquiry01', text: 'Would you sell this plot?', senderId: 'forged' };
    expect((await call('', '/mail/send', initial)).code).toBe(401);
    expect((await call('ann', '/mail/send', { ...initial, recipientId: 'carol' })).code).toBe(409);
    expect((await call('bob', '/mail/send', initial)).code).toBe(400);
    const posts = await Promise.all([1, 2].map(() => call<MailThreadResponse>('ann', '/mail/send', initial)));
    const id = posts[0].data.thread.id;
    expect(posts.map(r => r.code)).toEqual([200, 200]);
    expect(posts[1].data.thread.id).toBe(id);
    expect(posts[0].data).toMatchObject({ thread: { peerId: 'bob', askingPrice: null, claimId: 'quiet' },
      messages: [{ senderId: 'ann', senderName: 'ANN', text: initial.text }] });
    expect((await call('ann', '/mail/send', { ...initial, text: 'changed' })).code).toBe(409);
    expect((await call<MailInboxResponse>('bob', '/mail')).data.threads).toMatchObject([{ id, peerId: 'ann', unread: true }]);
    expect((await call<MailInboxResponse>('carol', '/mail')).data.threads).toEqual([]);
    expect((await call('carol', '/mail/' + id)).code).toBe(404);
    expect((await call('carol', '/mail/send', { threadId: id, text: 'injected', requestId: 'outsider1' })).code).toBe(404);
    expect((await call<MailThreadResponse>('bob', '/mail/' + id)).data.thread.unread).toBe(false);
    expect((await call<MailInboxResponse>('bob', '/mail')).data.threads[0].unread).toBe(false);
    const replies = await Promise.all(['reply-one', 'reply-two'].map(text => call('bob', '/mail/send', { threadId: id, requestId: text, text })));
    expect(replies.map(r => r.code)).toEqual([200, 200]);
    expect((await call<MailInboxResponse>('ann', '/mail')).data.threads[0].unread).toBe(true);
    const messages = (await call<MailThreadResponse>('ann', '/mail/' + id)).data.messages;
    expect(messages.slice(1).map(m => m.text).sort()).toEqual(['reply-one', 'reply-two']);
  });

  it('signs owner introductions and visitor entries, protecting them on retries and transfers', async () => {
    const { call, island, claim, kv } = await fixture();
    const intro = { claimId: claim.id, requestId: 'greeting1', text: 'Welcome to my shop!' };
    expect((await call('ann', '/land/guestbook/intro', intro)).code).toBe(403);
    expect((await call('', '/land/guestbook/sign', intro)).code).toBe(401);
    expect((await call<GuestbookResponse>('bob', '/land/guestbook/intro', intro)).data.intro?.senderName).toBe('BOB');
    const notes = { ...intro, requestId: 'visitor01', text: 'Great coffee.' };
    await Promise.all(Array.from({ length: 3 }, () => call('ann', '/land/guestbook/sign', notes)));
    const book = (await call<GuestbookResponse>('', '/land/guestbook/' + claim.id)).data;
    expect(book.entries).toMatchObject([{ senderId: 'ann', text: 'Great coffee.' }]);
    expect((await call('ann', '/land/guestbook/sign', { ...notes, text: 'x'.repeat(601) })).code).toBe(400);
    await storeIsland(kv, { ...island, claims: [{ ...claim, owner: 'eve', ownerName: 'Eve' }] });
    expect((await call('bob', '/land/guestbook/intro', { ...intro, requestId: 'greeting2' })).code).toBe(403);
    const transferred = (await call<GuestbookResponse>('', '/land/guestbook/quiet')).data;
    expect(transferred).toMatchObject({ ownerId: 'eve', intro: null, entries: book.entries });
    expect((await call('ann', '/mail/send', { ...notes, recipientId: 'bob' })).code).toBe(409);
    expect((await call('ann', '/mail/send', { ...notes, recipientId: 'eve' })).code).toBe(200);
    await call('eve', '/land/guestbook/intro', intro);
    const cleared = await call<GuestbookResponse>('eve', '/land/guestbook/intro', { ...intro, text: '', requestId: 'clear-001' });
    expect(cleared.data.intro).toBeNull();
  });

  it('routes inquiries to the actual operator of a founding building and records advertised price at contact', async () => {
    const { call, island, claim, kv } = await fixture();
    const objectId = island.objects.find(o => o.assetId === 'builtin:cafe')!.id;
    await setFixtureBuildingOwner(kv, island.id, objectId, 'pat');
    expect((await call('pat', '/business/validate', { objectId, description: 'Fresh coffee and cake' })).code).toBe(200);
    await storeIsland(kv, { ...island, claims: [claim] }); // An old save identifies this owner only by the operating record.
    const body = { objectId, recipientId: 'pat', requestId: 'ask-shop1', text: 'Is your café open?' };
    const shop = await call<MailThreadResponse>('ann', '/mail/send', body);
    expect(shop.data.thread).toMatchObject({ objectId, claimId: null, peerId: 'pat' });
    const intro = { objectId, requestId: 'shopnote1', text: 'New pastries on Tuesday.' };
    expect((await call('ann', '/business/guestbook/intro', intro)).code).toBe(403);
    expect((await call('pat', '/business/guestbook/intro', intro)).code).toBe(200);
    const sign = { objectId, requestId: 'shopnote2', text: 'I liked the cake.' };
    await call('ann', '/business/guestbook/sign', sign);
    const notes = await call<GuestbookResponse>('', '/business/guestbook/' + objectId);
    expect(notes.data).toMatchObject({ objectId, claimId: '', ownerId: 'pat', intro: { senderId: 'pat', text: intro.text }, entries: [{ text: sign.text }] });
    await storeIsland(kv, { ...island, claims: [{ ...claim, askingPrice: 870 }] });
    const inquiry = await call<MailThreadResponse>('ann', '/mail/send', { claimId: claim.id, recipientId: 'bob', requestId: 'ask-sale1', text: 'Can we talk?' });
    expect(inquiry.data.thread.askingPrice).toBe(870);
    await storeIsland(kv, { ...island, claims: [{ ...claim, askingPrice: 920 }] });
    expect((await call<MailThreadResponse>('bob', '/mail/' + inquiry.data.thread.id)).data.thread.askingPrice).toBe(870);
  });
});
