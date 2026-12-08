import { useEffect, useRef, useState } from 'react';
import type { Postcard } from '../../shared/world/postcards';
import { sound } from '../audio/sound';
import { t } from '../i18n';
import { harborApi } from './harborApi';
import { IconX } from './icons';
import './postcardFrame.css';

/**
 * A photo frame seen up close. Anyone sees the print it shows; its owner picks which print from
 * their album on this island, previews it in the frame, and hangs or takes it down.
 */
export function PhotoFrameSheet({
  objectId,
  mine,
  close,
  takePhoto,
}: {
  objectId: string;
  mine: boolean;
  close: () => void;
  takePhoto: () => void;
}) {
  const [card, setCard] = useState<Postcard | null | undefined>(undefined);
  const [album, setAlbum] = useState<Postcard[] | null>(null);
  const [chosen, choose] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const ac = new AbortController();
    harborApi<{ card: Postcard | null }>('shop-postcard/' + encodeURIComponent(objectId), undefined, ac.signal)
      .then((r) => {
        if (!ac.signal.aborted) setCard(r.card);
      })
      .catch(() => {
        if (!ac.signal.aborted) {
          setCard(null);
          setNote(t('frame.unavailable'));
        }
      });
    if (mine)
      harborApi<{ cards: Postcard[] }>('postcards', undefined, ac.signal)
        .then((r) => {
          if (!ac.signal.aborted) setAlbum(r.cards);
        })
        .catch(() => {
          if (!ac.signal.aborted) setAlbum([]);
        });
    return () => ac.abort();
  }, [objectId, mine]);
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [close]);
  async function pin(cardId: string | null) {
    setBusy(true);
    setNote('');
    try {
      await harborApi('shop-postcard/' + encodeURIComponent(objectId), { cardId });
      const next = cardId ? album?.find((c) => c.id === cardId) ?? null : null;
      setCard(next);
      choose(null);
      setNote(next ? t('frame.hung') : t('frame.cleared'));
      window.dispatchEvent(new Event('lands-postcard-wall'));
      sound.play(next ? 'done' : 'tap');
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  // The owner previews a print in the frame before hanging it.
  const shown = (chosen && album?.find((c) => c.id === chosen)) || card;
  return (
    <div
      className="frame-veil"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section className="frame-sheet" role="dialog" aria-modal="true" aria-label={t('frame.title')} data-testid="photo-frame-sheet">
        <button ref={closeButton} className="frame-sheet__close" aria-label={t('frame.close')} onClick={close}>
          <IconX />
        </button>
        <figure className={'frame-sheet__frame' + (chosen ? ' is-preview' : '')}>
          <div className="frame-sheet__mat">
            {shown ? (
              <img key={shown.id} src={shown.image} alt={shown.subjects.join(', ') || t('frame.title')} data-testid="photo-frame-print" />
            ) : (
              <p className="frame-sheet__empty">{card === undefined ? '' : mine ? t('frame.emptyMine') : t('frame.empty')}</p>
            )}
          </div>
          <figcaption className="frame-sheet__plaque">{shown ? t('frame.by', { name: shown.name }) : t('frame.title')}</figcaption>
        </figure>
        {mine ? (
          <div className="frame-sheet__shelf">
            <h3>{t('frame.album')}</h3>
            {album === null ? (
              <p>{t('frame.loading')}</p>
            ) : album.length ? (
              <div className="frame-sheet__strip">
                {album.map((c) => (
                  <button
                    key={c.id}
                    aria-pressed={(chosen ?? card?.id) === c.id}
                    aria-label={t('frame.pick', { date: new Date(c.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) })}
                    onClick={() => choose(c.id === card?.id ? null : c.id)}
                  >
                    <img src={c.image} alt="" />
                  </button>
                ))}
              </div>
            ) : (
              <p>{t('frame.albumEmpty')}</p>
            )}
            <div className="frame-sheet__actions">
              {album !== null && !album.length && (
                <button className="frame-sheet__primary" onClick={takePhoto}>
                  {t('frame.shoot')}
                </button>
              )}
              {card && !chosen && (
                <button disabled={busy} onClick={() => void pin(null)}>
                  {t('frame.takeDown')}
                </button>
              )}
              {!!album?.length && (
                <button className="frame-sheet__primary" disabled={busy || !chosen} onClick={() => void pin(chosen)}>
                  {t('frame.hang')}
                </button>
              )}
            </div>
          </div>
        ) : null}
        {note && (
          <p className="frame-sheet__note" role="status">
            {note}
          </p>
        )}
      </section>
    </div>
  );
}
