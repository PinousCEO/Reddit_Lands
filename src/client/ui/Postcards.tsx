import { useEffect, useRef, useState } from 'react';
import * as T from 'three';
import type { IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { businessOwnerId } from '../../shared/world/land';
import { isPhotoFrame, postcardRequest, type Subject, type Postcard } from '../../shared/world/postcards';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import type { postcardSite } from '../render/harborSites';
import { postcardSubjects, printPostcard } from '../render/postcardCamera';
import { useGame } from '../state/store';
import { sound } from '../audio/sound';
import { t } from '../i18n';
import { harborApi } from './harborApi';
import { IconX } from './icons';
import './harborGames.css';

/** Names the places a print can hang by what players call them. Repeated names are numbered, never given map coordinates. */
export function hangTargets(places: PlacedObject[], name: (o: PlacedObject) => string) {
  const seen = new Map<string, number>();
  let frames = 0;
  return places.map((o) => {
    const base = isPhotoFrame(o.assetId) ? t('postcards.frameOption', { n: ++frames }) : name(o);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { id: o.id, label: n > 1 ? base + ' ' + n : base };
  });
}

export function PostcardPrint({ card, town }: { card: Postcard; town: string }) {
  return (
    <figure className="postcard-print" data-testid="postcard-print">
      <img
        alt={
          'Island photograph by ' +
          card.name +
          (card.subjects.length ? ', featuring ' + card.subjects.join(', ') : '')
        }
        src={card.image}
      />
      <figcaption>
        <div>
          <small>Greetings from</small>
          <strong>{town}</strong>
        </div>
        <span
          className={card.stamped ? 'postmark stamped' : 'postmark'}
          aria-label={card.stamped ? 'Daily photo request complete' : 'Island postcard'}
        >
          {card.stamped ? '★' : '✾'}
        </span>
      </figcaption>
    </figure>
  );
}
export function Postcards({ island, site, user, close }: {
  island: IslandDTO; site: ReturnType<typeof postcardSite>; user: string | null; close: () => void
}) {
  const [album, setAlbum] = useState<Postcard[]>([]),
    [view, show] = useState<'camera' | 'album' | 'print'>('camera');
  const [photo, setPhoto] = useState<Postcard | null>(null),
    [seen, setSeen] = useState<Subject[]>([]),
    [busy, setBusy] = useState(false);
  const [note, setNote] = useState(''),
    [wall, setWall] = useState('');
  const [day, setDay] = useState(() => Date.now());
  const frame = useRef<HTMLDivElement>(null),
    closeBtn = useRef<HTMLButtonElement>(null);
  const shutter = useRef(false),
    pending = useRef<(() => void) | null>(null),
    alive = useRef(false);
  const clockOffset = useRef(0),
    albumRevision = useRef(0);
  const [albumReady, setAlbumReady] = useState(false),
    [loadAttempt, setLoadAttempt] = useState(0);
  const places = useGame((s) => s.economy?.places),
    username = useGame((s) => s.viewer?.username);
  // Every place the player can hang a print: their shops, then their photo frames.
  const shops = island.objects.filter((o) => {
    const def = getBuiltinAsset(o.assetId);
    return (
      user &&
      def &&
      (isPhotoFrame(def.id) || (!def.community && ['building', 'landmark'].includes(def.category))) &&
      businessOwnerId(o, places?.find((p) => p.objectId === o.id)?.operatorId, island.claims ?? []) === user
    );
  }).sort((a, b) => Number(isPhotoFrame(a.assetId)) - Number(isPhotoFrame(b.assetId)));
  const targets = hangTargets(shops, (o) => places?.find((p) => p.objectId === o.id)?.label || getBuiltinAsset(o.assetId)?.name || '');
  const toFrame = isPhotoFrame(shops.find((o) => o.id === wall)?.assetId ?? '');
  const request = postcardRequest(day, island.seed),
    isSaved = !!photo && album.some((c) => c.id === photo.id);
  useEffect(() => {
    const e = window.__engine!;
    alive.current = true;
    e.composingPostcard = true;
    const before = e.rig.captureView();
    closeBtn.current?.focus();
    // Open on the street around the public rack, with room for people to walk into the shot.
    const x = site.terrace ? site.x + 2.8 : site.x * .8;
    const z = site.terrace ? site.z + 2 : site.z * .8;
    e.rig.focus(new T.Vector3(x, e.groundHeight(x, z) + .5, z), 2.35, .45);
    return () => {
      alive.current = false;
      e.composingPostcard = false;
      pending.current?.();
      e.rig.restoreView(before);
    };
  }, [island.id]);
  useEffect(() => {
    const ac = new AbortController(),
      revision = albumRevision.current;
    setAlbumReady(false);
    harborApi<{ cards: Postcard[]; now: number }>('postcards', undefined, ac.signal)
      .then((r) => {
        if (!ac.signal.aborted) {
          clockOffset.current = r.now - Date.now();
          setDay(r.now);
          if (revision === albumRevision.current) setAlbum(r.cards);
          setAlbumReady(true);
        }
      })
      .catch(() => {
        if (!ac.signal.aborted) setNote('Album unavailable. You can still take a photo.');
      });
    return () => ac.abort();
  }, [user, island.id, loadAttempt]);
  useEffect(() => {
    if (view !== 'camera') return;
    const e = window.__engine!;
    let last = -Infinity;
    return e.addFrameListener(() => {
      const now = performance.now();
      if (now - last < 450 || !frame.current) return;
      last = now;
      const next = postcardSubjects(e, island, frame.current.getBoundingClientRect());
      setSeen((old) => (old.join() === next.join() ? old : next));
      setDay((previous) =>
        Math.floor(previous / 86400000) === Math.floor((Date.now() + clockOffset.current) / 86400000)
          ? previous
          : Date.now() + clockOffset.current
      );
    });
  }, [view, island]);
  function shoot() {
    const e = window.__engine;
    if (!e || !frame.current || shutter.current) return;
    shutter.current = true;
    // Capture immediately after the composer has drawn. The WebGL backbuffer is transient.
    pending.current = e.addFrameListener(() => {
      pending.current?.();
      pending.current = null;
      shutter.current = false;
      if (!frame.current) return;
      try {
        const rect = frame.current.getBoundingClientRect(),
          subjects = postcardSubjects(e, island, rect),
          at = Date.now() + clockOffset.current;
        const image = printPostcard(e, rect);
        setPhoto({
          id: crypto.randomUUID(),
          name: username ?? 'Visitor',
          image,
          subjects,
          stamped: postcardRequest(at, island.seed).every((s) => subjects.includes(s)),
          at,
        });
        setNote('');
        setWall(shops[0]?.id ?? '');
        show('print');
        sound.play('tap');
      } catch (err) {
        setNote((err as Error).message);
      }
    });
  }
  async function save(hang: boolean) {
    if (!photo || busy) return;
    setBusy(true);
    setNote('');
    try {
      let next = photo;
      if (!isSaved) {
        next = (
          await harborApi<{ card: Postcard }>('postcards', {
            id: photo.id,
            image: photo.image,
            subjects: photo.subjects,
            at: photo.at,
          })
        ).card;
        if (!alive.current) return;
        albumRevision.current++;
        setPhoto(next);
        setAlbum((a) => [next, ...a.filter((c) => c.id !== next.id)].slice(0, 6));
        setAlbumReady(true);
      }
      if (hang) {
        await harborApi('shop-postcard/' + encodeURIComponent(wall), { cardId: next.id });
        window.dispatchEvent(new Event('lands-postcard-wall'));
      }
      if (alive.current) {
        setNote(hang ? (toFrame ? t('postcards.hungFrame') : 'Hanging at your shop.') : 'Kept in your album.');
        sound.play('done');
      }
    } catch (err) {
      if (alive.current) setNote((err as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  function adjust(yaw: number, zoom: number) {
    const rig = window.__engine!.rig,
      v = rig.captureView();
    v.offset.applyAxisAngle(new T.Vector3(0, 1, 0), yaw);
    v.zoom = Math.max(rig.controls.minZoom, Math.min(rig.controls.maxZoom, v.zoom * zoom));
    rig.restoreView(v);
  }
  const camera = () => {
    setNote('');
    show('camera');
  };
  return (
    <section
      className={'harbor-game postcard-game ' + (view === 'camera' ? 'composing' : 'reviewing')}
      data-testid="postcard-game"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          if (view === 'camera') close();
          else camera();
        }
      }}
      aria-label="Island postcards"
    >
      <header className="harbor-head">
        <div>
          <small>{island.name}</small>
          <h2>{view === 'album' ? 'Your postcards' : 'Island postcards'}</h2>
        </div>
        <button ref={closeBtn} onClick={close} aria-label="Leave postcards">
          <IconX />
        </button>
      </header>
      {view === 'camera' ? (
        <>
          <div ref={frame} className="postcard-viewfinder" data-testid="postcard-viewfinder">
            <i />
            <i />
            <i />
            <i />
          </div>
          <div className="photo-controls">
            <div className="photo-request">
              <small>Today’s photo</small>
              {request.map((s) => (
                <span key={s} className={seen.includes(s) ? 'spotted' : ''}>
                  {seen.includes(s) ? '✓ ' : ''}
                  {s}
                </span>
              ))}
            </div>
            <div className="camera-buttons">
              <button aria-label="Turn left" onClick={() => adjust(-Math.PI / 8, 1)}>
                ↶
              </button>
              <button aria-label="Zoom out" onClick={() => adjust(0, 0.79)}>
                −
              </button>
              <button
                className="photo-shutter"
                onClick={shoot}
                aria-label="Take postcard"
                data-testid="photo-shutter"
              >
                <i />
              </button>
              <button aria-label="Zoom in" onClick={() => adjust(0, 1.27)}>
                +
              </button>
              <button aria-label="Turn right" onClick={() => adjust(Math.PI / 8, 1)}>
                ↷
              </button>
            </div>
            <div className="photo-tools">
              <small>Drag or tap to frame your shot</small>
              {user && (
                <button
                  onClick={() => {
                    show('album');
                    setNote('');
                  }}
                >
                  Album · {album.length}/6
                </button>
              )}
            </div>
            {note && <p role="status">{note}</p>}
          </div>
        </>
      ) : view === 'album' ? (
        <section className="harbor-paper photo-review photo-album">
          <h3>Your latest six prints</h3>
          {album.length ? (
            <div className="postcard-grid">
              {album.map((card) => (
                <button
                  key={card.id}
                  aria-label={'View postcard from ' + new Date(card.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                  onClick={() => {
                    setPhoto(card);
                    setWall(shops[0]?.id ?? '');
                    setNote('');
                    show('print');
                  }}
                >
                  <img src={card.image} alt={card.subjects.join(', ') || 'Island view'} />
                </button>
              ))}
            </div>
          ) : (
            <p>{albumReady ? 'Your first print goes here.' : note || 'Opening your album…'}</p>
          )}
          {!albumReady && <button onClick={() => setLoadAttempt((n) => n + 1)}>Reload album</button>}
          <button className="harbor-primary" onClick={camera}>
            Back to camera
          </button>
        </section>
      ) : (
        photo && (
          <section className="harbor-paper photo-review">
            <PostcardPrint card={photo} town={island.name} />
            <small>{photo.stamped ? 'Daily stamp earned' : photo.subjects.join(' · ') || 'Scenic view'}</small>
            <div className="photo-actions">
              <button onClick={camera}>Take another</button>
              {user && !isSaved && (
                <button className="harbor-primary" disabled={busy} onClick={() => void save(false)}>
                  Keep postcard
                </button>
              )}
            </div>
            {shops.length > 0 && (
              <div className="photo-hang">
                <select aria-label="Your shop" title={t('postcards.target')} value={wall} onChange={(e) => setWall(e.target.value)}>
                  {targets.map(({ id, label }) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
                <button disabled={busy || !wall} onClick={() => void save(true)}>
                  {toFrame ? t('postcards.hangFrame') : 'Hang at shop'}
                </button>
              </div>
            )}
            {(note || !user) && (
              <p role="status">{note || 'Sign in to keep prints and hang them at your shop.'}</p>
            )}
          </section>
        )
      )}
    </section>
  );
}

export function ShopPostcard({ shop, town, mine }: { shop: string; town: string; mine: boolean }) {
  const [card, setCard] = useState<Postcard | null>(null),
    [note, setNote] = useState('');
  useEffect(() => {
    const ac = new AbortController();
    async function read() {
      try {
        const r = await harborApi<{ card: Postcard | null }>(
          'shop-postcard/' + encodeURIComponent(shop),
          undefined,
          ac.signal
        );
        if (!ac.signal.aborted) setCard(r.card);
      } catch {
        /* The shop stays usable offline. */
      }
    }
    void read();
    return () => ac.abort();
  }, [shop]);
  if (!card) return null;
  return (
    <div className="shop-postcard">
      <PostcardPrint card={card} town={town} />
      {mine && (
        <button
          onClick={async () => {
            try {
              await harborApi('shop-postcard/' + encodeURIComponent(shop), { cardId: null });
              setCard(null);
              window.dispatchEvent(new Event('lands-postcard-wall'));
            } catch (e) {
              setNote((e as Error).message);
            }
          }}
        >
          Take down postcard
        </button>
      )}
      {note && <p role="status">{note}</p>}
    </div>
  );
}
