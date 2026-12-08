import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { StudioJobDTO } from '../../shared/api/contracts';
import { onIslandFrame } from '../frame';
import { t } from '../i18n';
import { useGame } from '../state/store';
import { IconHammer, IconX } from './icons';
import { ModelViewer } from './ModelViewer';
import { Thumb } from './Thumb';
import './studioDelivery.css';

export const titles = {
  submitting: 'craft.sending', queued: 'craft.queued', generating: 'craft.making', reviewing: 'craft.reviewing',
  revising: 'craft.revising', reconnecting: 'craft.connecting', ready: 'craft.ready', failed: 'studio.failed',
} as const;
export type Stage = keyof typeof titles;
type Site = NonNullable<StudioJobDTO['site']>;

/** Where a Studio job is, as one of the dial's stages. */
export function jobStage(job: StudioJobDTO, submitting: boolean, reconnecting: boolean): Stage {
  const active = job.status === 'queued' || job.status === 'generating';
  if (active && submitting) return 'submitting';
  if (active && reconnecting) return 'reconnecting';
  return job.status === 'generating' ? job.phase ?? 'generating' : job.status;
}

/** The three arcs stand for queue, modelling and review. The worker does not report a percentage. */
export function WorkDial({ stage, segment }: { stage: Stage; segment: number }) {
  return <span className="work-dial" role="progressbar" aria-label={t(titles[stage])} aria-valuetext={t(titles[stage])} data-testid="studio-delivery-progress">
    <svg className="work-dial__rim" viewBox="0 0 40 40" aria-hidden="true">
      {[0, 1, 2].map(i => <circle key={i} cx="20" cy="20" r="17" pathLength="100" strokeDasharray="29 71"
        transform={`rotate(${i * 120 - 87} 20 20)`} data-fill={i < segment ? 'done' : i === segment ? 'active' : 'waiting'} />)}
    </svg>
    <span className="work-dial__tool" aria-hidden="true">
      {stage === 'reviewing'
        ? <svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="5.4" /><path d="m14.3 14.3 5.4 5.4" /></svg>
        : <IconHammer />}
    </span>
  </span>;
}

/** Project both the footprint and its sign from the camera that just drew the island. */
function SiteMarker({ site, stage, children, testId = 'studio-delivery' }: { site: Site; stage: Stage; children: ReactNode; testId?: string }) {
  const outlineId = useId();
  const layer = useRef<HTMLDivElement>(null);
  const footprint = useRef<SVGPolygonElement>(null);
  const marker = useRef<HTMLDivElement>(null);
  const tx = site.x0 + site.w / 2;
  const tz = site.y0 + site.d / 2;
  useEffect(() => {
    const outline = [
      [site.x0, site.y0], [site.x0 + site.w, site.y0],
      [site.x0 + site.w, site.y0 + site.d], [site.x0, site.y0 + site.d],
    ];
    let revision = -1;
    return onIslandFrame(() => {
      const engine = window.__engine;
      const root = layer.current;
      if (!engine || !root || !marker.current || !footprint.current || engine.groundProjectionRevision === revision) return;
      revision = engine.groundProjectionRevision;
      const center = engine.screenAtTile(tx, tz, 0.08);
      const visibilityChanged = root.hidden !== !center;
      root.hidden = !center;
      if (!center) {
        if (visibilityChanged) root.dispatchEvent(new Event('craftlayout', { bubbles: true }));
        return;
      }
      const bounds = root.getBoundingClientRect();
      const local = (x: number, y: number) => [Math.round((x - bounds.left) * 4) / 4, Math.round((y - bounds.top) * 4) / 4];
      const [x, y] = local(center.x, center.y);
      const transform = `translate(${x}px, ${y}px)`;
      if (marker.current.style.transform !== transform || visibilityChanged) {
        marker.current.style.transform = transform;
        root.dispatchEvent(new Event('craftlayout', { bubbles: true }));
      }
      const points = outline.map(([cx, cz]) => engine.screenAtTile(cx, cz, 0.07, false));
      const polygon = points.every(p => p !== null) ? points.map(p => local(p.x, p.y).join(',')).join(' ') : '';
      if (footprint.current.getAttribute('points') !== polygon) footprint.current.setAttribute('points', polygon);
    });
  }, [tx, tz, site.x0, site.y0, site.w, site.d]);
  return <div className="craft-site" hidden ref={layer} data-testid={testId} data-stage={stage}>
    <svg className="craft-site__ground" width="100%" height="100%" aria-hidden="true">
      <defs><polygon ref={footprint} id={outlineId} pathLength="100" /></defs>
      <use className="craft-site__boundary" href={'#' + outlineId} />
      <use className="craft-site__light" href={'#' + outlineId} />
    </svg>
    <div className="craft-site__anchor" ref={marker}>
      <i className="craft-site__spark craft-site__spark--left" aria-hidden="true" />
      <i className="craft-site__spark craft-site__spark--right" aria-hidden="true" />
      <div className="craft-site__pin" data-tx={tx} data-tz={tz} data-testid="studio-site-marker">{children}</div>
    </div>
  </div>;
}

export function StudioDelivery({ onShelf = false }: { onShelf?: boolean }) {
  const job = useGame(s => s.studioJob);
  const viewer = useGame(s => s.viewer?.userId);
  const islandId = useGame(s => s.island?.id);
  const marketTab = useGame(s => s.marketTab);
  const cinematic = useGame(s => s.cinematic);
  // Once the design stands on the island its lot is no longer a delivery: no marked ground, no "View design" pin.
  const standing = useGame(s => {
    const made = s.studioJob?.status === 'ready' ? s.studioJob.result?.asset.id : undefined;
    return !!made && !!s.island?.objects.some(o => o.assetId === made);
  });
  const waiting = useGame(s => s.studioQueue);
  const finished = useGame(s => s.studioDone);
  const placed = useGame(s => s.island?.objects);
  if (!viewer) return null;
  const site = job && job.site?.islandId === islandId ? job.site : undefined;
  const current = job && (onShelf || (site && !standing))
    ? <Delivery key={viewer + '/' + job.id + '/' + job.createdAt} job={job} site={site} onShelf={onShelf} viewer={viewer} /> : null;
  if (onShelf) return current;
  if (marketTab || cinematic) return null;
  // Every order has its own lot: the one on the bench, the ones waiting behind it, and the finished ones not yet set down.
  return <>
    {finished.filter(done => done.id !== job?.id && done.site?.islandId === islandId && !placed?.some(o => o.assetId === done.result?.asset.id)).map(done =>
      <Delivery key={viewer + '/done/' + done.id} job={done} site={done.site} onShelf={false} viewer={viewer} done />)}
    {current}
    {waiting.filter(order => order.site?.islandId === islandId).map((order, i) =>
      <SiteMarker key={'wait/' + order.id} site={order.site!} stage="queued" testId="studio-queued">
        <WorkDial stage="queued" segment={-1} />
        <span className="craft-caption" role="status">{t('craft.waiting', { n: i + 1 })}</span>
        <button type="button" className="craft-failure__dismiss craft-wait__cancel" onClick={() => useGame.getState().cancelQueuedDesign(order.id)}
          aria-label={t('craft.cancelWaiting')} data-testid="studio-queued-cancel"><IconX /></button>
      </SiteMarker>)}
  </>;
}

function Delivery({ job, viewer, site, onShelf, done = false }: { job: StudioJobDTO; viewer: string; site?: Site; onShelf: boolean; done?: boolean }) {
  const submitting = useGame(s => !done && s.studioSubmitting);
  const reconnecting = useGame(s => !done && s.studioReconnecting);
  const placementDisabled = useGame(s => s.quick || !!s.edit?.saving);
  const [inspecting, setInspecting] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const storageKey = 'lands:studio-receipt:' + viewer;
  const asset = job.result?.asset;
  // A player may have dismissed or relocated the oversized original. Its usable edition gets its own notice.
  const fittedEdition = job.status === 'ready' && asset?.fittedFrom ? asset.id : undefined;
  const receipt = job.id + ':' + job.createdAt + ':' + job.status + (fittedEdition ? ':' + fittedEdition : '');
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(storageKey); } catch { return null; }
  });
  const dismiss = () => {
    if (done) { useGame.setState(s => ({ studioDone: s.studioDone.filter(d => d.id !== job.id) })); return; }
    setDismissed(receipt);
    try { localStorage.setItem(storageKey, receipt); } catch { /* This tab still remembers the choice. */ }
    // A failed design that is put away no longer holds up the orders behind it.
    if (job.status === 'failed') useGame.getState().skipFailedDesign();
  };
  const active = job.status === 'queued' || job.status === 'generating';
  const retryable = job.status === 'failed' && job.canRetry;
  const dismissedLegacy = !fittedEdition && dismissed === job.id + ':' + job.status;
  if (!active && !(onShelf && retryable) && (dismissed === receipt || dismissedLegacy)) return null;
  let stage: Stage = job.status === 'generating' ? job.phase ?? 'generating' : job.status;
  if (active && submitting) stage = 'submitting';
  if (active && reconnecting) stage = 'reconnecting';
  const title = t(titles[stage]);
  const inspect = () => { setUnavailable(false); setInspecting(true); };
  const chooseSpot = () => {
    if (asset && useGame.getState().placeAsset(asset.id)) { setInspecting(false); dismiss(); }
  };
  const placeHere = () => {
    if (!useGame.getState().placeStudioAtSite(job.id)) { setUnavailable(true); return; }
    setInspecting(false);
    dismiss();
  };
  const content = stage === 'ready' && asset
    ? <button type="button" className="craft-ready" data-testid="studio-delivery-inspect"
        aria-label={t('craft.inspect', { name: asset.name })} onClick={inspect}>
        <span className="craft-ready__model"><Thumb assetId={asset.id} size={38} /></span>
        <span className="craft-caption">{onShelf ? asset.name : t('craft.view')}</span>
      </button>
    : stage === 'failed'
      ? <div className="craft-failure">
          <div className="craft-failure__brief" role="alert">
            <strong>{title}</strong>
            <p>{job.error?.message ?? t('market.error.generation')}</p>
          </div>
          {!(onShelf && retryable) && <button type="button" className="craft-failure__dismiss" onClick={dismiss} aria-label={t('craft.dismiss')}><IconX /></button>}
          {retryable && (job.site && !site ? <small>{t('craft.originalIsland')}</small> : <div className="craft-failure__actions">
            <button type="button" className="craft-failure__retry" onClick={() => void useGame.getState().retryStudioJob()}>{t('craft.retry')}</button>
            {!onShelf && <button type="button" className="craft-failure__notes" onClick={() => useGame.getState().openMarket('mine')}>{t('craft.reviewNotes')}</button>}
          </div>)}
        </div>
      : <><WorkDial stage={stage} segment={job.status === 'queued' ? 0 : job.phase ? 2 : 1} />
          <span className="craft-caption" role="status">{title}</span></>;
  return <>
    {site && !onShelf ? <SiteMarker site={site} stage={stage}>{content}</SiteMarker>
      : <div className="craft-shelf" data-testid="studio-delivery" data-stage={stage}>{content}</div>}
    {inspecting && asset && createPortal(<ModelViewer asset={asset} onClose={() => setInspecting(false)}
      onPlace={site ? placeHere : chooseSpot} chooseOtherSpot={site ? chooseSpot : undefined}
      placementDisabled={placementDisabled} siteUnavailable={unavailable} />, document.body)}
  </>;
}
