import { GoldShop } from './GoldShop';
import { useEffect, useState } from 'react';
import type { AssetDef } from '../../shared/assets/catalog';
import { MARKET_RULES } from '../../shared/assets/custom';
import { marineSubject } from '../../shared/assets/marine';
import { coastalSubject } from '../../shared/assets/coastalPurpose';
import { MAX_LOT, isWaterLot } from '../../shared/world/editor';
import { communityResidents } from '../../shared/assets/purpose';
import { amenityOf } from '../../shared/economy/amenity';
import { basicDesignLot, designGold, pricedDesignFootprint } from '../../shared/economy/benchmarks';
import { missingLand } from '../../shared/world/land';
import { t } from '../i18n';
import { tr } from '../i18n/rich';
import type { MessageKey } from '../i18n/en';
import { useLandQuote } from './useLandQuote';
import { useGame } from '../state/store';
import { Thumb } from './Market';
import { ModelViewer } from './ModelViewer';
import { IconX } from './icons';

/**
 * The Studio: describe what should stand on the lot you marked on the island.
 * A workbench under a striped awning. The lot decides the ground size; the
 * finished piece can be inspected there or placed from Objects.
 */

/** Ideas that suit the size of the marked lot. Nobody picks a kind: what a thing is follows from its description. */
export const IDEAS = (side: number): string[] =>
  side <= 1
    ? ['A stone lantern', 'A pink cherry blossom tree', 'A cola vending machine', 'A wooden signpost with a sleeping cat']
    : side <= 2
      ? ['A cozy bakery with bread on display', 'A small house with a red roof', 'A fountain with a bronze fish', 'A bed of tulips']
      : ['A high school with a clock over the door', 'A cat cafe with a round tower', 'A wide stone gate with two lanterns', 'A golden dragon rising into the sky'];

/** What the finished piece was judged to be, and what that does on the island. */
export const verdictOf = (def: AssetDef): { name: string; what: string } => {
  if (def.community) return { name: t(`community.name.${def.community}` as MessageKey), what: t('studio.verdict.community', { n: communityResidents(def) }) };
  const name = t(`category.${def.category}` as MessageKey);
  if (def.coastalUse) return { name, what: t(`coast.${def.coastalUse}`) };
  if (def.category === 'building') return { name, what: t('studio.verdict.shop') };
  if (def.category === 'landmark') return { name, what: t('studio.verdict.landmark') };
  const use = amenityOf(def);
  return { name, what: use === 'none' ? t('studio.verdict.decor') : t(`use.${use}` as MessageKey) };
};

export const ERRORS: Record<string, MessageKey> = {
  daily_used: 'studio.daily.used',
  insufficient_gold: 'market.error.gold',
  generation_failed: 'market.error.generation',
  unauthorized: 'edit.error.login',
};

export const Studio = () => {
  const lot = useGame((s) => s.edit?.lot ?? null);
  const watery = useGame(s => !!s.edit?.lot && isWaterLot(s.edit.state.grid, s.edit.lot));
  const gold = useGame((s) => s.gold);
  // With a lot marked, an order placed while another design is being made joins the queue instead of being refused.
  const occupied = useGame((s) => s.studioBusy || s.studioSubmitting || s.studioReconnecting);
  const waiting = useGame(s => s.studioQueue.length);
  const busy = false;
  const reconnecting = useGame(s => s.studioReconnecting);
  const error = useGame((s) => s.marketError);
  const generator = useGame((s) => s.generator);
  const built = useGame((s) => s.studioResult);
  const placed = useGame(s => !!s.studioResult && !!s.edit?.state.objects.some(o => o.assetId === s.studioResult?.id));
  const note = useGame((s) => s.lotNote);
  const landRules = useGame((s) => s.landRules);
  const want = useGame((s) => s.lotWant);
  const island = useGame((s) => s.island);
  const viewerId = useGame((s) => s.viewer?.userId ?? null);
  const coins = useGame((s) => s.wallet?.balance ?? 0);
  const saving = useGame((s) => s.edit?.saving ?? false);
  const [prompt, setPrompt] = useState('');
  const [inspecting, setInspecting] = useState(false);

  const a = useGame.getState();
  const side = lot ? Math.max(lot.w, lot.d) : 0;
  const wrongSurface = !!prompt.trim() && watery !== !!(marineSubject(prompt) || coastalSubject(prompt));
  const footprint = pricedDesignFootprint(prompt, lot ? [lot.w, lot.d] : undefined);
  const price = designGold(prompt, footprint);
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (!gold?.freeDesignAt || gold.freeDesignAt <= Date.now()) return;
    const timer = window.setTimeout(() => setClock(Date.now()), gold.freeDesignAt - Date.now() + 1);
    return () => clearTimeout(timer);
  }, [gold?.freeDesignAt]);
  // The free daily design goes to whatever is on the bench first: an order joining the queue is paid for in Gold.
  const daily = !occupied && !!footprint && !!gold && gold.freeDesignAt !== undefined && gold.freeDesignAt <= Math.max(clock, Date.now()) && basicDesignLot(footprint);
  const enough = daily || (gold?.balance ?? 0) >= price;

  // The marked spot reaches outside the player's land: offer the missing piece right here.
  const missing = !lot && note === 'outside' && want && island ? missingLand(island.claims ?? [], viewerId ?? '', want) : null;
  const quote = useLandQuote(island, viewerId, missing);
  const offer = missing && quote ? { rect: missing, ...quote } : null;

  if (built) {
    const verdict = verdictOf(built);
    return (
      <aside className="studio studio--done" data-testid="studio-done">
        <div className="studio__awning" aria-hidden />
        <div className="studio__burst" aria-hidden>
          {Array.from({ length: 10 }, (_, i) => (
            <i key={i} style={{ ['--a' as string]: `${i * 36}deg` }} />
          ))}
        </div>
        <button className="studio__preview" onClick={() => setInspecting(true)} aria-label={t('market.inspect', { name: built.name })}>
          <Thumb assetId={built.id} size={170} /><span>{t('studio.preview3D')}</span>
        </button>
        {inspecting && <ModelViewer asset={built} onClose={() => setInspecting(false)} />}
        <h2 className="studio__name" data-testid="studio-name">
          {built.name}
        </h2>
        <p className="studio__facts">
          {built.footprint[0]}×{built.footprint[1]} · {t('studio.freeToPlace')}
        </p>
        {built.visualReview && <p className="studio__hint" data-testid="studio-reviewed">{t('studio.reviewed')}</p>}
        <p className="studio__verdict" data-testid="studio-verdict" data-category={built.category} data-community={built.community ?? ''}>
          <strong>
            {t('studio.verdict')}: {verdict.name}
          </strong>
          {verdict.what}
        </p>
        <p className="studio__hint studio__delivery-hint" data-testid="studio-placement">{t(placed ? 'studio.placedHint' : 'studio.unplaced')}</p>
        <div className="studio__row">
          {placed && <button className="studio__ghost" onClick={a.rotateCreated} disabled={saving} data-testid="studio-rotate">
            {t('edit.rotate')}
          </button>}
          <button className="studio__ghost" disabled={saving} onClick={a.openWorkshop} data-testid="studio-again">{t('studio.another')}</button>
          <button className="studio__ghost" disabled={saving} onClick={a.finishStudio} data-testid="studio-finish">
            {t('studio.keepBuilding')}
          </button>
          {placed
            ? <button className="studio__go studio__go--small" disabled={saving} onClick={() => void a.save()} data-testid="studio-save">{t(saving ? 'edit.saving' : 'studio.saveIsland')}</button>
            : <button className="studio__go studio__go--small" onClick={() => a.placeAsset(built.id)} data-testid="studio-place-elsewhere">{t('studio.chooseSpot')}</button>}
        </div>
      </aside>
    );
  }

  if (!lot) {
    return (
      <aside className="studio studio--pick" data-testid="studio-pick">
        <div className="studio__awning" aria-hidden />
        <button className="studio__close" onClick={a.finishStudio} aria-label={t('card.close')}>
          <IconX />
        </button>
        <div className="studio__lotdemo" aria-hidden>
          <span />
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
        <h2 className="studio__title">{t('studio.pickTitle')}</h2>
        <p className="studio__hint">{t(landRules ? 'studio.pickHintLand' : 'studio.pickHint', { max: MAX_LOT })}</p>
        <p className="studio__hint studio__safe" data-testid="studio-draft-safe">{t('studio.draftSafe')}</p>
        {note && !offer && (
          <p className="studio__note" role="alert" key={note} data-testid="studio-note">
            {t(`studio.note.${note}`)}
          </p>
        )}
        {offer && (
          <div className="studio__land" role="alert" data-testid="studio-land">
            <p>{t(offer.state !== 'invalid' ? 'studio.land.offer' : 'studio.land.no', { w: offer.rect.w, d: offer.rect.d, n: offer.rect.w * offer.rect.d })}</p>
            {offer.state === 'loading' ? <p>{t('land.pricing')}</p> : offer.state === 'stale' ? <button onClick={() => void a.reloadEdit()}>{t('edit.reloadDraft')}</button> : offer.state === 'error' ? <button onClick={offer.retry}>{t('land.retryQuote')}</button> : offer.state === 'ready' ? (
              <>
                <button className="studio__go studio__go--small" disabled={saving || offer.price > coins} onClick={async () => {
                  await a.buyLandForLot(offer.price);
                  if (useGame.getState().edit?.error === 'conflict') offer.retry();
                }} data-testid="studio-land-buy">
                  {offer.price > 0 ? tr('studio.land.buyFor', { n: offer.price }) : t('studio.land.free')}
                </button>
                {offer.price > coins && <p className="studio__note">{tr('land.short', { n: offer.price - coins })}</p>}
              </>
            ) : (
              <button className="studio__ghost" onClick={() => a.setTool('claim')} data-testid="studio-land-more">
                {t('studio.land.more')}
              </button>
            )}
          </div>
        )}
        {/* No spot in mind: the piece can be designed by size alone and set down later. */}
        <button className="studio__ghost studio__workshop" onClick={a.openWorkshop} data-testid="asset-workshop">{t('studio.noSpot')}</button>
      </aside>
    );
  }

  return (
    <aside className={`studio${busy ? ' is-busy' : ''}`} data-testid="studio">
      <div className="studio__awning" aria-hidden />
      <button className="studio__close" onClick={a.finishStudio} aria-label={t('card.close')} data-testid="studio-close">
        <IconX />
      </button>
      <header className="studio__head">
        <h2 className="studio__title">{t('studio.title')}</h2>
        <button className="studio__lot" disabled={busy} onClick={a.startLot} title={t('studio.changeLot')} data-testid="studio-lot">
          <span className="studio__lotgrid" style={{ gridTemplateColumns: `repeat(${lot.w}, 7px)` }} aria-hidden>
            {Array.from({ length: lot.w * lot.d }, (_, i) => (
              <i key={i} />
            ))}
          </span>
          {t('studio.lot', { w: lot.w, d: lot.d })}
        </button>
      </header>

      <p className="studio__judge" data-testid="studio-judge">
        {generator ? (generator.isMock
          ? <span data-testid="mock-note">{t('studio.mock')}</span>
          : t('studio.judge')) : t(generator === null ? 'studio.unavailable' : 'studio.checking')}
      </p>
      {footprint && (footprint[0] !== lot.w || footprint[1] !== lot.d) &&
        <p className="studio__hint" data-testid="studio-size">{t('studio.designSize', { w: footprint[0], d: footprint[1] })}</p>}
      {generator === null && <button className="studio__ghost" onClick={() => void a.fetchMarket()}>{t('app.retry')}</button>}

      <div className="studio__paper">
        <textarea
          value={prompt}
          maxLength={MARKET_RULES.maxPromptLength}
          rows={3}
          disabled={busy}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={t('studio.placeholder')}
          data-testid="create-prompt"
        />
        <div className="studio__ideas">
          {(watery ? ['A covered boarding pier', 'A floating fish farm', 'An overwater inn', 'A floating wave sculpture', 'A cruise liner with coral funnels', 'A sailboat with yellow sails'] : IDEAS(side)).map((idea) => (
            <button key={idea} disabled={busy} onClick={() => setPrompt(idea)}>
              {idea}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p className="mk-error studio__error" role="alert" data-testid="studio-error">
          {t(ERRORS[error] ?? 'market.error.generic')}
        </p>
      )}

      {wrongSurface && <p className="studio__note" role="status">{t(watery ? 'studio.needsLand' : 'studio.needsWater')}</p>}
      {occupied && <p className="studio__note" role="status" data-testid="studio-queue-hint">{t('studio.queueHint', { n: waiting })}</p>}
      <button className="studio__go" disabled={!generator || busy || !enough || wrongSurface || prompt.trim().length < 1} onClick={() => void a.createOnLot(prompt, daily)} data-testid="create-go">
        {busy ? (
          <span className="studio__working" data-testid="studio-working">
            <i aria-hidden />
            {t(reconnecting ? 'studio.reconnecting' : 'studio.submitting')}
          </span>
        ) : (
          <>
            <span>{t(occupied ? 'studio.queueGo' : generator?.isMock ? 'studio.buildTemplate' : 'studio.build')}</span>
            <span className="studio__medal">
              {daily ? t('studio.daily.free') : <><i className="gold" aria-hidden />{price}</>}
            </span>
          </>
        )}
      </button>
      <p className="studio__purse">
        <span>
          <i className="gold" aria-hidden />
          {gold?.balance ?? 0}
        </span>
        {!enough && <b>{t('market.error.gold')}</b>}
      </p>
      <GoldShop />
    </aside>
  );
};
