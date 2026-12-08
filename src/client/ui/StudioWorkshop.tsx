import { PolicyLinks } from './PolicyLinks';
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { StudioJobDTO } from '../../shared/api/contracts';
import { MARKET_RULES } from '../../shared/assets/custom';
import { marineSubject } from '../../shared/assets/marine';
import { coastalSubject } from '../../shared/assets/coastalPurpose';
import { MAX_LOT, tileNeeds } from '../../shared/world/editor';
import { basicDesignLot, designGold, pricedDesignFootprint } from '../../shared/economy/benchmarks';
import { t } from '../i18n';
import { STUDIO_QUEUE_MAX, useGame } from '../state/store';
import { GoldShop } from './GoldShop';
import { ERRORS, IDEAS, verdictOf } from './Studio';
import { WorkDial, jobStage, titles } from './StudioDelivery';
import { Thumb } from './Thumb';
import { ModelViewer } from './ModelViewer';
import { IconX } from './icons';
import './studioWorkshop.css';

/**
 * Workshop pieces the player has already placed or put away, so the corner notice does not keep calling them.
 * Kept per attempt (id and start time): a failed piece that was put away and later retried from My designs
 * is a new attempt and must be announced when it is ready.
 */
const attemptOf = (job: Pick<StudioJobDTO, 'id' | 'createdAt'>): string => job.id + '@' + job.createdAt;
export const isTaken = (taken: string[], job: Pick<StudioJobDTO, 'id' | 'createdAt'>): boolean => taken.includes(attemptOf(job));
const takenKey = (viewer: string) => 'lands:workshop-taken:' + viewer;
export function takenJobs(viewer: string | null): string[] {
  if (!viewer) return [];
  try { return JSON.parse(localStorage.getItem(takenKey(viewer)) ?? '[]') as string[]; } catch { return []; }
}
export function takeJob(viewer: string | null, job: Pick<StudioJobDTO, 'id' | 'createdAt'>): void {
  if (!viewer) return;
  const id = attemptOf(job);
  try { localStorage.setItem(takenKey(viewer), JSON.stringify([...takenJobs(viewer).filter(x => x !== id), id].slice(-30))); } catch { /* This tab forgets it on reload. */ }
  window.dispatchEvent(new Event('lands-workshop-taken'));
}
export function useTaken(viewer: string | null): string[] {
  const [taken, setTaken] = useState(() => takenJobs(viewer));
  useEffect(() => {
    const update = () => setTaken(takenJobs(viewer));
    update();
    window.addEventListener('lands-workshop-taken', update);
    return () => window.removeEventListener('lands-workshop-taken', update);
  }, [viewer]);
  return taken;
}

/** Ids of player designs standing on the island or in the open building draft. */
export function usePlacedDesigns(): Set<string> {
  const key = useGame(s => [...(s.island?.objects ?? []), ...(s.edit?.state.objects ?? [])]
    .filter(o => !o.assetId.startsWith('builtin:')).map(o => o.assetId).sort().join(','));
  return useMemo(() => new Set(key ? key.split(',') : []), [key]);
}

/** Puts a finished workshop piece into the building draft (opening one if needed) and leaves the workshop. */
export function placeFromWorkshop(job: StudioJobDTO, viewer: string | null): boolean {
  const asset = job.result?.asset;
  if (!asset || !useGame.getState().placeAsset(asset.id)) return false;
  takeJob(viewer, job);
  useGame.setState(s => ({ studioDone: s.studioDone.filter(d => d.id !== job.id), workshopOpen: false }));
  return true;
}

/**
 * The size of the piece, picked on a little isometric board seen the way the island is: drag from the far corner
 * (or tap a tile) and the plot rises from the grass, tile lines and all.
 */
const ISO = (() => {
  const n = MAX_LOT, tw = 20, th = 10, top = 44, slab = 12, board = 7;
  const width = n * tw, height = top + n * th + board + 4, ox = width / 2;
  /** Screen point of a ground corner (gx along the right edge, gz along the left), lifted by `up`. */
  const at = (gx: number, gz: number, up = 0): [number, number] => [ox + (gx - gz) * tw / 2, top + (gx + gz) * th / 2 - up];
  const poly = (points: [number, number][]) => points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return { n, tw, th, top, slab, board, width, height, ox, at, poly };
})();

function SizeMat({ size, water, onSize }: { size: [number, number]; water: boolean; onSize: (size: [number, number]) => void }) {
  const mat = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const cellAt = (e: ReactPointerEvent): [number, number] | null => {
    const box = mat.current?.querySelector('svg')?.getBoundingClientRect();
    if (!box) return null;
    // Back from the screen to the board: the inverse of the isometric projection.
    const x = ((e.clientX - box.left) / box.width) * ISO.width - ISO.ox;
    const y = ((e.clientY - box.top) / box.height) * ISO.height - ISO.top;
    const gx = (x / (ISO.tw / 2) + y / (ISO.th / 2)) / 2, gz = (y / (ISO.th / 2) - x / (ISO.tw / 2)) / 2;
    return [Math.min(MAX_LOT, Math.max(1, Math.ceil(gx))), Math.min(MAX_LOT, Math.max(1, Math.ceil(gz)))];
  };
  // Under a mouse, the size a click would pick shows as a dashed outline on the grass.
  const [hover, setHover] = useState<[number, number] | null>(null);
  const [w, d] = size;
  const { at, poly, n, slab, board } = ISO;
  const labelAt = at(w / 2, d / 2, slab + 16);
  const ghost = hover && (hover[0] !== w || hover[1] !== d) ? hover : null;
  // A smaller size is marked on the plot's top; a larger one on the grass around it.
  const shrink = !!ghost && ghost[0] <= w && ghost[1] <= d;
  const ghostAt = (up: number) => ghost && <polygon className="ws-iso__ghost" points={poly([at(0, 0, up), at(ghost[0], 0, up), at(ghost[0], ghost[1], up), at(0, ghost[1], up)])} />;
  return (
    <div
      ref={mat}
      className={'ws-mat' + (water ? ' ws-mat--water' : '')}
      role="slider"
      tabIndex={0}
      aria-label={t('workshop.size')}
      aria-valuetext={t('workshop.sizeValue', { w: size[0], d: size[1] })}
      aria-valuenow={size[0] * size[1]}
      data-testid="workshop-mat"
      data-iso={JSON.stringify({ width: ISO.width, height: ISO.height, ox: ISO.ox, top: ISO.top, tw: ISO.tw, th: ISO.th })}
      onPointerDown={(e) => {
        const cell = cellAt(e);
        if (!cell) return;
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        onSize(cell);
      }}
      onPointerMove={(e) => {
        const cell = cellAt(e);
        if (!dragging.current) {
          if (e.pointerType === 'mouse') setHover(cell);
          return;
        }
        if (cell && (cell[0] !== size[0] || cell[1] !== size[1])) onSize(cell);
      }}
      onPointerUp={() => { dragging.current = false; }}
      onPointerCancel={() => { dragging.current = false; }}
      onPointerLeave={() => setHover(null)}
      onKeyDown={(e) => {
        const step: Record<string, [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
        const s = step[e.key];
        if (!s) return;
        e.preventDefault();
        onSize([Math.min(MAX_LOT, Math.max(1, size[0] + s[0])), Math.min(MAX_LOT, Math.max(1, size[1] + s[1]))]);
      }}
    >
      <svg viewBox={`0 0 ${ISO.width} ${ISO.height}`} aria-hidden="true">
        {/* The board: grass (or sea) on top, soil down its two near sides. */}
        <polygon className="ws-iso__side ws-iso__side--left" points={poly([at(0, n), at(n, n), at(n, n, -board), at(0, n, -board)])} />
        <polygon className="ws-iso__side ws-iso__side--right" points={poly([at(n, 0), at(n, n), at(n, n, -board), at(n, 0, -board)])} />
        <polygon className="ws-iso__ground" points={poly([at(0, 0), at(n, 0), at(n, n), at(0, n)])} />
        {Array.from({ length: n - 1 }, (_, i) => i + 1).map(i => <g key={i} className="ws-iso__grid">
          <line x1={at(i, 0)[0]} y1={at(i, 0)[1]} x2={at(i, n)[0]} y2={at(i, n)[1]} />
          <line x1={at(0, i)[0]} y1={at(0, i)[1]} x2={at(n, i)[0]} y2={at(n, i)[1]} />
        </g>)}
        {/* What a click there would make, outlined. */}
        {!shrink && ghostAt(0)}
        {/* The plot: it rises out of the board at the chosen size. */}
        <g className="ws-iso__plot">
          <polygon className="ws-iso__shadow" points={poly([at(0, 0), at(w, 0), at(w + 0.35, d + 0.35), at(0, d)])} />
          <polygon className="ws-iso__face ws-iso__face--left" points={poly([at(0, d, slab), at(w, d, slab), at(w, d), at(0, d)])} />
          <polygon className="ws-iso__face ws-iso__face--right" points={poly([at(w, 0, slab), at(w, d, slab), at(w, d), at(w, 0)])} />
          <polygon className="ws-iso__top" points={poly([at(0, 0, slab), at(w, 0, slab), at(w, d, slab), at(0, d, slab)])} />
          {Array.from({ length: w - 1 }, (_, i) => i + 1).map(i => <line key={'x' + i} className="ws-iso__tile" x1={at(i, 0, slab)[0]} y1={at(i, 0, slab)[1]} x2={at(i, d, slab)[0]} y2={at(i, d, slab)[1]} />)}
          {Array.from({ length: d - 1 }, (_, i) => i + 1).map(i => <line key={'z' + i} className="ws-iso__tile" x1={at(0, i, slab)[0]} y1={at(0, i, slab)[1]} x2={at(w, i, slab)[0]} y2={at(w, i, slab)[1]} />)}
          <polygon className="ws-iso__edge" points={poly([at(0, 0, slab), at(w, 0, slab), at(w, d, slab), at(0, d, slab)])} />
        </g>
        {shrink && ghostAt(slab)}
        <g className="ws-iso__label" transform={`translate(${labelAt[0].toFixed(1)} ${Math.max(14, labelAt[1]).toFixed(1)})`}>
          <rect x={-22} y={-11} width={44} height={20} rx={6} />
          <text x={0} y={4} textAnchor="middle">{w} × {d}</text>
        </g>
      </svg>
    </div>
  );
}

/** The ground the finished piece asks for, as tiles: sea tiles it must stand in and the tiles that may be land. */
function TileNeeds({ sea, land, water }: { sea: number; land: number; water: boolean }) {
  const shown = Math.min(sea + land, 24);
  return (
    <div className="ws-needs" data-testid="workshop-needs" data-sea={sea} data-land={land}>
      <span className="ws-needs__tiles" aria-hidden>
        {Array.from({ length: shown }, (_, i) => <i key={i} className={i < sea ? 'is-sea' : 'is-land'} />)}
      </span>
      <span>{water ? t('workshop.needsWater', { sea, land }) : t('workshop.needsLand', { n: land })}</span>
    </div>
  );
}

/** What is on the turntable: the order on the bench, the finished piece, or why it failed. */
function Turntable({ job, viewer }: { job: StudioJobDTO | null; viewer: string | null }) {
  const submitting = useGame(s => s.studioSubmitting);
  const reconnecting = useGame(s => s.studioReconnecting);
  const [inspecting, setInspecting] = useState(false);
  if (!job) return <div className="ws-stage ws-stage--empty"><span className="ws-stage__disc" aria-hidden /><p>{t('workshop.empty')}</p></div>;
  const stage = jobStage(job, submitting, reconnecting);
  const asset = job.result?.asset;
  if (stage === 'ready' && asset) {
    const verdict = verdictOf(asset);
    const needs = tileNeeds(asset);
    return (
      <div className="ws-stage ws-stage--ready" data-testid="workshop-ready">
        <span className="ws-stage__burst" aria-hidden />
        <button className="ws-stage__model" onClick={() => setInspecting(true)} aria-label={t('market.inspect', { name: asset.name })}>
          <Thumb assetId={asset.id} size={180} />
        </button>
        <h3 data-testid="workshop-name">{asset.name}</h3>
        <p className="ws-stage__facts">{asset.footprint[0]} × {asset.footprint[1]} · {verdict.name}</p>
        <TileNeeds sea={needs.sea} land={needs.land} water={!!asset.onWater} />
        <p className="ws-stage__what">{verdict.what}</p>
        <div className="ws-stage__actions">
          <button className="studio__go studio__go--small" onClick={() => placeFromWorkshop(job, viewer)} data-testid="workshop-place">{t('workshop.place')}</button>
        </div>
        <small>{t('workshop.owned')}</small>
        {inspecting && <ModelViewer asset={asset} onClose={() => setInspecting(false)} />}
      </div>
    );
  }
  if (stage === 'failed') {
    return (
      <div className="ws-stage ws-stage--failed" role="alert" data-testid="workshop-failed">
        <strong>{t('studio.failed')}</strong>
        <p>{job.error?.message ?? t('market.error.generation')}</p>
        <div className="ws-stage__actions">
          {job.canRetry && <button className="studio__go studio__go--small" onClick={() => void useGame.getState().retryStudioJob()}>{t('workshop.retry')}</button>}
          <button className="studio__ghost" onClick={() => { takeJob(viewer, job); useGame.getState().skipFailedDesign(); }}>{t('workshop.dismiss')}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="ws-stage ws-stage--working" data-testid="workshop-working" data-stage={stage}>
      <span className="ws-stage__disc ws-stage__disc--spin" aria-hidden />
      <WorkDial stage={stage} segment={job.status === 'queued' ? 0 : job.phase ? 2 : 1} />
      <strong role="status">{t(titles[stage])}</strong>
      <p className="ws-stage__prompt">“{job.prompt}”</p>
    </div>
  );
}

/**
 * The Studio workshop: a room of its own. The player sets the size on the mat and describes the piece;
 * it is made on the turntable and saved to their designs. The island and any unsaved building draft are untouched.
 */
export function StudioWorkshop() {
  const viewer = useGame(s => s.viewer?.userId ?? null);
  const gold = useGame(s => s.gold);
  const generator = useGame(s => s.generator);
  const error = useGame(s => s.marketError);
  const job = useGame(s => s.studioJob);
  const queue = useGame(s => s.studioQueue);
  const done = useGame(s => s.studioDone);
  const occupied = useGame(s => s.studioBusy || s.studioSubmitting || s.studioReconnecting);
  const editing = useGame(s => !!s.edit);
  const taken = useTaken(viewer);
  const [size, setSize] = useState<[number, number]>([2, 2]);
  const [prompt, setPrompt] = useState('');
  const [clock, setClock] = useState(Date.now);
  const a = useGame.getState();
  useEffect(() => {
    if (!gold?.freeDesignAt || gold.freeDesignAt <= Date.now()) return;
    const timer = window.setTimeout(() => setClock(Date.now()), gold.freeDesignAt - Date.now() + 1);
    return () => clearTimeout(timer);
  }, [gold?.freeDesignAt]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') a.closeWorkshop(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [a]);

  const water = !!prompt.trim() && !!(marineSubject(prompt) || coastalSubject(prompt));
  const footprint = pricedDesignFootprint(prompt, size) ?? size;
  const price = designGold(prompt, footprint);
  // The queue is budgeted: Gold already promised to the order on the bench and the waiting ones is not spent twice,
  // and the free daily design goes to the first order that can use it, queued or not.
  const benchOrder = useGame(s => s.studioBench);
  const reserved = (occupied && benchOrder && !benchOrder.daily ? benchOrder.price : 0) + queue.reduce((n, o) => n + (o.daily ? 0 : o.price ?? 0), 0);
  const dailyPromised = (occupied && !!benchOrder?.daily) || queue.some(o => o.daily);
  const daily = !dailyPromised && !!gold && gold.freeDesignAt !== undefined && gold.freeDesignAt <= Math.max(clock, Date.now()) && basicDesignLot(footprint);
  const enough = daily || (gold?.balance ?? 0) - reserved >= price;
  const full = queue.length >= STUDIO_QUEUE_MAX;
  // Only workshop pieces live here; a design ordered for a marked lot is announced on that lot.
  const placed = usePlacedDesigns();
  const unplaced = (j: StudioJobDTO) => !isTaken(taken, j) && !(j.result && placed.has(j.result.asset.id));
  const bench = job && !job.site && unplaced(job) ? job : null;
  const ready = done.filter(d => !d.site && d.id !== job?.id && unplaced(d));
  const side = Math.max(size[0], size[1]);
  // On a phone the turntable sits below the order form: bring it into view when an order starts and when it finishes.
  const turn = useRef<HTMLDivElement>(null);
  const benchState = bench ? bench.id + ':' + bench.status : '';
  useEffect(() => {
    if (benchState && window.innerWidth <= 860) turn.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [benchState]);

  return (
    <div className="ws-veil" data-testid="workshop">
      <section className="ws-room" role="dialog" aria-modal="true" aria-labelledby="ws-title">
        <div className="studio__awning ws-awning" aria-hidden />
        <header className="ws-head">
          <div>
            <small>{t('workshop.kicker')}</small>
            <h2 id="ws-title">{t('workshop.title')}</h2>
            <p>{t('workshop.lead')}</p>
          </div>
          <button className="ws-close" onClick={a.closeWorkshop} aria-label={t('workshop.close')} data-testid="workshop-close"><IconX /></button>
        </header>

        <div className="ws-body">
          <div className="ws-bench">
            <div className="ws-size">
              <span>{t('workshop.size')}</span>
              <b data-testid="workshop-size">{t('workshop.sizeValue', { w: size[0], d: size[1] })}</b>
            </div>
            <SizeMat size={size} water={water} onSize={setSize} />
            <p className="ws-hint">{water ? t('workshop.water') : prompt.trim() ? t('workshop.land') : t('workshop.sizeHint')}</p>
            {(footprint[0] !== size[0] || footprint[1] !== size[1]) &&
              <p className="ws-hint" data-testid="workshop-fitted">{t('studio.designSize', { w: footprint[0], d: footprint[1] })}</p>}
          </div>

          <div className="ws-order">
            <p className="studio__judge">
              {generator ? (generator.isMock ? <span data-testid="mock-note">{t('studio.mock')}</span> : t('studio.judge'))
                : t(generator === null ? 'studio.unavailable' : 'studio.checking')}
            </p>
            <div className="studio__paper">
              <textarea
                value={prompt}
                maxLength={MARKET_RULES.maxPromptLength}
                rows={3}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={t('studio.placeholder')}
                data-testid="create-prompt"
              />
              <div className="studio__ideas">
                {IDEAS(side).map((idea) => <button key={idea} onClick={() => setPrompt(idea)}>{idea}</button>)}
              </div>
            </div>
            {error && <p className="mk-error studio__error" role="alert" data-testid="studio-error">{t(ERRORS[error] ?? 'market.error.generic')}</p>}
            {full && <p className="studio__note" role="status">{t('workshop.queueFull')}</p>}
            <button
              className="studio__go"
              disabled={!generator || !enough || full || prompt.trim().length < 1}
              onClick={() => { void a.createInWorkshop(prompt.trim(), size, daily, daily ? 0 : price); setPrompt(''); }}
              data-testid="create-go"
            >
              <span>{t(occupied ? 'workshop.queue' : 'workshop.make')}</span>
              <span className="studio__medal">{daily ? t('studio.daily.free') : <><i className="gold" aria-hidden />{price}</>}</span>
            </button>
            <p className="studio__purse">
              <span><i className="gold" aria-hidden />{gold?.balance ?? 0}</span>
              {reserved > 0 && <em data-testid="workshop-reserved">{t('workshop.reserved', { n: reserved })}</em>}
              {!enough && <b>{t('market.error.gold')}</b>}
            </p>
            <GoldShop />
            <PolicyLinks lead={t('policy.studio')} />
          </div>

          <div className="ws-turn" ref={turn}>
            <div className="ws-size ws-turn__head"><span>{t('workshop.turntable')}</span></div>
            <Turntable job={bench} viewer={viewer} />
            {(queue.length > 0 || ready.length > 0) && (
              <ol className="ws-line" aria-label={t('workshop.waiting')}>
                {ready.map(d => (
                  <li key={d.id} className="ws-line__ready">
                    <button onClick={() => placeFromWorkshop(d, viewer)} aria-label={t('workshop.place') + ': ' + (d.result?.asset.name ?? '')} data-testid="workshop-line-place">
                      {d.result && <Thumb assetId={d.result.asset.id} size={44} />}
                      <span>{d.result?.asset.name}</span>
                    </button>
                  </li>
                ))}
                {queue.map((order, i) => (
                  <li key={order.id} className="ws-line__wait" data-testid="workshop-queued">
                    <i aria-hidden>{i + 1}</i>
                    <span>{order.prompt}</span>
                    <button onClick={() => a.cancelQueuedDesign(order.id)} aria-label={t('craft.cancelWaiting')}><IconX /></button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
        {editing && <p className="ws-foot" data-testid="workshop-draft-safe">{t('workshop.draftSafe')}</p>}
      </section>
    </div>
  );
}

/** A small notice in the corner of the island or the editor while a workshop piece is being made or waits to be placed. */
export function StudioChip() {
  const viewer = useGame(s => s.viewer?.userId ?? null);
  const job = useGame(s => s.studioJob);
  const done = useGame(s => s.studioDone);
  const queue = useGame(s => s.studioQueue);
  const submitting = useGame(s => s.studioSubmitting);
  const reconnecting = useGame(s => s.studioReconnecting);
  const hidden = useGame(s => s.workshopOpen || s.marketTab !== null || s.cinematic);
  const taken = useTaken(viewer);
  const placed = usePlacedDesigns();
  if (hidden || !viewer) return null;
  // A piece already standing on the island or in the draft (placed from Owned, say) needs no more calling.
  const unplaced = (j: StudioJobDTO) => !isTaken(taken, j) && !(j.result && placed.has(j.result.asset.id));
  const current = job && !job.site && unplaced(job) ? job : null;
  const waiting = done.filter(d => !d.site && d.id !== job?.id && unplaced(d));
  const shown = waiting[0] ?? current;
  if (!shown) return null;
  const stage = jobStage(shown, shown === job && submitting, shown === job && reconnecting);
  const asset = shown.result?.asset;
  // Everything else: other finished pieces to place, and what is still being made or waits in line.
  const others = [...waiting, ...(current ? [current] : [])].filter(j => j !== shown);
  const moreReady = others.filter(j => j.status === 'ready').length;
  const inLine = queue.filter(o => !o.site).length + others.length - moreReady;
  const open = () => useGame.getState().openWorkshop();
  return (
    <div className={'ws-chip ws-chip--' + stage} data-testid="studio-chip" data-stage={stage}>
      {stage === 'ready' && asset ? (
        <button className="ws-chip__main" onClick={() => placeFromWorkshop(shown, viewer)} data-testid="studio-chip-place">
          <span className="ws-chip__thumb"><Thumb assetId={asset.id} size={36} /></span>
          <span><b>{asset.name}</b><small>{t('workshop.chip.ready')}</small></span>
        </button>
      ) : stage === 'failed' ? (
        <button className="ws-chip__main" onClick={open}><span><b>{shown.prompt}</b><small>{t('workshop.chip.failed')}</small></span></button>
      ) : (
        <button className="ws-chip__main" onClick={open} data-testid="studio-chip-open">
          <WorkDial stage={stage} segment={shown.status === 'queued' ? 0 : shown.phase ? 2 : 1} />
          <span><b>{shown.prompt}</b><small>{t(titles[stage])}</small></span>
        </button>
      )}
      {moreReady > 0 && <i className="ws-chip__more">{t('workshop.chip.moreReady', { n: moreReady })}</i>}
      {inLine > 0 && <i className="ws-chip__more">{t('workshop.chip.queue', { n: inLine })}</i>}
    </div>
  );
}
