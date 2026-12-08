import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import type { FishingRecord } from '../../shared/world/fishing';
import type { GolfProgress } from '../../shared/world/harborGolf';
import { postcardRequest } from '../../shared/world/postcards';
import { skippingSpot } from '../render/skippingSpot';
import { t } from '../i18n';
import { harborApi } from './harborApi';
import './harborEvents.css';

export type HarborGame = 'fish' | 'golf' | 'photo' | 'skip';

/** column: one above another · compact: two to a row · row: side by side along the bottom · beside: a row next to the open guide. */
type RailLayout = 'column' | 'compact' | 'row' | 'beside';
const classOf = (kind: RailLayout) => 'events' + (kind === 'column' ? '' : kind === 'compact' ? ' events--compact' : ' events--row');
/** HUD pieces the medallions must leave clear. */
const RAIL_OBSTACLES = '.hud-left > *, .dock, .stats, .stats-day, .day-card, .ws-chip, .income, .daily, .purse, .moods';

/** Games whose content turns over every UTC day carry a fresh seal until they are opened that day. */
const seenKey = 'lands-harbor-seen';
const today = () => new Date().toISOString().slice(0, 10);
function seenToday(game: HarborGame) {
  try {
    return (JSON.parse(localStorage.getItem(seenKey) ?? '{}') as Record<string, string>)[game] === today();
  } catch {
    return true;
  }
}
function markSeen(game: HarborGame) {
  try {
    const seen = JSON.parse(localStorage.getItem(seenKey) ?? '{}') as Record<string, string>;
    localStorage.setItem(seenKey, JSON.stringify({ ...seen, [game]: today() }));
  } catch {
    /* Without storage the seal simply stays. */
  }
}
const skippingBest = (island: string, angler: string | null) => {
  try {
    return Number(localStorage.getItem(JSON.stringify(['lands-skipping', island, angler]))) || 0;
  } catch {
    return 0;
  }
};

/* Each medallion is a small enamel scene of the game it opens. */
const FishArt = () => (
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" fill="#f7dcae" />
    <circle cx="48" cy="15" r="7" fill="#ffefc6" />
    <path d="M-1 4 Q19 5 34 17" stroke="#fff8e8" strokeWidth="0.9" fill="none" />
    <path d="M0 30 Q8 27.4 16 30 T32 30 T48 30 T64 30 V64 H0Z" fill="#2f7c80" />
    <path d="M0 37 Q8 34.4 16 37 T32 37 T48 37 T64 37" stroke="#5aa59c" strokeWidth="1.6" fill="none" />
    <g className="ev-fish">
      <path d="M13 51 q9 -7.5 18 0 q-9 7.5 -18 0z" fill="#1d575c" />
      <path d="M30.5 51 l6.5 -4.4 v8.8z" fill="#1d575c" />
      <circle cx="17" cy="50.2" r="0.9" fill="#8fd0c2" />
    </g>
    <ellipse className="ev-ripple" cx="34" cy="30.6" rx="9" ry="2.6" fill="none" stroke="#dff4ec" strokeWidth="1.3" />
    <ellipse className="ev-ripple ev-ripple--late" cx="34" cy="30.6" rx="9" ry="2.6" fill="none" stroke="#dff4ec" strokeWidth="1.3" />
    <g className="ev-float">
      <line x1="34" y1="17" x2="34" y2="23.5" stroke="#4b3a2e" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M28.4 28.2 a5.6 5.6 0 0 1 11.2 0z" fill="#e2604c" />
      <path d="M28.4 28.2 a5.6 4.6 0 0 0 11.2 0z" fill="#fff6e2" />
      <rect x="28.4" y="27.5" width="11.2" height="1.4" fill="#4b3a2e" opacity="0.28" />
    </g>
  </svg>
);
const GolfArt = () => (
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" fill="#d3ebe1" />
    <path d="M-2 39 Q18 28 40 34 T66 30 V64 H-2Z" fill="#8cc47c" />
    <path d="M-2 48 Q22 38 44 44 T66 42 V64 H-2Z" fill="#6aa968" />
    <path d="M4 56 Q26 47 50 52" stroke="#82bb76" strokeWidth="5" fill="none" />
    <ellipse cx="42" cy="45" rx="5" ry="1.8" fill="#244a3c" />
    <line x1="42" y1="45" x2="42" y2="13" stroke="#fff4d8" strokeWidth="1.8" strokeLinecap="round" />
    <path className="ev-flag" d="M42 13.4 L56 18 L42 23z" fill="#e2806c" />
    <g className="ev-trail" fill="#fff6dd">
      <circle cx="27" cy="46.4" r="0.95" />
      <circle cx="31.4" cy="45.9" r="0.95" />
      <circle cx="35.8" cy="45.5" r="0.95" />
    </g>
    <ellipse cx="22" cy="50.4" rx="3.7" ry="1" fill="#2f5a3d" opacity="0.35" />
    <circle cx="21" cy="47" r="3.7" fill="#fffdf4" />
    <circle cx="19.9" cy="45.9" r="1.1" fill="#ffffff" />
  </svg>
);
const PhotoArt = () => (
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" fill="#f0b593" />
    <g className="ev-stamp">
      <rect x="15" y="13" width="34" height="39" fill="#fff6e2" />
      <rect x="15" y="13" width="34" height="39" fill="none" stroke="#f0b593" strokeWidth="3.3" strokeDasharray="0 4.1" strokeLinecap="round" />
      <rect x="19" y="17" width="26" height="24" fill="#a3d6c8" />
      <circle cx="38.5" cy="23" r="3.3" fill="#fff0c2" />
      <path d="M19 34 Q25 31 31 34 T45 33 V41 H19Z" fill="#4c9b98" />
      <path d="M25.1 22 h3.6 l1.1 13 h-5.8z" fill="#fff6e2" />
      <rect x="24.7" y="25.8" width="4.5" height="2.3" fill="#e2604c" />
      <rect x="24.3" y="30.6" width="5.4" height="2.3" fill="#e2604c" />
      <path d="M24.6 22 h4.6 l-2.3 -2.8z" fill="#c9634f" />
      <rect x="19" y="44.5" width="17" height="1.7" rx="0.85" fill="#cdb995" />
      <rect x="19" y="47.6" width="10" height="1.7" rx="0.85" fill="#cdb995" />
    </g>
    <g className="ev-postmark" stroke="#74533f" strokeWidth="1.25" fill="none">
      <circle cx="47" cy="18" r="8" />
      <path d="M22 9 q3.5 -2.2 7 0 t7 0 t7 0" />
      <path d="M22 13 q3.5 -2.2 7 0 t7 0" />
    </g>
  </svg>
);
const SkipArt = () => (
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" fill="#f7d0a6" />
    <circle cx="16" cy="18" r="6" fill="#ffe8bd" />
    <path d="M0 28 Q10 21 20 25.5 T40 24.5 T64 23 V28 H0Z" fill="#8f9fb2" />
    <path d="M0 28 H64 V64 H0Z" fill="#5d8eb3" />
    <path d="M6 34 H24 M36 33 H56 M12 40 H30" stroke="#86b0cd" strokeWidth="1.2" strokeLinecap="round" />
    <ellipse cx="46" cy="48" rx="7.4" ry="2.7" fill="none" stroke="#e2806c" strokeWidth="2.3" />
    <ellipse cx="46" cy="47.2" rx="7.4" ry="2.7" fill="none" stroke="#ffc2aa" strokeWidth="0.8" />
    <path className="ev-arc" d="M7 52 Q13.5 38 20 48 Q25 40 30 46.6 Q34 41.5 38 45.6" stroke="#fff5df" strokeWidth="1.6" fill="none" strokeDasharray="2 2.6" strokeLinecap="round" />
    <ellipse className="ev-splash" cx="20" cy="48.4" rx="3.6" ry="1.05" fill="none" stroke="#e1f0f8" strokeWidth="1" />
    <ellipse className="ev-splash ev-splash--late" cx="30" cy="47" rx="3" ry="0.9" fill="none" stroke="#e1f0f8" strokeWidth="1" />
    <g className="ev-stone">
      <ellipse cx="41.5" cy="42" rx="4.7" ry="2.2" fill="#9a968b" transform="rotate(-12 41.5 42)" />
      <ellipse cx="40.6" cy="41.2" rx="2.6" ry="0.85" fill="#cfcabd" transform="rotate(-12 40.6 41.2)" />
    </g>
  </svg>
);

type Medal = {
  game: HarborGame;
  name: string;
  label: string;
  art: ReactNode;
  tag?: string;
  fresh?: boolean;
  testId: string;
};

/**
 * The harbor's games, pinned to the lower-left corner of the island like posted events.
 * Every tag shows a real value: the island's fishing record, the player's golf level,
 * today's photo request, or the best stone-skipping score on this device.
 */
export function HarborEvents({
  island,
  player,
  angler,
  champion,
  golf,
  open,
}: {
  island: IslandDTO;
  player: boolean;
  angler: string | null;
  champion: FishingRecord | null;
  golf: boolean;
  open: (game: HarborGame) => void;
}) {
  const [level, setLevel] = useState<number | null>(null);
  useEffect(() => {
    if (!player) return;
    const abort = new AbortController();
    harborApi<GolfProgress>('golf', undefined, abort.signal)
      .then((pass) => {
        if (!abort.signal.aborted) setLevel(pass.level);
      })
      .catch(() => {
        /* The medallion still opens the course. */
      });
    return () => abort.abort();
  }, [player, island.id]);
  const [a, b] = postcardRequest(Date.now(), island.seed);
  const beach = skippingSpot(island) !== null;
  const best = skippingBest(island.id, angler);
  const medals: Medal[] = [
    {
      game: 'fish',
      name: t('harbor.fish'),
      label: champion ? t('harbor.fish.record', { n: champion.cm, name: champion.name }) : t('harbor.fish.open'),
      art: <FishArt />,
      tag: champion ? t('harbor.cm', { n: champion.cm }) : undefined,
      testId: 'tool-fish',
    },
    ...(golf
      ? [
          {
            game: 'golf' as const,
            name: t('harbor.golf'),
            label: level ? t('harbor.golf.level', { n: level }) : t('harbor.golf.guest'),
            art: <GolfArt />,
            tag: level ? t('harbor.level', { n: level }) : undefined,
            testId: 'harbor-golf-open',
          },
        ]
      : []),
    {
      game: 'photo',
      name: t('harbor.photo'),
      label: t('harbor.photo.today', { a, b }),
      art: <PhotoArt />,
      fresh: !seenToday('photo'),
      testId: 'harbor-photo-open',
    },
    ...(beach
      ? [
          {
            game: 'skip' as const,
            name: t('harbor.skip'),
            label: best ? t('harbor.skip.best', { n: best }) : t('harbor.skip.daily'),
            art: <SkipArt />,
            tag: best ? t('harbor.best', { n: best }) : undefined,
            fresh: !seenToday('skip'),
            testId: 'harbor-skip-open',
          },
        ]
      : []),
  ];
  // The medallions must never sit on the island tag, today's requests, an open guide, the stats or the menu.
  // Each candidate layout is laid out for real and measured (the nav's own box: the medallions' entrance
  // animation only transforms the children, so it cannot fool the measurement); the first that touches
  // nothing wins. Phones try a row along the bottom first, which keeps the left shore (the trophy tank and
  // the fishing boat) in view.
  const rail = useRef<HTMLElement>(null);
  const [layout, setLayout] = useState<{ kind: RailLayout; left?: number }>({ kind: 'column' });
  useEffect(() => {
    const hud = document.querySelector('.hud-left')?.parentElement ?? document.body;
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const el = rail.current;
        if (!el) return;
        const obstacles = [...hud.querySelectorAll<HTMLElement>(RAIL_OBSTACLES)]
          .filter(node => !el.contains(node) && getComputedStyle(node).visibility !== 'hidden')
          .map(node => node.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0);
        const zoom = parseFloat(getComputedStyle(el).zoom) || 1;
        const phone = innerWidth <= 460 || (innerHeight <= 600 && innerWidth <= 1000);
        const order: RailLayout[] = phone ? ['row', 'compact', 'column', 'beside'] : ['column', 'compact', 'beside', 'row'];
        const overlap = (box: DOMRect) => obstacles.reduce((sum, r) =>
          sum + Math.max(0, Math.min(box.right, r.right + 8) - Math.max(box.left, r.left - 8)) *
                Math.max(0, Math.min(box.bottom, r.bottom + 8) - Math.max(box.top, r.top - 8)), 0);
        const outside = (box: DOMRect) => box.top < 8 || box.right > innerWidth - 8;
        let best: { kind: RailLayout; left?: number; cost: number } | null = null;
        for (const kind of order) {
          let left: number | undefined;
          if (kind === 'beside') {
            // Stand to the right of whatever is above the corner (the open guide), on the same baseline.
            el.className = classOf('row');
            el.style.left = '';
            const rowBox = el.getBoundingClientRect();
            const blockers = obstacles.filter(r => r.left < rowBox.right && rowBox.left < r.right && r.bottom > rowBox.top - 8 && r.top < rowBox.bottom + 8);
            if (!blockers.length) continue;
            left = (Math.max(...blockers.map(r => r.right)) + 12) / zoom;
          }
          el.className = classOf(kind);
          el.style.left = left === undefined ? '' : left + 'px';
          const box = el.getBoundingClientRect();
          const cost = overlap(box) + (outside(box) ? 1e6 : 0);
          if (!best || cost < best.cost) best = { kind, left, cost };
          if (cost === 0) break;
        }
        if (!best) return;
        const chosen = best;
        el.className = classOf(chosen.kind);
        el.style.left = chosen.left === undefined ? '' : chosen.left + 'px';
        el.dataset.layout = chosen.kind;
        setLayout(prev => prev.kind === chosen.kind && prev.left === chosen.left ? prev : { kind: chosen.kind, left: chosen.left });
      });
    };
    fit();
    // Guide opening or closing, today's pill appearing, the Studio notice, a resize: lay out again.
    const watch = new ResizeObserver(fit);
    const observed = new Set<Element>();
    const track = () => { for (const node of hud.querySelectorAll(RAIL_OBSTACLES)) if (!observed.has(node)) { observed.add(node); watch.observe(node); } };
    track();
    const changes = new MutationObserver(() => { track(); fit(); });
    changes.observe(hud, { childList: true, subtree: false });
    const left = document.querySelector('.hud-left');
    if (left) changes.observe(left, { childList: true });
    window.addEventListener('resize', fit);
    return () => { cancelAnimationFrame(frame); watch.disconnect(); changes.disconnect(); window.removeEventListener('resize', fit); };
  }, [medals.length]);
  return (
    <nav ref={rail} className={classOf(layout.kind)} style={layout.left === undefined ? undefined : { left: layout.left }}
      aria-label={t('harbor.games')} data-testid="harbor-events" data-layout={layout.kind}>
      {medals.map((m, i) => (
        <button
          key={m.game}
          type="button"
          className={'event event--' + m.game}
          style={{ '--i': i } as CSSProperties}
          data-testid={m.testId}
          aria-label={m.fresh ? m.label + ' ' + t('harbor.new') + '.' : m.label}
          title={m.label}
          onClick={() => {
            markSeen(m.game);
            open(m.game);
          }}
        >
          <span className="event__disc">{m.art}</span>
          <b className="event__name">{m.name}</b>
          {m.tag && <span className="event__tag">{m.tag}</span>}
          {m.fresh && <i className="event__fresh" aria-hidden="true" />}
        </button>
      ))}
    </nav>
  );
}
