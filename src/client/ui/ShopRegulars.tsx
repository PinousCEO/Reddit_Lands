import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { IslandDTO, PlaceDTO } from '../../shared/api/contracts';
import { interest, residentName, temperament, type Regular } from '../../shared/economy/residentProfile';
import { residentTraits } from '../../shared/economy/sim';
import { NEEDS } from '../../shared/model/models';
import { t } from '../i18n';
import { onIslandFrame } from '../frame';
import type { Character } from '../render/kit/chibiKit';
import type { CameraView } from '../render/camera/cameraRig';
import type { StreetActivity } from '../render/residents/residents';
import { apiHeaders, gameRequest } from '../platform/platform';
import { useGame } from '../state/store';
import { IconX } from './icons';
import './regulars.css';

function description(seed: number, id: number) {
  const { weights } = residentTraits(seed, id);
  const best = NEEDS.reduce((a, b) => weights[a] >= weights[b] ? a : b);
  return t(`regular.bio.${temperament(seed, id)}`, { interest: interest[best] });
}

function Portrait({ seed, id, staff = false }: { seed: number; id: number; staff?: boolean }) {
  const [picture, setPicture] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void window.__engine?.residentPortrait(seed, id, staff).then(url => {
      if (active) setPicture(url);
    }).catch(() => { if (active) setPicture(null); });
    return () => { active = false; };
  }, [seed, id, staff]);
  return <span className={'regular-portrait tint-' + Math.abs((id + seed) % 5)} aria-hidden="true">
    {picture ? <img src={picture} alt="" /> : <span className="portrait-initial">{residentName(seed, id)[0]}</span>}
  </span>;
}

export function ShopRegulars({ island, place, onClose, onLocate }: {
  island: IslandDTO; place: PlaceDTO; onClose: () => void; onLocate: (person: Regular) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<Regular[] | null>(null);
  const [query, setQuery] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const [portraitIds, setPortraitIds] = useState<Set<number>>(() => new Set());
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const seq = useGame(s => s.economy?.recent.at(-1)?.seq);
  const places = useGame(s => s.economy?.places);
  const shopNames = useMemo(() => new Map(places?.map(p => [p.objectId, p.label ?? p.name])), [places]);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    void gameRequest('/api/regulars?shop=' + encodeURIComponent(place.objectId), {
      headers: apiHeaders(), signal: controller.signal,
    }).then(async r => {
      if (!r.ok) throw Error();
      const data = await r.json() as { regulars: Regular[] };
      if (!controller.signal.aborted) setRows(data.regulars);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [island.id, place.objectId, seq, retry]);
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    return rows?.filter(r => residentName(island.seed, r.id).toLowerCase().includes(term));
  }, [island.seed, rows, query]);
  useEffect(() => {
    const root = list.current;
    if (!root) return;
    // Keep the whole list keyboard-searchable. Render 3D portraits only near the scroll window.
    const observer = new IntersectionObserver(entries => {
      setPortraitIds(current => {
        const next = new Set(current);
        for (const entry of entries) {
          const id = Number((entry.target as HTMLElement).dataset.resident);
          if (entry.isIntersecting) next.add(id);
          else next.delete(id);
        }
        return next;
      });
    }, { root, rootMargin: '90px 0px' });
    for (const row of root.children) observer.observe(row);
    return () => observer.disconnect();
  }, [matches, failed]);
  return <dialog className="regular-book" ref={dialog} aria-labelledby="regular-heading" onCancel={onClose}>
    <header className="regular-book__cover"><div><small>{place.label ?? place.name}</small><h2 id="regular-heading">{t('regular.title')}</h2></div>
      <button className="regular-close" autoFocus aria-label={t('card.close')} onClick={onClose}><IconX /></button></header>
      {!!rows?.length && <label className="regular-search"><i aria-hidden="true" /><input type="search" value={query}
        aria-label={t('regular.search')} placeholder={t('regular.search')} onChange={e => { if (list.current) list.current.scrollTop = 0; setQuery(e.target.value); }} /></label>}
      {failed ? <button className="regular-retry" onClick={() => setRetry(n => n + 1)}>{t('regular.retry')}</button> : !matches ? <p role="status">{t('regular.loading')}</p> :
        !matches.length ? <p role="status">{t(query ? 'regular.noMatch' : 'regular.empty')}</p> :
        <ul ref={list} className="regular-list">{matches.map(person => {
          const name = residentName(island.seed, person.id);
          const visits = t('regular.visits', { n: person.visits }) + ' · ' + t('regular.lastAt', { place: shopNames.get(person.lastShop) ?? t('regular.closed') });
          return <li key={person.id} data-resident={person.id}><button data-testid={'regular-' + person.id} className="regular-row" onClick={() => onLocate(person)}>
            {portraitIds.has(person.id) ? <Portrait seed={island.seed} id={person.id} /> : <span className="regular-portrait" aria-hidden="true" />}
            <span className="regular-row__copy"><strong>{name}</strong><span>{description(island.seed, person.id)}</span></span>
            <span className="regular-row__visits" title={visits}><span aria-hidden="true">♥ {person.visits}</span><span className="sr">{visits}</span></span>
          </button></li>;
        })}</ul>}
  </dialog>;
}

export function ResidentProfile({ who, onClose, returnView }: {
  who: Character; onClose: () => void;
  /** The view from before this follow began. Kept by the parent: the profile may unmount and come back while following. */
  returnView?: { current: CameraView | null };
}) {
  const { id, seed, role } = who;
  const population = useGame(s => s.economy?.peoplePresent ?? s.economy?.population);
  const place = useGame(s => who.shop ? s.economy?.places.find(p => p.objectId === who.shop) : undefined);
  const present = role !== 'resident' || population === undefined || id < population;
  const [restingBy, setRestingBy] = useState<string | null>(null);
  const [street, setStreet] = useState<StreetActivity>();
  useEffect(() => {
    if (!present || role !== 'resident') { setRestingBy(null); setStreet(undefined); return; }
    let lastActivity: StreetActivity | null | undefined = null;
    let previous: string | null | undefined;
    return onIslandFrame(() => {
      const person = window.__engine?.residentAt(id);
      const next = person?.mode === 'sit' ? person.likedShop ?? '' : null;
      if (person?.activity !== lastActivity) { lastActivity = person?.activity; setStreet(lastActivity); }
      if (next !== previous) { previous = next; setRestingBy(next); }
    });
  }, [present, role, id]);
  const nearbyShop = street?.shopId ?? restingBy;
  const neighbor = useGame(s => nearbyShop ? s.economy?.places.find(p => p.objectId === nearbyShop) : undefined);
  const previousView = useRef<CameraView | null>(null);
  useLayoutEffect(() => {
    previousView.current = window.__engine?.rig.captureView() ?? null;
  }, []);
  useLayoutEffect(() => {
    const engine = window.__engine;
    if (present) engine?.focusCharacter(who);
    return () => { engine?.focusResident(null); };
  }, [who, present]);
  const close = useCallback(() => {
    const engine = window.__engine;
    engine?.focusResident(null);
    // The view from before following began, even if a market, ledger or guestbook covered this profile in between.
    const back = returnView?.current ?? previousView.current;
    if (back) engine?.rig.restoreView(back);
    onClose();
  }, [onClose, returnView]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  const name = residentName(seed, id);
  const bio = role === 'staff' ? t('regular.bio.staff', { shop: place?.label ?? place?.name ?? t('regular.workplace') })
    : role === 'passenger' ? t('regular.bio.passenger') : description(seed, id);
  return <>
    {!present && <div className="resident-away"><Portrait key={seed + '/' + id} seed={seed} id={id} /></div>}
    <section className="resident-profile" aria-labelledby="resident-name" data-testid="resident-profile" data-resident={id} data-role={role} aria-live="polite">
      <h2 id="resident-name">{name}</h2>
      <hr />
      <p>{bio}</p>
      {present && restingBy !== null && <small>{neighbor ? t('regular.restBy', { shop: neighbor.label ?? neighbor.name }) : t('regular.resting')}</small>}
      {present && street && <small>{t(`regular.${street.kind}`, {
        peer: 'peer' in street ? residentName(seed, street.peer) : '', shop: neighbor?.label ?? neighbor?.name ?? t('regular.workplace'),
      })}</small>}
      {!present && <small>{t('regular.away')}</small>}
    </section>
    <button className="resident-exit regular-close" data-testid="resident-close" aria-label={t('regular.stop', { name })} onClick={close}><IconX /></button>
  </>;
}
