import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import type { CameraView } from '../render/camera/cameraRig';
import { GLOW_GOLD } from '../render/championGlow';
import { num, t } from '../i18n';
import { useGame, type SpotlightRequest } from '../state/store';
import { IconX } from './icons';
import './championSpotlight.css';

type Who = { userId: string | null; name: string };
type Operator = { objectId: string; operatorId: string | null; operatorName: string | null };

/** Where someone works on this island: buildings they own, and shops they run (a tenant's shop counts). */
export const placesOf = (island: IslandDTO, who: Who, operators: readonly Operator[] = []): string[] => {
  const name = who.name.toLowerCase();
  const theirs = (id: string | null | undefined, label: string | null | undefined) => who.userId ? id === who.userId : label?.toLowerCase() === name;
  const ids = new Set<string>();
  for (const o of island.objects) {
    const def = getBuiltinAsset(o.assetId);
    if (def && (def.category === 'building' || def.category === 'landmark') && theirs(o.owner, o.ownerName)) ids.add(o.id);
  }
  for (const p of operators) if (theirs(p.operatorId, p.operatorName) && island.objects.some(o => o.id === p.objectId)) ids.add(p.objectId);
  return [...ids];
};

/** Podium colours for today's top earners. */
const RANK_GLOW = [GLOW_GOLD, '#a9d4ff', '#ee9a5a'];
const SKY = '#7fd3ff', CORAL = '#ff9466', TEAL = '#5fd9c6';

const Icon = ({ kind }: { kind: SpotlightRequest['kind'] }) => kind === 'crown' ? (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M7 3h10v3.5a5 5 0 0 1-10 0z M12 11.5V16M8.5 20h7l-.8-4h-5.4z" fill="currentColor" />
    <path d="M7 5H4.5a2.5 2.5 0 0 0 2.6 3.4M17 5h2.5a2.5 2.5 0 0 1-2.6 3.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
) : kind === 'rank' ? (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 2h3l1 5-3 1zM16 2h-3l-1 5 3 1z" fill="currentColor" /><circle cx="12" cy="15" r="6" fill="currentColor" /></svg>
) : kind === 'owner' ? (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11 12 4l8 7v9h-5v-5h-6v5H4z" fill="currentColor" /></svg>
) : (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l2.2 6.3L20.5 10l-6.3 2.2L12 18.5l-2.2-6.3L3.5 10l6.3-1.7z" fill="currentColor" /></svg>
);

/**
 * Something on the island lit up: a champion's places (tap the trophy), a top earner's (tap the ranking in the
 * ledger), one owner's (tap their name on a building card), or every copy of a Studio design. Those buildings glow,
 * the rest of the island dims, and the foot of the screen says whose they are and why it matters.
 */
export function IslandSpotlight({ island, request }: { island: IslandDTO; request: SpotlightRequest }) {
  const economy = useGame(s => s.economy);
  const viewer = useGame(s => s.viewer?.userId ?? null);
  const customAssets = useGame(s => s.customAssets);
  const show = useGame.getState().showSpotlight;
  const close = useRef<() => void>(() => {});

  // Everything the spotlight says and lights, worked out from what the island and its books say now.
  const view = useMemo(() => {
    const places = economy?.places ?? [];
    const operated = (who: Who) => places.filter(p => p.licensed && (who.userId ? p.operatorId === who.userId : p.operatorName?.toLowerCase() === who.name.toLowerCase()));
    type View = { kicker: string; title: string | null; detail: string; note: string; ids: string[]; color: string;
      tabs?: { key: string; label: string; on: boolean; go: () => void }[]; testid: string };
    if (request.kind === 'crown') {
      const champions = economy?.champions ?? [];
      const champion = champions.find(c => c.game === request.game) ?? null;
      const ids = champion ? placesOf(island, champion, places) : [];
      const mine = !!champion?.userId && champion.userId === viewer;
      return {
        kicker: t(`crown.title.${request.game}`), title: champion ? 'u/' + champion.name : null,
        detail: champion ? t(`crown.source.${request.game}`, { detail: champion.detail }) : t(`crown.empty.${request.game}`),
        note: !champion ? '' : mine ? t('crown.you') : ids.length ? t('crown.shops', { n: ids.length }) : t('crown.noShops'), ids, color: GLOW_GOLD,
        tabs: champions.length > 1 ? champions.map(c => ({ key: c.game, label: t(`crown.tab.${c.game}`), on: c.game === request.game, go: () => show({ kind: 'crown', game: c.game }) })) : undefined,
        testid: 'champion',
      } satisfies View;
    }
    if (request.kind === 'rank') {
      const ranking = economy?.ranking ?? [];
      const row = ranking[request.rank - 1];
      const who = row ? { userId: row.userId, name: row.name } : null;
      const ids = who ? placesOf(island, who, places) : [];
      return {
        kicker: t('spot.rank.kicker', { n: request.rank }), title: row ? 'u/' + row.name : null,
        detail: row ? t('spot.rank.detail', { n: (row.today >= 0 ? '+' : '−') + num(Math.abs(row.today)) }) : t('spot.rank.none'),
        note: row ? (row.userId === viewer ? t('spot.rank.you') : t('spot.rank.note', { n: ids.length })) : '', ids, color: RANK_GLOW[request.rank - 1] ?? GLOW_GOLD,
        tabs: ranking.length > 1 ? ranking.slice(0, 3).map((r, i) => ({ key: r.userId, label: '#' + (i + 1), on: i + 1 === request.rank, go: () => show({ kind: 'rank', rank: i + 1 }) })) : undefined,
        testid: 'rank',
      } satisfies View;
    }
    if (request.kind === 'owner') {
      const who = { userId: request.userId, name: request.name };
      const ids = placesOf(island, who, places);
      const shops = operated(who);
      const net = shops.reduce((sum, p) => sum + p.netToday, 0);
      const mine = request.userId === viewer;
      return {
        kicker: t(mine ? 'spot.owner.mine' : 'spot.owner.kicker'), title: 'u/' + request.name,
        detail: t('spot.owner.detail', { n: ids.length }),
        note: shops.length ? t('spot.owner.note', { shops: shops.length, net: (net >= 0 ? '+' : '−') + num(Math.abs(net)) }) : t('spot.owner.noShops'),
        ids, color: mine ? CORAL : TEAL, testid: 'owner',
      } satisfies View;
    }
    const asset = getBuiltinAsset(request.assetId) ?? customAssets.find(a => a.id === request.assetId);
    const ids = island.objects.filter(o => o.assetId === request.assetId).map(o => o.id);
    const builders = new Set(island.objects.filter(o => o.assetId === request.assetId && o.owner).map(o => o.owner));
    return {
      kicker: t('spot.design.kicker'), title: asset?.name ?? null,
      detail: asset?.creatorId === viewer ? t('market.madeByYou') : asset?.creatorName ? t('spot.design.by', { name: asset.creatorName }) : '',
      note: ids.length ? t('spot.design.note', { n: ids.length, people: builders.size }) : t('spot.design.none'), ids, color: SKY, testid: 'design',
    } satisfies View;
  }, [request, economy, island, viewer, customAssets, show]);

  const key = view.ids.join(',');
  // Back to where the player was looking when they close it.
  const before = useRef<CameraView | null>(null);
  useLayoutEffect(() => {
    before.current = window.__engine?.rig.captureView() ?? null;
  }, []);
  useEffect(() => {
    const engine = window.__engine;
    if (!engine) return;
    // A crown came from somewhere on the island: the trophy (fishing) or the golf flag. It glows too, a line of light
    // runs from it to each of the champion's buildings, and the camera keeps it in the picture, so it is plain why.
    const source = request.kind === 'crown'
      ? engine.scene.getObjectByName(request.game === 'fishing' ? 'island-fishing-record' : 'golf-flag') ?? null : null;
    engine.glowObjects(key ? key.split(',') : [], view.color, source);
    useGame.setState({ spotlightLit: key ? key.split(',') : [] });
    engine.frameGlow();
    return () => engine.glowObjects([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, view.color]);
  close.current = () => {
    const back = before.current;
    if (back) window.__engine?.rig.restoreView(back);
    useGame.getState().closeSpotlight();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close.current(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const tint = { '--spot': view.color } as CSSProperties;
  const body: ReactNode = view.title ? <>
    <h2 data-testid="spotlight-name">{view.title}</h2>
    <hr />
    {view.detail && <p>{view.detail}</p>}
    {view.note && <small data-testid="spotlight-note">{view.note}</small>}
  </> : <p>{view.detail}</p>;
  return <>
    <section className="crown-spot" style={tint} data-testid="island-spotlight" data-kind={request.kind} data-glowing={view.ids.length} aria-live="polite">
      <p className="crown-spot__kicker"><Icon kind={request.kind} />{view.kicker}</p>
      {view.tabs && (
        <div className="crown-spot__games" role="tablist">
          {view.tabs.map(tab => (
            <button key={tab.key} type="button" role="tab" aria-selected={tab.on} className={tab.on ? 'is-on' : ''} onClick={tab.go}
              data-testid={`spotlight-tab-${tab.label.replace('#', '')}`}>{tab.label}</button>
          ))}
        </div>
      )}
      {body}
    </section>
    <button className="resident-exit regular-close crown-exit" data-testid="spotlight-close" aria-label={t('crown.close')} onClick={() => close.current()}><IconX /></button>
  </>;
}
