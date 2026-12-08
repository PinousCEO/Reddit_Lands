import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { IslandDTO } from '../../shared/api/contracts';
import type { GuestbookResponse, GuestbookTarget, MailInboxResponse, MailMessageDTO, MailThreadResponse } from '../../shared/api/parcelSocial';
import type { Claim } from '../../shared/world/land';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { num, t } from '../i18n';
import { apiHeaders, gameRequest } from '../platform/platform';
import { IconPen, IconX } from './icons';
import harborPrint from '../art/market-harbor.webp';
import './parcelSocial.css';

type Props = { island: IslandDTO; claim: Claim | null; viewerId: string | null; objectId?: string; placeName?: string; operator?: { id: string; name: string }; onRead?: (id: string) => void };
type Destination = { claimId?: string; objectId?: string; recipientId: string; name: string };

async function request<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await gameRequest('/api' + path, {
    method: body ? 'POST' : 'GET', signal, headers: { ...apiHeaders(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw new Error(typeof failure?.message === 'string' ? failure.message : t(body ? 'social.sendError' : 'social.error'));
  }
  return response.json() as Promise<T>;
}

function usePage<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const latest = useRef(0);
  useEffect(() => {
    if (!path) return;
    const id = ++latest.current;
    const controller = new AbortController();
    setError('');
    void request<T>(path, undefined, controller.signal).then(value => {
      if (!controller.signal.aborted && id === latest.current) setData(value);
    }).catch(reason => {
      if (!controller.signal.aborted && id === latest.current) setError(reason instanceof Error ? reason.message : t('social.error'));
    });
    return () => controller.abort();
  }, [path, revision]);
  return { data, setData: (value: T) => { latest.current++; setData(value); setError(''); }, error, refresh: () => setRevision(n => n + 1) };
}

type ComposerProps = { label: string; submit: string; onSend: (text: string, requestId: string) => Promise<void>; initial?: string; allowEmpty?: boolean };

function Composer({ label, submit, onSend, initial = '', allowEmpty = false, writing = false }: ComposerProps & { writing?: boolean }) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const intent = useRef<{ text: string; id: string } | null>(null);
  const sending = useRef(false);
  const clean = draft.trim();
  return <form className="island-note-form" onSubmit={async event => {
    event.preventDefault();
    if (sending.current || (!allowEmpty && !clean)) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      if (intent.current?.text !== clean) intent.current = { text: clean, id: crypto.randomUUID() };
      await onSend(clean, intent.current.id);
      intent.current = null;
      setDraft('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('social.sendError'));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }}>
    <label><span>{label}</span><textarea value={draft} onChange={e => setDraft(e.target.value)} maxLength={600} rows={writing ? 8 : 3} readOnly={busy} /></label>
    {error && <p className="mk-error" role="alert">{error}</p>}
    <div className="island-note-form__actions">
      {writing && <span className="guestbook-writing__count" aria-label={t('social.characters', { n: draft.length })}>{draft.length} / 600</span>}
      <button className="island-note-primary" disabled={busy || (!allowEmpty && !clean) || (allowEmpty && clean === initial)}>{busy ? t('social.saving') : submit}</button>
    </div>
  </form>;
}

const bookPath = (target: GuestbookTarget) => 'claimId' in target ? '/land/guestbook/' : '/business/guestbook/';

/** A native modal keeps typing, focus and touch inside the writing page, even when the keyboard shrinks the WebView. */
function WritingPage({ trigger, place, owner, ...form }: ComposerProps & { trigger: string; place: string; owner?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const page = dialog.current;
    const viewport = window.visualViewport;
    if (!open || !page || !viewport) return;
    const fit = () => {
      page.style.setProperty('--writing-top', viewport.offsetTop + 'px');
      page.style.setProperty('--writing-height', viewport.height + 'px');
    };
    fit();
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    return () => {
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
    };
  }, [open]);

  return <>
    <button className="guestbook-write" aria-haspopup="dialog" onClick={() => {
      dialog.current?.showModal();
      // Focus during the tap so mobile browsers also bring up the keyboard.
      dialog.current?.querySelector('textarea')?.focus({ preventScroll: true });
      setOpen(true);
    }}><IconPen />{trigger}</button>
    {createPortal(<dialog ref={dialog} className="guestbook-writing" aria-label={trigger} onClose={e => { e.stopPropagation(); setOpen(false); }}
      onKeyDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) dialog.current?.close(); }}>
      <section className="guestbook-writing__paper">
        <header>
          <div className="guestbook-writing__book">{t('social.book')}</div>
          <img className="guestbook-writing__print" src={harborPrint} alt="" draggable={false} />
          <h2>{place}</h2>
          {owner && <p>{owner}</p>}
        </header>
        <button className="guestbook-writing__close" aria-label={t('card.close')} onClick={() => dialog.current?.close()}><IconX /></button>
        <Composer key={form.initial} {...form} writing onSend={async (text, id) => {
          await form.onSend(text, id);
          dialog.current?.close();
        }} />
      </section>
    </dialog>, document.body)}
  </>;
}

export function VisitorNote({ target, place, owner, onSigned }: {
  target: GuestbookTarget; place: string; owner?: string; onSigned?: (result: GuestbookResponse) => void;
}) {
  const [posted, setPosted] = useState(false);
  return <div className="visitor-note">
    <WritingPage trigger={t('social.writeEntry')} place={place} owner={owner} label={t('social.publicNote')} submit={t('social.sign')} onSend={async (text, requestId) => {
      const result = await request<GuestbookResponse>(bookPath(target) + 'sign', { ...target, text, requestId });
      onSigned?.(result);
      setPosted(true);
    }} />
    {posted && <p role="status">{t('social.signed')}</p>}
  </div>;
}

/** Every writer keeps one colour, so a page of notes can be read by who wrote what. */
const WRITERS = ['#d9634f', '#2f8f7f', '#4f6fc4', '#a8559a', '#bf8414', '#4f9440'];
const colorOf = (name: string): string => WRITERS[[...name].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 997, 7) % WRITERS.length];
const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function Messages({ records, viewerId }: { records: MailMessageDTO[]; viewerId: string | null }) {
  return <ol className="island-note-list">{records.map(m => <li key={m.id} data-own={m.senderId === viewerId} style={{ ['--who' as string]: colorOf(m.senderName) }}>
    <i className="island-note-avatar" aria-hidden>{m.senderName.slice(0, 1).toUpperCase()}</i>
    <div><strong>u/{m.senderName}</strong><time dateTime={new Date(m.at).toISOString()}>{date.format(m.at)}</time></div>
    <p>{m.text}</p>
  </li>)}</ol>;
}

function Older({ label, load }: { label: string; load: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <><button disabled={busy} onClick={async () => {
    setBusy(true); setError('');
    try { await load(); } catch { setError(t('social.error')); } finally { setBusy(false); }
  }}>{label}</button>{error && <p role="alert">{error}</p>}</>;
}

function Conversation({ threadId, destination, viewerId, back, label, onRead }: {
  threadId?: string; destination?: Destination; viewerId: string; back?: () => void; label: string; onRead?: Props['onRead'];
}) {
  const [activeId, setActiveId] = useState(threadId);
  const path = activeId ? '/mail/' + encodeURIComponent(activeId) : null;
  const { data, setData, error, refresh } = usePage<MailThreadResponse>(path);
  const [sent, setSent] = useState(false);
  const thread = data?.thread;
  useEffect(() => {
    if (thread) onRead?.(thread.id);
  }, [thread, onRead]);
  return <section className="island-notes" data-testid="mail-conversation">
    <header>{back && <button onClick={back}>{label}</button>}{path && <button onClick={refresh}>{t('social.refresh')}</button>}</header>
    {error && <p className="mk-error" role="alert">{error}</p>}
    {!data && path ? !error && <p role="status">{t('social.loading')}</p> : <>
      <h3>{t('social.conversation', { name: thread?.peerName ?? destination?.name ?? '' })}</h3>
      {thread && <p>{thread.location}{thread.askingPrice !== null && <> · {t('social.price')} <i className="coin coin--text" aria-label={t('coins.label')} /> {num(thread.askingPrice)}</>}</p>}
      {data?.before !== undefined && thread && <Older label={t('social.olderMail')} load={async () => {
        const older = await request<MailThreadResponse>(`/mail/${encodeURIComponent(thread.id)}?before=${data.before}`);
        setData({ ...data, before: older.before, messages: [...older.messages, ...data.messages] });
      }} />}
      {data && <Messages records={data.messages} viewerId={viewerId} />}
      <Composer label={t('social.privateNote')} submit={t('social.send')} onSend={async (text, requestId) => {
        const target = thread ? { threadId: thread.id } : { recipientId: destination?.recipientId, claimId: destination?.claimId, objectId: destination?.objectId };
        const result = await request<MailThreadResponse>('/mail/send', { ...target, text, requestId });
        setData(result); setActiveId(result.thread.id); setSent(true);
      }} />
      {sent && <p role="status">{t('social.sent')}</p>}
    </>}
  </section>;
}

function Inbox({ viewerId, onRead }: { viewerId: string; onRead?: Props['onRead'] }) {
  const [selected, setSelected] = useState<string | null>(null);
  const { data, error, refresh } = usePage<MailInboxResponse>(selected ? null : '/mail');
  if (selected) return <Conversation key={selected} threadId={selected} viewerId={viewerId} onRead={onRead} back={() => setSelected(null)} label={t('social.openInbox')} />;
  return <section className="island-notes" aria-label={t('social.inbox')} data-testid="parcel-mailbox">
    <header><h3>{t('social.inbox')}</h3><button onClick={refresh}>{t('social.refresh')}</button></header>
    {error && <p className="mk-error" role="alert">{error}</p>}
    {data ? (data.threads.length ? <ul className="island-note-threads">{data.threads.map(thread => <li key={thread.id}>
      <button onClick={() => setSelected(thread.id)}><span><strong>u/{thread.peerName}</strong>
        {thread.unread && <b className="island-note-unread">{t('social.unread')}</b>}
        <small>{thread.location}</small></span><span className="island-note-preview">{thread.lastText}</span></button>
    </li>)}</ul> : <div className="island-note-empty"><i aria-hidden /><p>{t('social.emptyInbox')}</p><small>{t('social.emptyHint')}</small></div>) : !error && <p role="status">{t('social.loading')}</p>}
  </section>;
}

function Guestbook({ target, place, viewerId, contact }: { target: GuestbookTarget; place: string; viewerId: string | null; contact: (to: Destination) => void }) {
  const base = bookPath(target);
  const path = base + encodeURIComponent('claimId' in target ? target.claimId : target.objectId);
  const { data, setData, error, refresh } = usePage<GuestbookResponse>(path);
  const [notice, setNotice] = useState('');
  const mine = !!viewerId && data?.ownerId === viewerId;
  const recipient = data?.ownerId && data.ownerName ? { recipientId: data.ownerId, name: data.ownerName } : null;
  return <section className="island-notes guestbook-register" data-testid="parcel-guestbook">
    <header><h3>{t('social.book')}</h3><button onClick={refresh}>{t('social.refresh')}</button></header>
    {error && <p className="mk-error" role="alert">{error}</p>}
    {data ? <>
      {recipient && (mine || data.intro) && <div className="guestbook-intro">
        <strong>{t('social.intro')}</strong>
        {data.intro && <p>{data.intro.text}</p>}
        <span className="guestbook-intro__signature">u/{data.ownerName}</span>
        {mine && <WritingPage allowEmpty initial={data.intro?.text} label={t('social.intro')} place={place}
          owner={'u/' + data.ownerName} trigger={t(data.intro ? 'social.editIntro' : 'social.writeIntro')} submit={t('social.saveIntro')} onSend={async (text, requestId) => {
            setData(await request(base + 'intro', { ...target, text, requestId }));
            setNotice(t('social.saved'));
          }} />}
      </div>}
      {viewerId && !mine && <VisitorNote target={target} place={place} owner={data.ownerName ? 'u/' + data.ownerName : undefined} onSigned={setData} />}
      {notice && <p role="status">{notice}</p>}
      {data.entries.length ? <ol className="guestbook-entries">{data.entries.map(entry =>
        <li key={entry.id}>
          <p>{entry.text}</p>
          <footer><strong>u/{entry.senderName}</strong><time dateTime={new Date(entry.at).toISOString()}>{date.format(entry.at)}</time></footer>
        </li>
      )}</ol> : <p className="guestbook-empty">{t('social.noEntries')}</p>}
      {data.before !== undefined && <Older label={t('social.older')} load={async () => {
        const older = await request<GuestbookResponse>(`${path}?before=${data.before}`);
        setData({ ...data, before: older.before, entries: [...data.entries, ...older.entries] });
      }} />}
      {recipient && !mine && viewerId && <button onClick={() => contact({ ...data.target, ...recipient })}>{t('social.messageOwner', { name: recipient.name })}</button>}
    </> : !error && <p role="status">{t('social.loading')}</p>}
  </section>;
}

function SocialPage({ island, claim, viewerId, objectId, placeName, onRead }: Props) {
  const [to, setTo] = useState<Destination | null>(null);
  if (to && viewerId) return <Conversation destination={to} viewerId={viewerId} back={() => setTo(null)} label={t('social.backBook')} />;
  if (objectId) {
    const object = island.objects.find(o => o.id === objectId);
    return <Guestbook target={{ objectId }} place={placeName ?? (object && getBuiltinAsset(object.assetId)?.name) ?? island.name} viewerId={viewerId} contact={setTo} />;
  }
  if (claim) return <Guestbook target={{ claimId: claim.id }} place={placeName ?? t('parcel.size', { w: claim.w, d: claim.d })} viewerId={viewerId} contact={setTo} />;
  if (!viewerId) return <p>{t('social.login')}</p>;
  return <Inbox viewerId={viewerId} onRead={onRead} />;
}

export function ParcelSocial(props: Props) {
  return <SocialPage key={JSON.stringify([props.island.id, props.claim?.id, props.claim?.owner, props.objectId, props.operator?.id, props.viewerId])} {...props} />;
}
