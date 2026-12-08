import { useEffect, useRef, useState } from 'react';
import { getBuiltinAsset, type AssetDef } from '../../shared/assets/catalog';
import { BENCHMARKS } from '../../shared/economy/benchmarks';
import { canFitLegacyDesign, MARKET_RULES, type CustomCategory } from '../../shared/assets/custom';
import { canRemakeOrnament } from '../../shared/assets/ornamentCorrection';
import { num, t } from '../i18n';
import { tr } from '../i18n/rich';
import type { MessageKey } from '../i18n/en';
import { STUDIO_QUEUE_MAX, useGame, type MarketTab } from '../state/store';
import './market.css';
import { ModelViewer } from './ModelViewer';
import { StudioDelivery } from './StudioDelivery';
import { IconRotate, IconGrid, IconIsland, IconPen, IconBook, IconX } from './icons';
import { LandMarket } from './LandMarket';
import { ParcelSocial } from './ParcelSocial';

export { Thumb } from './Thumb';

/** The picture of a design: the real model on a tinted plinth. A tap turns it around in 3D. */
function ShelfModel({ asset }: { asset: AssetDef }) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="stall-model market-stage" data-kind={asset.category} data-market-model={asset.id} aria-label={t('market.inspect', { name: asset.name })} onClick={() => setOpen(true)}>
      <i className="market-stage__light" aria-hidden="true" />
      <canvas className="market-model-canvas" data-asset={asset.id} aria-hidden="true" />
      {asset.category in CATEGORY_KEYS && <span className="market-stage__kind" aria-hidden="true">{t(CATEGORY_KEYS[asset.category as CustomCategory])}</span>}
      <span className="market-stage__hint" aria-hidden="true"><IconRotate /> 3D</span>
    </button>
    {open && <ModelViewer asset={asset} onClose={() => setOpen(false)} />}
  </>;
}

const CATEGORY_KEYS: Record<CustomCategory, MessageKey> = {
  building: 'category.building',
  nature: 'category.nature',
  decor: 'category.decor',
  landmark: 'category.landmark',
};
const FILTERS: ('all' | CustomCategory)[] = ['all', 'building', 'nature', 'decor', 'landmark'];

const ERRORS: Record<string, MessageKey> = {
  insufficient_funds: 'market.error.coins',
  insufficient_gold: 'market.error.gold',
  forbidden: 'market.error.forbidden',
  not_found: 'market.error.gone',
  conflict: 'market.priceChanged',
  generation_failed: 'market.error.generation',
  unauthorized: 'edit.error.login',
};
const errorText = (code: string | null): string | null => (code ? t(ERRORS[code] ?? 'market.error.generic') : null);

const Browse = () => {
  const listings = useGame((s) => s.listings);
  const owned = useGame((s) => s.owned);
  const viewer = useGame((s) => s.viewer);
  const coins = useGame((s) => s.wallet?.balance ?? 0);
  const busy = useGame((s) => s.marketBusy);
  const [filter, setFilter] = useState<'all' | CustomCategory>('all');
  const shown = listings.filter((l) => filter === 'all' || l.asset.category === filter);
  return (
    <>
      {listings.length > 0 && <div className="mk-filters">
        {FILTERS.map((f) => (
          <button key={f} className={filter === f ? 'is-on' : ''} aria-pressed={filter === f} onClick={() => setFilter(f)} data-testid={`market-filter-${f}`}>
            {f === 'all' ? t('market.all') : t(CATEGORY_KEYS[f])}
          </button>
        ))}
      </div>}
      {shown.length === 0 ? (
        <div className="market-empty" data-testid="market-empty">
          {filter === 'all' ? <>
            <p className="market-caption">{t('market.sampleShelf')}</p>
            <div className="market-grid stall-samples">
              {['builtin:cafe', 'builtin:lighthouse', 'builtin:well'].map((id, i) => {
                const sample = getBuiltinAsset(id);
                return sample && <article key={id} className="market-card" style={{ ['--i' as string]: i }}>
                  <ShelfModel asset={sample} />
                  <div className="market-card__text">
                    <h3>{sample.name}</h3>
                    <p className="mk-card__facts">{sample.footprint[0]}×{sample.footprint[1]} · {tr('market.buildCost', { n: sample.cost })}</p>
                  </div>
                </article>;
              })}
            </div>
          </> : <>
            <p>{t('market.emptyShelf')}</p>
            <button className="mk-buy" onClick={() => setFilter('all')}>{t('market.showAll')}</button>
          </>}
        </div>
      ) : (
        <div className="market-grid" key={filter}>
          {shown.map((l, i) => {
            const mine = l.sellerId === viewer?.userId;
            const have = owned.includes(l.asset.id);
            return (
              <article key={l.id} className="market-card" style={{ ['--i' as string]: i }} data-testid={`listing-${l.asset.id}`}>
                <ShelfModel asset={l.asset} />
                <div className="market-card__text">
                  <h3 title={l.asset.name}>{l.asset.name}</h3>
                  <p className="mk-card__by" title={`u/${l.sellerName}`}>u/{l.sellerName}</p>
                  <p className="mk-card__facts">
                    <span>{l.asset.footprint[0]}×{l.asset.footprint[1]}</span> · <span>{tr('market.buildCost', { n: l.asset.cost })}</span> · <span>{t('market.sold', { n: l.sales })}</span>
                  </p>
                </div>
                <div className="market-card__foot">
                  {mine || have ? (
                    <div className="shelf-owned">
                      <span className="shelf-price"><i className="coin" aria-hidden />{num(l.price)}</span>
                      <span>{t(mine ? 'market.yours' : 'market.owned')}</span>
                    </div>
                  ) : (
                    <button className="mk-buy" disabled={busy || coins < l.price} onClick={() => void useGame.getState().buyListing(l.id, l.price)}
                      aria-label={t('market.buyDesign', { name: l.asset.name, n: l.price })} data-testid={`buy-${l.asset.id}`}>
                      {t('market.buyLabel')} <span className="shelf-price"><i className="coin" aria-hidden />{num(l.price)}</span>
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </>
  );
};

function ResizeDesign({ asset, busy }: { asset: AssetDef; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const [maxW, maxD] = asset.footprint;
  const [width, setWidth] = useState(maxW);
  const [depth, setDepth] = useState(maxD);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const formId = `fit-options-${asset.id}`;
  const unchanged = width === asset.footprint[0] && depth === asset.footprint[1];
  return (
    <div className="design-fit">
      <button type="button" className="design-fit__toggle" aria-expanded={open} aria-controls={formId}
        disabled={submitting} onClick={() => { setOpen(!open); setNotice(null); }} data-testid={`resize-${asset.id}`}>
        {t('market.resize')}
      </button>
      {open && <form id={formId} className="design-fit__form" aria-busy={submitting} onSubmit={async event => {
        event.preventDefault();
        if (busy || submitting || unchanged) return;
        const form = event.currentTarget;
        setNotice(null);
        setSubmitting(true);
        try {
          const copy = await useGame.getState().fitOwnedDesign(asset.id, [width, depth]);
          // The player may have left the market while the free copy was being saved.
          if (!form.isConnected) return;
          if (!copy) setNotice(errorText(useGame.getState().marketError) ?? t('market.error.generic'));
          else if (!useGame.getState().placeAsset(copy.id)) setNotice(t('market.fitSaved'));
        } finally {
          setSubmitting(false);
        }
      }}>
        <p className="design-fit__caption">{t('market.fitCopy')}</p>
        {([
          ['width', width, maxW, setWidth],
          ['depth', depth, maxD, setDepth],
        ] as const).map(([axis, value, max, change]) => <div className="design-fit__dimension" key={axis}>
          <label htmlFor={`${formId}-${axis}`}>{t(axis === 'width' ? 'market.fitWidth' : 'market.fitDepth')}</label>
          <select id={`${formId}-${axis}`} value={value} disabled={submitting} data-testid={`fit-${axis}-${asset.id}`}
            onChange={event => { change(Number(event.target.value)); setNotice(null); }}>
            {Array.from({ length: max }, (_, i) => <option value={i + 1} key={i + 1}>{i + 1}</option>)}
          </select>
        </div>)}
        <button type="submit" className="mk-buy mk-place" data-testid={`fit-place-${asset.id}`} disabled={busy || submitting || unchanged}>
          {t(submitting ? 'market.fitting' : 'market.fitPlace')}
        </button>
        {notice && <p className="design-fit__notice" role="status">{notice}</p>}
      </form>}
    </div>
  );
}

/** Selling, resizing and the sales record of one design: opened from its ticket, so the shelf itself stays a shelf. */
function ManageDesign({ asset, onClose }: { asset: AssetDef; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const viewer = useGame((s) => s.viewer);
  const listing = useGame((s) => s.listings.find((l) => l.asset.id === asset.id));
  const history = useGame(s => s.mySales?.[asset.id]);
  const hasSales = useGame(s => !!s.mySales);
  const busy = useGame((s) => s.marketBusy);
  const studioBusy = useGame(s => s.studioBusy);
  const corrected = useGame(s => s.customAssets.some(other => other.correctedFrom === asset.id && s.owned.includes(other.id)));
  const [value, setValue] = useState(String(listing?.price ?? 50));
  const made = asset.creatorId === viewer?.userId;
  const price = Math.floor(Number(value));
  const valid = Number.isFinite(price) && price >= MARKET_RULES.minPrice && price <= MARKET_RULES.maxPrice;
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  return (
    <dialog className="model-viewer design-manage" ref={dialog} aria-label={t('market.manageDesign', { name: asset.name })} onCancel={onClose}
      onClick={e => { e.stopPropagation(); if (e.target === dialog.current) onClose(); }} data-testid={`manage-panel-${asset.id}`}>
      <div className="model-panel">
        <header><h3>{asset.name}</h3><button type="button" aria-label={t('card.close')} onClick={onClose} data-testid="manage-close"><IconX /></button></header>
        <div className="design-manage__body">
          {canRemakeOrnament(asset, viewer?.userId) && !corrected && (
            <button className="mk-buy" disabled={studioBusy} onClick={() => void useGame.getState().remakeOrnament(asset.id)}>
              {t('studio.remakeOrnament')}
            </button>
          )}
          {canFitLegacyDesign(asset, viewer?.userId) && <ResizeDesign asset={asset} busy={busy} />}
          {made && (
            <section className="design-manage__sell">
              <h4>{t('market.sellTitle')}</h4>
              <div className="mk-sell">
                <label>
                  <span className="coin" aria-hidden />
                  <input
                    inputMode="numeric"
                    value={value}
                    onChange={(e) => setValue(e.target.value.replace(/[^0-9]/g, '').slice(0, String(MARKET_RULES.maxPrice).length))}
                    aria-label={t('market.price')}
                    data-testid={`price-${asset.id}`}
                  />
                </label>
                <button disabled={busy || !valid} onClick={() => void useGame.getState().listAsset(asset.id, price)} data-testid={`sell-${asset.id}`}>
                  {listing ? t('market.update') : t('market.sell')}
                </button>
                {listing && (
                  <button className="is-quiet" disabled={busy} onClick={() => void useGame.getState().unlistAsset(listing.id)} data-testid={`unlist-${asset.id}`}>
                    {t('market.unlist')}
                  </button>
                )}
              </div>
            </section>
          )}
          {made && hasSales && <details className="design-sales">
            <summary>{t('market.history')} ({num(history?.total ?? 0)})</summary>
            {!history ? <p>{t('market.noSales')}</p> : <>
              {history.recorded > 0 && <strong>{t('market.netSales', { n: history.proceeds })}</strong>}
              {history.total > history.recorded && <p>{t('market.legacySales', { n: history.total - history.recorded })}</p>}
              {history.recent.length > 0 && <p>{t('market.latestSales')}</p>}
              <ol>{history.recent.map((sale, i) => <li key={history.recorded - i}>
                <time dateTime={new Date(sale.at).toISOString()}>{new Date(sale.at).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' })}</time>
                <span>{t('market.receipt', { price: sale.price, fee: sale.fee, received: sale.received })}</span>
              </li>)}</ol>
            </>}
          </details>}
        </div>
      </div>
    </dialog>
  );
}

function MineCard({ asset: a, index }: { asset: AssetDef; index: number }) {
  const viewer = useGame((s) => s.viewer);
  const listing = useGame((s) => s.listings.find((l) => l.asset.id === a.id));
  const [managing, setManaging] = useState(false);
  const copies = useGame(s => s.island?.objects.filter(o => o.assetId === a.id).length ?? 0);
  const made = a.creatorId === viewer?.userId;
  const manageable = made || canFitLegacyDesign(a, viewer?.userId) || canRemakeOrnament(a, viewer?.userId);
  return (
    <article className="market-card" style={{ ['--i' as string]: index }} data-testid={`mine-${a.id}`}>
      <ShelfModel asset={a} />
      <div className="market-card__text">
        <h3 title={a.name}>{a.name}</h3>
        <p className="mk-card__by">
          {made ? t('market.madeByYou') : a.creatorName ? `u/${a.creatorName}` : t('market.islandDesign')}
        </p>
        <p className="mk-card__facts">
          {a.footprint[0]}×{a.footprint[1]} · {listing ? <span className="shelf-price"><i className="coin coin--text" aria-hidden />{num(listing.price)}</span> : made ? t('studio.freeToPlace') : tr('market.buildCost', { n: a.cost })}
        </p>
        {/* How many stand on this island: a tap closes the market and lights every copy up. */}
        {copies > 0 && <button type="button" className="mk-onisland" data-testid={`onisland-${a.id}`}
          onClick={() => useGame.getState().showSpotlight({ kind: 'design', assetId: a.id })}>{t('spot.design.show', { n: copies })}</button>}
      </div>
      <div className="market-card__foot">
        <div className="shelf-actions">
          <button className="mk-buy mk-place" onClick={() => useGame.getState().placeAsset(a.id)} data-testid={`place-${a.id}`}>
            {t('market.placeShort')}
          </button>
          {manageable && (
            <button type="button" className="shelf-manage" onClick={() => setManaging(true)} aria-label={t('market.manageDesign', { name: a.name })} data-testid={`manage-${a.id}`}>
              {t('market.manage')}
            </button>
          )}
        </div>
      </div>
      {managing && <ManageDesign asset={a} onClose={() => setManaging(false)} />}
    </article>
  );
}

const Mine = () => {
  const assets = useGame((s) => s.customAssets);
  const owned = useGame((s) => s.owned);
  const mine = assets.filter((a) => owned.includes(a.id));
  if (mine.length === 0) return <p className="mk-empty">{t('market.noneYet')}</p>;
  // Newest first: what was just made is what the player came for.
  return (
    <div className="market-grid">
      {[...mine].reverse().map((a: AssetDef, i) => <MineCard key={a.id} asset={a} index={i} />)}
    </div>
  );
};

const Create = () => {
  const last = useGame((s) => s.lastCreated);
  const working = useGame(s => s.studioQueue.length >= STUDIO_QUEUE_MAX);
  const steps: [MessageKey, MessageKey][] = [
    ['studio.intro.s1', 'studio.intro.s1b'],
    ['studio.intro.s2', 'studio.intro.s2b'],
    ['studio.intro.s3', 'studio.intro.s3b'],
  ];
  return (
    <div className="intro" data-testid="create-intro">
      <h3 className="intro__title">{t('studio.intro.title')}</h3>
      <ol className="intro__steps">
        {steps.map(([title, sub]) => (
          <li key={title}>
            <strong>{t(title)}</strong>
            <span>{t(sub)}</span>
          </li>
        ))}
      </ol>
      <p className="intro__free">{t('studio.daily.rule')}</p>
      <div className="intro__prices">
        {[...BENCHMARKS.creationGold.upTo, [0, BENCHMARKS.largeBuilding.gold] as [number, number]].map(([tiles, gold]) => (
          <span key={tiles}>
            {tiles > 0 ? t('studio.price.upTo', { n: tiles }) : t('studio.price.large', { n: BENCHMARKS.largeBuilding.minTiles })}
            <b>
              <i className="gold" aria-hidden />
              {gold}
            </b>
          </span>
        ))}
      </div>
      <button className="studio__go intro__go" disabled={working} onClick={() => useGame.getState().openWorkshop()} data-testid="choose-lot">
        {t('studio.intro.go')}
      </button>
      {last && (
        <p className="intro__last">
          <span className="intro__model" data-market-model={last.id} aria-hidden="true"><canvas className="market-model-canvas" data-asset={last.id} /></span>
          {last.name}
        </p>
      )}
    </div>
  );
};

const tabIcons = { browse: IconGrid, land: IconIsland, create: IconPen, mine: IconBook };

const TABS: { id: MarketTab; key: MessageKey }[] = [
  { id: 'browse', key: 'market.tab.browse' },
  { id: 'land', key: 'market.tab.land' },
  { id: 'create', key: 'market.tab.create' },
  { id: 'mine', key: 'market.tab.mine' },
];

/** Marketplace sheet: browse and buy designs, create new ones, sell your own. */
export const Market = () => {
  const tab = useGame((s) => s.marketTab);
  const hasLastDesign = useGame(s => !!s.lastCreated);
  const body = useRef<HTMLDivElement>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const hasShelf = tab === 'browse' || tab === 'mine' || (tab === 'create' && hasLastDesign);
  useEffect(() => {
    if (!hasShelf) return;
    setPreviewFailed(false);
    let active = true;
    let release: (() => void) | undefined;
    const failed = () => { if (active) setPreviewFailed(true); };
    void import('../render/objects/marketShelfModels').then(({ mountShelfModels }) => {
      if (active && body.current) release = mountShelfModels(body.current, failed);
    }).catch(failed);
    return () => { active = false; release?.(); };
  }, [hasShelf]);
  const error = useGame((s) => s.marketError);
  const coins = useGame((s) => s.wallet?.balance ?? 0);
  const gold = useGame((s) => s.gold);
  const island = useGame(s => s.island);
  const viewerId = useGame(s => s.viewer?.userId ?? null);
  const districtPage = useGame(s => s.districtPage);
  const objectId = districtPage && 'objectId' in districtPage ? districtPage.objectId : undefined;
  const operator = useGame(s => s.economy?.places.find(p => p.objectId === objectId));
  const claim = districtPage && 'claimId' in districtPage ? districtPage.claim ?? island?.claims?.find(c => c.id === districtPage.claimId) : null;
  if (!tab) return null;
  const { openMarket, closeMarket } = useGame.getState();
  return (
    <div className="mk-veil market-veil" onClick={closeMarket}>
      <section className="mk market" data-tab={tab} role="dialog" aria-label={t('tool.market')} onClick={(e) => e.stopPropagation()} data-testid="market">
        <header className="market__head">
          <div className="market__title">
            <h2>{t('tool.market')}</h2>
            <p>{t(`market.sub.${tab}` as MessageKey)}</p>
          </div>
          <div className="market__purse">
            <span key={`c${coins}`} data-testid="market-coins">
              <i className="coin" aria-hidden />
              {num(coins)}
            </span>
            <span key={`g${gold?.balance ?? 0}`} data-testid="market-gold">
              <i className="gold" aria-hidden />
              {num(gold?.balance ?? 0)}
            </span>
          </div>
          <button className="market__close" onClick={closeMarket} aria-label={t('card.close')} data-testid="market-close">
            <IconX />
          </button>
        </header>
        <nav className="market__tabs" role="tablist" style={{ ['--tab' as string]: TABS.findIndex(x => x.id === tab) }}>
          {TABS.map((x) => { const Icon = tabIcons[x.id]; return (
            <button key={x.id} role="tab" aria-selected={tab === x.id} className={tab === x.id ? 'is-on' : ''} onClick={() => openMarket(x.id)} data-testid={`market-tab-${x.id}`}>
              <Icon /><span>{t(x.key)}</span>
            </button>
          ); })}
        </nav>
        {error && (
          <p className="mk-error" role="alert" data-testid="market-error">
            {errorText(error)}
          </p>
        )}
        <div className="mk-body market__body" ref={body}>
          {(tab === 'create' || tab === 'mine') && <StudioDelivery onShelf />}
          {tab === 'browse' && <Browse />}
          {tab === 'land' && (districtPage && island ? <>
            <button className="parcel-back" onClick={() => openMarket('land')}>{t('parcel.back')}</button>
            {claim || (objectId && island.objects.some(o => o.id === objectId)) ? <ParcelSocial key={claim?.id ?? objectId} island={island} viewerId={viewerId} claim={claim ?? null}
              objectId={objectId} operator={operator?.operatorId ? { id: operator.operatorId, name: operator.operatorName ?? operator.name } : undefined} />
              : <p role="status">{t('parcel.unavailable')}</p>}
          </> : <LandMarket />)}
          {tab === 'create' && <Create />}
          {tab === 'mine' && <Mine />}
        </div>
        {hasShelf && previewFailed && <p className="mk-error" role="alert">{t('market.previewError')}</p>}
      </section>
    </div>
  );
};
