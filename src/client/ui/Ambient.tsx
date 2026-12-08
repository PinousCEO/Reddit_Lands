import type { PlaceDTO } from '../../shared/api/contracts';
import { MAX_GRADE } from '../../shared/economy/grades';
import { useEffect, useRef, useState } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import { businessOwnerId, ownerAt } from '../../shared/world/land';
import { sound } from '../audio/sound';
import { t } from '../i18n';
import type { MoodName } from '../render/lighting/moods';
import { islandHour } from '../time';
import { watchHudBounds } from './hudBounds';
import { onIslandFrame } from '../frame';
import { useGame } from '../state/store';

declare global {
  interface Window {
    /** Exposed for end-to-end tests. */
    __sound?: typeof sound;
  }
}

const PINS: { name: MoodName; key: 'mood.day' | 'mood.golden' | 'mood.dusk' }[] = [
  { name: 'day', key: 'mood.day' },
  { name: 'golden', key: 'mood.golden' },
  { name: 'dusk', key: 'mood.dusk' },
];


/**
 * The island's clock. Light follows the island's own time (one island day
 * takes 24 real minutes and is the same for everyone looking). Tapping the
 * clock lets a visitor hold the light at a time of day they like, or let it run.
 */
export const Clock = () => {
  const auto = useGame((s) => s.autoTime);
  const mood = useGame((s) => s.mood);
  const [hour, setHour] = useState(() => islandHour(Date.now()));
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const id = window.setInterval(() => setHour(islandHour(Date.now())), 1000);
    return () => window.clearInterval(id);
  }, []);
  // Light held at a time of day: the dial shows that time, not the island clock running underneath.
  const held: Partial<Record<MoodName, number>> = { day: 12, golden: 17.6, dusk: 19.7 };
  const shown = auto ? hour : held[mood] ?? hour;
  const night = shown < 5.5 || shown >= 20;
  // The little sun (or moon) rides an arc across the dial.
  const span = night ? ((shown + 24 - 20) % 24) / 9.5 : (shown - 5.5) / 14.5;
  const x = 8 + span * 40;
  const y = 25 - Math.sin(Math.PI * span) * 17;
  // The sky behind it: dawn and evening are warm, midday is blue, night is deep.
  const sky = night ? 'night' : shown < 7.75 || shown >= 17.25 ? 'warm' : 'day';
  const a = useGame.getState();
  return (
    <div className={`clock${open ? ' is-open' : ''}`}>
      <button className="clock__face" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={t('clock.title')} title={t('clock.title')} data-hour={hour.toFixed(3)} data-testid="clock">
        {/* No numbers: where the sun (or the moon) stands says what time of day it is. */}
        <svg viewBox="0 0 56 30" className={`clock__sky clock__sky--${sky}`} aria-hidden data-testid="clock-sky">
          <rect x="0" y="0" width="56" height="26" rx="13" className="clock__air" />
          <path d="M8 25a20 17 0 0 1 40 0" className="clock__arc" />
          {night && <g className="clock__stars"><circle cx="14" cy="9" r="1" /><circle cx="27" cy="5" r="0.8" /><circle cx="41" cy="10" r="1" /><circle cx="47" cy="17" r="0.7" /></g>}
          <circle cx={x} cy={y} r={night ? 4.2 : 5} className={night ? 'clock__moon' : 'clock__sun'} />
          <path d="M3 26c9-5 16-5 25-1s17 3 25-1v6H3z" className="clock__ground" />
        </svg>
        {!auto && <em data-testid="clock-held">{t(`mood.${mood}`)}</em>}
      </button>
      {open && (
        <div className="clock__menu">
          <div className="clock__moods" role="radiogroup" aria-label={t('clock.title')}>
            <button role="radio" aria-checked={auto} className={auto ? 'is-on' : ''} onClick={a.setAutoTime} data-testid="mood-auto">
              {t('clock.auto')}
            </button>
            {PINS.map((p) => (
              <button key={p.name} role="radio" aria-checked={!auto && mood === p.name} className={!auto && mood === p.name ? 'is-on' : ''} onClick={() => a.setMood(p.name)} data-testid={`mood-${p.name}`}>
                {t(p.key)}
              </button>
            ))}
          </div>
          {/* Hides the controls and lets the camera drift: for watching the island or taking a picture. */}
          <button className="clock__photo" title={t('tool.cinematic.b')} onClick={() => { setOpen(false); a.setCinematic(true); }} data-testid="tool-cinematic">
            {t('tool.cinematic')}
          </button>
        </div>
      )}
    </div>
  );
};

/**
 * Sound: starts on the first touch (browsers require a gesture), and plays an
 * effect whenever something real happens in the game state.
 */
export const SoundToggle = () => {
  const [muted, setMuted] = useState(() => sound.isMuted());
  useEffect(() => {
    window.__sound = sound;
    const wake = (): void => sound.start();
    window.addEventListener('pointerdown', wake, { passive: true });
    window.addEventListener('keydown', wake);
    // Effects follow what actually changed, not which button was pressed.
    const unsubscribe = useGame.subscribe((s, p) => {
      const now = s.edit?.state.objects;
      const before = p.edit?.state.objects;
      if (now && before && now !== before) {
        if (now.length > before.length) sound.play('place');
        else if (now.length < before.length) sound.play('remove');
        else sound.play('rotate');
      }
      // Making a piece: the workshop is heard for as long as it takes, then the flourish.
      if (s.studioBusy !== p.studioBusy) sound.craft(s.studioBusy);
      if (s.studioResult && s.studioResult !== p.studioResult) sound.play('done');
      if (s.lastCreated && s.lastCreated !== p.lastCreated && !s.studioResult) sound.play('done');
      if (s.moneyPops.length > p.moneyPops.length) sound.play('spend');
      if (s.income && s.income !== p.income) sound.play('coin');
      if (s.daily && s.daily !== p.daily) sound.play('coin');
      if (s.selected && s.selected.id !== p.selected?.id) sound.play('tap');
      if ((s.marketTab !== null && p.marketTab === null) || (s.businessFor && !p.businessFor) || (s.ledgerOpen && !p.ledgerOpen)) sound.play('open');
      if ((s.edit?.error && s.edit.error !== p.edit?.error) || (s.marketError && s.marketError !== p.marketError) || (s.lotNote && s.lotNote !== p.lotNote)) sound.play('error');
    });
    return () => {
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
      unsubscribe();
    };
  }, []);
  const toggle = (): void => {
    sound.start();
    sound.setMuted(!muted);
    setMuted(!muted);
  };
  return (
    <button className={`sound${muted ? ' is-muted' : ''}`} onClick={toggle} aria-pressed={!muted} aria-label={t(muted ? 'sound.on' : 'sound.off')} title={t(muted ? 'sound.on' : 'sound.off')} data-testid="sound-toggle">
      <svg viewBox="0 0 20 20" aria-hidden>
        <path d="M3 8h3l4-3.500v11L6 12H3z" />
        {muted ? <path d="m13 8 4 4m0-4-4 4" className="sound__x" /> : <path d="M13 7.500a3.500 3.500 0 0 1 0 5M15 5.500a6.500 6.500 0 0 1 0 9" className="sound__waves" />}
      </svg>
    </button>
  );
};

/** A shop's stars and, under them, how full its gauge is. A full gauge on the viewer's own shop asks to be used. */
export const GradeGauge = ({ place, ready = false }: { place: PlaceDTO; ready?: boolean }) => {
  const full = place.gradeNeed !== null && place.gradeProgress >= place.gradeNeed;
  const label = place.gradeNeed === null ? t('grade.top', { n: place.grade }) : t('grade.progress', { grade: place.grade, n: place.gradeProgress, need: place.gradeNeed });
  return (
    <span className={`grade${full ? ' is-full' : ''}${full && ready ? ' is-ready' : ''}`} title={label} aria-label={label} data-testid="place-grade" data-grade={place.grade}>
      <span className="grade__stars" aria-hidden>
        {Array.from({ length: MAX_GRADE }, (_, i) => <i key={i} className={i < place.grade ? 'is-on' : ''} />)}
      </span>
      {place.gradeNeed !== null && (
        <span className="grade__bar" aria-hidden><i style={{ width: `${Math.round((place.gradeProgress / place.gradeNeed) * 100)}%` }} /></span>
      )}
    </span>
  );
};

/** Tap a roof label to visit that building, even before its owner opens shop. */
export const PlaceLabels = ({ island, reached = [] }: { island: IslandDTO; reached?: readonly { id: string }[] }) => {
  const places = useGame((s) => s.economy?.places);
  const ranking = useGame(s => s.economy?.ranking);
  const lit = useGame(s => s.spotlightLit);
  const podium = new Map(ranking?.slice(0, 3).map((row, i) => [row.userId, i + 1]));
  const me = useGame((s) => s.viewer?.userId ?? null);
  const root = useRef<HTMLDivElement>(null);
  const pickedId = useGame(s => s.edit ? null : s.selected?.id ?? null);
  useEffect(() => {
    const layer = root.current;
    const hud = layer?.parentElement;
    if (!layer || !hud || !layer.childElementCount) return;
    const tags = (Array.from(layer.children) as HTMLElement[]).sort((a, b) =>
      Number(a.dataset.rank ?? 4) - Number(b.dataset.rank ?? 4) ||
      Number(b.hasAttribute('data-owned')) - Number(a.hasAttribute('data-owned')))
      .map(tag => ({ tag, details: tag.firstElementChild as HTMLElement, medal: tag.children[1] as HTMLElement | undefined }));
    const hudBounds = watchHudBounds(hud);
    let lastProjection = -1;
    let lastBounds: DOMRect[] | null = null;
    const sizes = new ResizeObserver(() => { lastProjection = -1; });
    for (const { details, medal } of tags) {
      sizes.observe(details);
      if (medal) sizes.observe(medal);
    }
    const stop = onIslandFrame(() => {
      const engine = window.__engine;
      if (!engine) return;
      const bounds = hudBounds.read();
      if (lastProjection === engine.groundProjectionRevision && lastBounds === bounds) return;
      lastProjection = engine.groundProjectionRevision;
      lastBounds = bounds;
      type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;
      const occupied: Box[] = [...bounds];
      const fit = (anchor: { x: number; y: number }, width: number, height: number, compact: boolean, reserved?: Box) => {
        // A disc can lean to either side with its edge still touching the roof.
        for (const x of compact ? [anchor.x - width / 2, anchor.x, anchor.x - width] : [anchor.x - width / 2]) {
          const left = Math.max(4, Math.min(innerWidth - width - 4, x));
          const top = [anchor.y - height, anchor.y + 4].find(y => left + width <= innerWidth - 4 && y >= 4 && y + height <= innerHeight - 4 &&
            !occupied.some(r => r !== reserved && left < r.right + 4 && left + width > r.left - 4 && y < r.bottom + 4 && y + height > r.top - 4));
          if (top !== undefined) return { left, top, right: left + width, bottom: top + height };
        }
      };
      // Reserve the small discs before expanding even the first name tag. A wide
      // winner's label must not cover the medal on the neighbouring roof.
      const harborOverview = import.meta.env.MODE === 'harbor' && engine.getZoom() < 1.75;
      // A phone screen cannot carry a name card on every roof: until the player zooms right in, only their own
      // places, the day's winner and the places the selected building reaches keep a card. The rest of the
      // island stays visible, residents stay tappable and their speech bubbles have room.
      const crowdedPhone = innerWidth <= 600 && engine.getZoom() < 7;
      const projected = tags.map(({ tag, details, medal }) => {
        const id = tag.dataset.id ?? '';
        const pos = engine.screenAtTile(Number(tag.dataset.tx), Number(tag.dataset.tz), engine.heightOfObject(id) + 0.35);
        const anchor = pos && pos.x >= 0 && pos.x <= innerWidth && pos.y >= 0 && pos.y <= innerHeight ? pos : null;
        const reserved = anchor && medal ? fit(anchor, medal.offsetWidth, medal.offsetHeight, true) : undefined;
        if (reserved) occupied.push(reserved);
        const keyTag = tag.dataset.rank === '1' || !!details.querySelector('.is-mine') || tag.hasAttribute('data-reached') || tag.hasAttribute('data-crown') || tag.hasAttribute('data-lit');
        const showDetails = keyTag || (!harborOverview && !crowdedPhone && (!pickedId || innerWidth > 600));
        return { tag, anchor, reserved, showDetails, width: details.offsetWidth, height: details.offsetHeight };
      });
      // All measurements are complete before changing the DOM. The expanded
      // tag and compact medal keep their intrinsic dimensions in both modes.
      for (const { tag, anchor, reserved, width, height, showDetails } of projected) {
        const full = showDetails && anchor && fit(anchor, width, height, false, reserved);
        const box = full || reserved;
        if (full && reserved) Object.assign(reserved, full);
        else if (full) occupied.push(full);
        tag.toggleAttribute('data-medal-only', !!reserved && !full);
        tag.style.visibility = box ? 'visible' : 'hidden';
        if (box) {
          tag.style.left = (box.left + box.right) / 2 + 'px';
          tag.style.top = box.bottom + 'px';
        }
      }
      layer.dispatchEvent(new Event('rooflayout', { bubbles: true }));
    });
    return () => { stop(); sizes.disconnect(); hudBounds.dispose(); };
  }, [places, ranking, island.objects, island.claims, me, pickedId]);
  return (
    <div ref={root} className="anchors place-labels">
      {(places ?? []).map((p) => {
        const o = island.objects.find((x) => x.id === p.objectId);
        if (!o || o.id === pickedId) return null;
        const owner = businessOwnerId(o, p.operatorId, island.claims ?? []);
        if (!owner && !(p.licensed && p.offers.length) && !p.community) return null;
        const deed = ownerAt(island.claims ?? [], o.x, o.z);
        const name = o.owner === owner && o.ownerName || p.operatorId === owner && p.operatorName || deed?.owner === owner && deed?.ownerName;
        const rank = p.licensed && p.operatorId === owner && owner ? podium.get(owner) : undefined;
        const rankLabel = rank ? t('place.ownerRank', { rank }) : undefined;
        const offer = p.offers[0];
        return (
          <button key={p.objectId} type="button" className="place-tag" data-rank={rank} data-owned={owner ? '' : undefined} data-reached={reached.some(shop => shop.id === p.objectId) ? '' : undefined} data-crown={p.crown?.length ? p.crown.join(' ') : undefined} data-lit={lit.includes(p.objectId) ? '' : undefined} data-id={p.objectId} data-tx={o.x} data-tz={o.z} data-testid="place-tag"
            onClick={() => { window.__engine?.focusObject(o.id); useGame.getState().select(o); }}>
            <span className="place-tag__details">
              <b>{p.label ?? p.name}</b>
              <span className="place-tag__byline">
                {rank && <span className="place-tag__rank" role="img" aria-label={rankLabel} title={rankLabel}>#{rank}</span>}
                {/* Run by an island champion: residents come to see it. */}
                {p.crown?.length ? <span className="place-tag__crown" role="img" aria-label={t('crown.badge')} title={t('crown.badge')} data-testid="place-crown">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h10v3.5a5 5 0 0 1-10 0z M12 11.5V16M8.5 20h7l-.8-4h-5.4z" fill="currentColor" /><path d="M7 5H4.5a2.5 2.5 0 0 0 2.6 3.4M17 5h2.5a2.5 2.5 0 0 1-2.6 3.4" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>
                </span> : null}
                <u className={owner && owner === me ? 'is-mine' : ''} data-testid="place-owner">
                  {owner === null ? t('card.village') : owner && owner === me ? t('place.yours') : name ? `u/${name}` : t('card.otherPlayer')}
                </u>
              </span>
              {/* Walled in by buildings or water: its owner is told why nobody comes. */}
              {owner !== null && owner === me && p.licensed && p.reachableHomes === 0 && (
                <s className="place-tag__boost place-tag__warn" data-testid="place-no-path">{t('place.noPath')}</s>
              )}
              {offer && <em>{offer.mode === 'admission' && offer.price === 0
                ? t('biz.freeAdmission')
                : <>{offer.name}<i className="coin coin--text" aria-hidden />{offer.price}</>}</em>}
              {p.licensed && <GradeGauge place={p} ready={owner !== null && owner === me} />}
            </span>
            {rank && <span className="place-tag__medal" aria-hidden="true"><span className="place-tag__rank">#{rank}</span></span>}
          </button>
        );
      })}
    </div>
  );
};
