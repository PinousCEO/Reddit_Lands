import { GradeGauge } from './Ambient';
import { sound } from '../audio/sound';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiError, BusinessDTO, BusinessResponse } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { communityResidents } from '../../shared/assets/purpose';
import type { ApprovedOffer } from '../../shared/validation/business';
import { num, t } from '../i18n';
import { tr } from '../i18n/rich';
import type { MessageKey } from '../i18n/en';
import { apiHeaders, gameRequest } from '../platform/platform';
import { mayManageBusiness, useGame } from '../state/store';
import { Thumb } from './Market';
import { IconPerson, IconX } from './icons';

const MODE_KEYS: Record<BusinessDTO['report']['mode'], MessageKey> = { shop: 'biz.mode.shop', venue: 'biz.mode.venue', landmark: 'biz.mode.landmark' };
const OFFER_MODE_KEYS: Record<ApprovedOffer['mode'], MessageKey> = { product: 'biz.offer.product', service: 'biz.offer.service', admission: 'biz.offer.admission' };
const ERRORS: Record<string, MessageKey> = {
  insufficient_funds: 'market.error.coins',
  forbidden: 'biz.error.forbidden',
  unauthorized: 'edit.error.login',
  not_found: 'market.error.gone',
};

/**
 * Setting a price: move the slider (it follows the hand and changes nothing
 * yet), then confirm. While the server stores it the button shows that it is
 * working, and says so when it is done.
 */
const PriceSlider = ({ offer, busy, onCommit }: { offer: ApprovedOffer; busy: boolean; onCommit: (price: number) => Promise<boolean> }) => {
  const [value, setValue] = useState(offer.price);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const touched = useRef(false);
  // Follow the server's value unless the player has moved the slider away from it.
  useEffect(() => {
    if (!touched.current) setValue(offer.price);
  }, [offer.price]);
  const changed = value !== offer.price;
  const isTicket = offer.mode === 'admission';
  const saving = busy || state === 'saving';
  const confirm = async (price: number): Promise<void> => {
    if (saving) return;
    setValue(price);
    setState('saving');
    if (!await onCommit(price)) {
      setState('idle');
      return;
    }
    touched.current = false;
    setState('saved');
    window.setTimeout(() => setState((s) => (s === 'saved' ? 'idle' : s)), 1800);
  };
  return (
    <div className="bz-pricebox">
      <label className="bz-price">
        <input
          type="range"
          min={offer.priceRange[0]}
          max={offer.priceRange[1]}
          step={1}
          value={value}
          aria-label={t(isTicket ? 'biz.ticketSlider' : 'biz.priceSlider', { name: offer.name })}
          aria-valuetext={value === 0 ? t('biz.freeEntry') : String(value)}
          disabled={saving}
          onChange={(e) => {
            touched.current = true;
            setState('idle');
            setValue(Number(e.target.value));
          }}
          data-testid={`price-range-${offer.id}`}
        />
        <b data-testid={`price-value-${offer.id}`}>
          {value === 0 ? (
            <em className="bz-free">{t('biz.freeEntry')}</em>
          ) : (
            <>
              <i className="coin" aria-hidden />
              {num(value)}
            </>
          )}
        </b>
      </label>
      {(changed || state !== 'idle' || (isTicket && offer.price > 0)) && (
        <div className="bz-priceact">
          {isTicket && offer.price > 0 && value !== 0 && state !== 'saving' && <button className="bz-free-action"
            disabled={saving} onClick={() => void confirm(0)}>{t('biz.freeAdmission')}</button>}
          {state === 'saved' ? (
            <span className="bz-priceact__ok" data-testid={`price-saved-${offer.id}`}>
              {t('biz.priceSaved')}
            </span>
          ) : (changed || state === 'saving') && (
            <>
              <span className="bz-priceact__was">{tr('biz.priceWas', { n: offer.price })}</span>
              <button className="bz-priceact__go" disabled={saving} onClick={() => void confirm(value)} data-testid={`price-set-${offer.id}`}>
                {state === 'saving' ? (
                  <>
                    <i className="saving__ring saving__ring--small" aria-hidden />
                    {t('biz.priceSaving')}
                  </>
                ) : (
                  tr(value === 0 ? 'biz.priceSetFree' : 'biz.priceSet', { n: value })
                )}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};

/** One headline number: icon, colour by how good it is, and the reasons on hover, focus or tap. */
const Score = ({ id, label, value, level, why, icon, coin }: { id: string; label: string; value: number; level: 'high' | 'mid' | 'low' | 'plain'; why: string[]; icon: string; coin?: boolean }) => (
  <div className={`bz-score bz-score--${level}`} tabIndex={0} data-testid={`score-${id}`}>
    <dt>
      <svg viewBox="0 0 20 20" aria-hidden>
        <path d={icon} />
      </svg>
      {label}
    </dt>
    <dd data-testid={`biz-${id}`}>
      {coin && <i className="coin" aria-hidden />}
      {value}
    </dd>
    <div className="bz-why" role="tooltip" data-testid={`why-${id}`}>
      <strong>{t('biz.why')}</strong>
      <ul>
        {why.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  </div>
);

/**
 * Business sheet for one building: install facilities, describe what the
 * place offers, read the license the Business Compiler issued, set prices.
 * Every number shown comes from the server's report.
 */
export const Business = ({ objectId }: { objectId: string }) => {
  const [biz, setBiz] = useState<BusinessDTO | null>(null);
  const [mock, setMock] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [permissionCheck, setPermissionCheck] = useState(0);
  const [raising, setRaising] = useState(false);
  const balance = useGame((s) => s.wallet?.balance ?? 0);
  const place = useGame((s) => s.economy?.places.find((p) => p.objectId === objectId));
  const mayManage = useGame(s => mayManageBusiness(s, objectId));
  const canOperate = mayManage && biz?.canOperate === true;
  const leaveManagement = useCallback(() => {
    const game = useGame.getState();
    if (game.businessFor !== objectId) return;
    game.closeBusiness();
    game.select(game.island?.objects.find(o => o.id === objectId) ?? null);
  }, [objectId]);

  const apply = useCallback((data: BusinessResponse, keepText = false): void => {
    setBiz(data.business);
    setMock(data.interpreter.isMock);
    if (!keepText) setText(data.business.description);
  }, []);

  useEffect(() => {
    if (!mayManage) { leaveManagement(); return; }
    let cancelled = false;
    void (async () => {
      try {
        const res = await gameRequest(`/api/business/${encodeURIComponent(objectId)}`, { headers: apiHeaders() });
        const data: unknown = await res.json();
        if (cancelled) return;
        if (res.status === 401 || res.status === 403 || res.status === 404 || (res.ok && !(data as BusinessResponse).business.canOperate)) {
          leaveManagement();
          void useGame.getState().pollEconomy();
        } else if (!res.ok) setError((data as Partial<ApiError>).code ?? 'internal');
        else {
          if (permissionCheck === 0) setError(null);
          apply(data as BusinessResponse, permissionCheck > 0);
        }
      } catch {
        if (!cancelled) setError('internal');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [objectId, apply, mayManage, permissionCheck, leaveManagement]);

  const post = async (path: string, body: unknown, keepText = true): Promise<boolean> => {
    if (!canOperate) return false;
    setBusy(true);
    setError(null);
    try {
      const res = await gameRequest(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...apiHeaders() }, body: JSON.stringify(body) });
      const data: unknown = await res.json();
      if (!res.ok) {
        const code = (data as Partial<ApiError>).code ?? 'internal';
        setError(code);
        if (code === 'forbidden' || code === 'unauthorized' || code === 'not_found') {
          setBiz(current => current && { ...current, canOperate: false });
          setPermissionCheck(check => check + 1);
          void useGame.getState().pollEconomy();
        }
        return false;
      }
      const grown = data as BusinessResponse;
      apply(grown, keepText);
      if (grown.island) useGame.setState({ island: grown.island, ...(grown.wallet ? { wallet: grown.wallet } : {}) });
      void useGame.getState().pollEconomy();
      return true;
    } catch {
      setError('internal');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const close = (): void => useGame.getState().closeBusiness();
  const asset = biz ? getBuiltinAsset(biz.assetId) : undefined;
  const r = biz?.report;

  const tickets = r?.approved.filter(offer => offer.mode === 'admission') ?? [];
  const otherOffers = r?.approved.filter(offer => offer.mode !== 'admission') ?? [];
  const offerCard = (o: ApprovedOffer) => {
    if (!biz) return null;
    const st = biz.stock.find(entry => entry.offerId === o.id);
    const supplies = canOperate && st && (st.batchCost !== null || st.left > 0) && (
      <div className="bz-stock" data-testid={`stock-${o.id}`}>
        <span className="bz-stock__left" title={st.left > 0 ? t('stock.left', { n: st.left }) : t('stock.none')} data-testid={`stock-left-${o.id}`}>
          <span className="sr">{st.left > 0 ? t('stock.left', { n: st.left }) : t('stock.none')}</span>
          <span className="ico ico--box" aria-hidden /><b aria-hidden>{num(st.left)}</b>
        </span>
        {st.batchCost !== null ? (
          <button disabled={busy} title={t('stock.note', { n: biz.stockDiscountPercent })} onClick={() => void post('/api/business/stock', { objectId, offerId: o.id })} data-testid={`stock-buy-${o.id}`}>
            <span className="sr">{tr('stock.buy', { units: st.batchUnits, cost: st.batchCost })}</span>
            <span className="bz-stock__buy" aria-hidden><span className="ico ico--box" />+{num(st.batchUnits)}<i className="coin coin--text" />{num(st.batchCost)}</span>
          </button>
        ) : (
          <em>{t('stock.full')}</em>
        )}
      </div>
    );
    return (
      <div key={o.id} className={o.mode === 'admission' ? 'bz-offer bz-offer--ticket' : 'bz-offer'} data-testid={`offer-${o.id}`}>
        <div className="bz-offer__head">
          <strong>{o.name}</strong>
          {o.mode !== 'admission' && <span className="mk-tag">{t(OFFER_MODE_KEYS[o.mode])}</span>}
          {o.mode !== 'admission' && o.tier && o.tier !== 'everyday' && (
            <span className={`mk-tag bz-tier bz-tier--${o.tier}`} title={t('biz.tierNote')} data-testid={`tier-${o.id}`}>
              {t(`biz.tier.${o.tier}`)}
            </span>
          )}
        </div>
        {canOperate && <>
          <p className="mk-card__facts bz-facts">
            <span className="sr">
              {o.mode === 'admission' ? t('biz.ticketLimit', { n: o.dailyLimit }) : <>
                {tr('biz.range', { min: o.priceRange[0], max: o.priceRange[1] })} · {tr('biz.unitCost', { n: o.unitCost })} · {t('biz.perDay', { n: o.dailyLimit })}
              </>}
            </span>
            {o.mode !== 'admission' && <>
              <span title={t('biz.rangeTitle')} aria-hidden><span className="ico ico--range" /><i className="coin coin--text" />{num(o.priceRange[0])}–{num(o.priceRange[1])}</span>
              <span title={t('biz.unitCostTitle')} aria-hidden><span className="ico ico--down" /><i className="coin coin--text" />{num(o.unitCost)}</span>
            </>}
            <span title={t('biz.perDayTitle')} aria-hidden><span className="ico ico--box" />{num(o.dailyLimit)}</span>
          </p>
          <PriceSlider offer={o} busy={busy} onCommit={(price) => post('/api/business/price', { objectId, offerId: o.id, price })} />
        </>}
        {supplies && (o.mode === 'admission' ? <details className="bz-ticket-supplies">
          <summary>{t('biz.supplies')}</summary>{supplies}
        </details> : supplies)}
      </div>
    );
  };

  if (!mayManage) return null;
  return (
    <div className="mk-veil" onClick={close}>
      <section className="mk bz" role="dialog" aria-label={t('biz.title')} onClick={(e) => e.stopPropagation()} data-testid="business">
        <header className="mk-head">
          {biz && <Thumb assetId={biz.assetId} size={54} />}
          <div className="bz-title">
            <h2>{asset?.name ?? t('biz.title')}</h2>
            {r && (
              <p>
                <span className={`bz-mode bz-mode--${r.mode}`} data-testid="biz-mode">
                  {t(MODE_KEYS[r.mode])}
                </span>
                {biz?.operatorName && <span> · u/{biz.operatorName}</span>}
              </p>
            )}
          </div>
          <button className="card__close" onClick={close} aria-label={t('card.close')} data-testid="business-close">
            <IconX />
          </button>
        </header>

        {error && (
          <p className="mk-error" role="alert" data-testid="biz-error">
            {t(ERRORS[error] ?? 'market.error.generic')}
          </p>
        )}

        {biz && r && (
          <div className="mk-body bz-body">
            {tickets.length > 0 && <section className="bz-block bz-admission" data-testid="venue-tickets">
              <h3>{t('biz.ticketPrice')}</h3>
              {tickets.map(offerCard)}
            </section>}
            {canOperate && r.approved.length > 0 && (
              <section className="bz-team" aria-label={t('grow.team')} role="group" data-testid="biz-team">
                <button className="bz-team__step" disabled={busy || biz.staff <= 0} onClick={() => void post('/api/business/staff', { objectId, delta: -1 })} aria-label={t('grow.letGo')} title={t('grow.letGo')} data-testid="grow-fire">−</button>
                <div className="bz-team__people" aria-hidden>
                  {Array.from({ length: biz.maxStaff }, (_, i) => (
                    <span key={i} className={i < biz.staff ? 'is-hired' : ''}><IconPerson /></span>
                  ))}
                </div>
                <button className="bz-team__step bz-team__step--hire" disabled={busy || biz.staff >= biz.maxStaff} onClick={() => void post('/api/business/staff', { objectId, delta: 1 })} aria-label={t('grow.hire')} title={t('grow.hire')} data-testid="grow-hire">+</button>
                <div className="bz-team__facts">
                  <strong data-testid="grow-staff" aria-live="polite" aria-label={t('grow.staff', { n: biz.staff, max: biz.maxStaff })}><IconPerson />{biz.staff} / {biz.maxStaff}</strong>
                  <span title={t('grow.wage')} data-testid="grow-wage"><i className="coin" aria-hidden />−{num(biz.staffWage)}<em>{t('grow.perDayEach')}</em></span>
                  <span className="bz-team__up" title={t('grow.effect')}>
                    <svg viewBox="0 0 20 20" aria-hidden><path d="M10 17.500 3.300 10.800a4.100 4.100 0 0 1 5.800-5.800l.900.900.900-.900a4.100 4.100 0 0 1 5.800 5.800z" /></svg>↑
                    <svg viewBox="0 0 20 20" aria-hidden><path d="M4 9V6.500A2.500 2.500 0 0 1 6.500 4h7A2.500 2.500 0 0 1 16 6.500V9a2 2 0 0 1 2 2v4h-2v2h-2v-2H6v2H4v-2H2v-4a2 2 0 0 1 2-2z" /></svg>↑
                  </span>
                </div>
              </section>
            )}
            {r.approved.length > 0 && place && (
              <section className={`bz-grade${place.gradeNeed !== null && place.gradeProgress >= place.gradeNeed ? ' is-full' : ''}`} aria-label={t('grade.title')} data-testid="biz-grade">
                <GradeGauge place={place} />
                {place.gradeNeed !== null && place.gradeCost !== null ? <>
                  <b className="bz-grade__count" title={t('grade.progress', { grade: place.grade, n: place.gradeProgress, need: place.gradeNeed })} data-testid="grade-progress">
                    <IconPerson />{num(place.gradeProgress)} / {num(place.gradeNeed)}
                  </b>
                  {canOperate && (
                    <button className="mk-make bz-grade__up" disabled={busy || raising || place.gradeProgress < place.gradeNeed || balance < place.gradeCost}
                      title={place.gradeProgress < place.gradeNeed ? t('grade.notYet', { n: place.gradeNeed - place.gradeProgress }) : balance < place.gradeCost ? t('grade.short', { n: place.gradeCost - balance }) : t('grade.up', { n: place.gradeCost })}
                      onClick={() => {
                        setRaising(true);
                        void useGame.getState().raiseGrade(objectId).then((failed) => {
                          setRaising(false);
                          setError(failed ? 'internal' : null);
                          sound.play(failed ? 'error' : 'done');
                        });
                      }} data-testid="grade-up">
                      <span className="sr">{t('grade.up', { n: place.gradeCost })}</span>
                      <span className="bz-up" aria-hidden><span className="ico ico--star" />+1<i className="coin" />{num(place.gradeCost)}</span>
                    </button>
                  )}
                </> : <b className="bz-grade__count" data-testid="grade-progress">{t('grade.top', { n: place.grade })}</b>}
                <p className="bz-grade__note">{t('grade.effect')}</p>
              </section>
            )}
            {r.approved.length > 0 && place && (
              <section className="bz-earn" data-testid="biz-earnings" aria-label={t('earn.title')}>
                <h3>{t('earn.title')}</h3>
                <dl>
                  <div className="bz-earn__net">
                    <dt className="sr">{t('earn.net')}</dt>
                    <dd data-testid="earn-net"><i className="coin" aria-hidden />{place.netToday < 0 ? '−' : ''}{num(Math.abs(place.netToday))}</dd>
                  </div>
                  <div>
                    <dt className="ico-label ico--up" title={t('earn.revenue')}>{t('earn.revenue')}</dt>
                    <dd data-testid="earn-revenue">+{num(place.revenueToday)}</dd>
                  </div>
                  <div>
                    <dt className="ico-label ico--down" title={t('earn.costs')}>{t('earn.costs')}</dt>
                    <dd data-testid="earn-costs">−{num(place.revenueToday - place.netToday)}</dd>
                  </div>
                  <div>
                    <dt className="ico-label ico--person" title={t('earn.visitors')}>{t('earn.visitors')}</dt>
                    <dd data-testid="earn-visitors">{num(place.visitorsToday)}</dd>
                  </div>
                  <div>
                    <dt className="ico-label ico--bag" title={t('earn.sales')}>{t('earn.sales')}</dt>
                    <dd data-testid="earn-sales">{num(place.salesToday)}</dd>
                  </div>
                  <div>
                    <dt className="ico-label ico--clock" title={t('earn.yesterday')}>{t('earn.yesterday')}</dt>
                    <dd data-testid="earn-yesterday">{place.netYesterday === null ? '—' : <><i className="coin coin--text" aria-hidden />{place.netYesterday < 0 ? '−' : ''}{num(Math.abs(place.netYesterday))}</>}</dd>
                  </div>
                </dl>
              </section>
            )}
            {place?.crown?.length ? (
              <p className="bz-crown" data-testid="biz-crown">
                <b>{t('crown.badge')}</b> {t(place.crown.length > 1 ? 'crown.biz.both' : `crown.biz.${place.crown[0]}`)}
              </p>
            ) : null}
            {r.location && r.approved.length > 0 && (
              <section className="bz-place" data-testid="biz-location" aria-label={t('place.priceTitle')}>
                <h3>
                  {t('place.priceTitle')}
                  <b data-testid="location-bonus">+{r.location.bonus}%</b>
                </h3>
                <ul>
                  {([['size', 'place.size'], ['surroundings', 'place.surroundings'], ['landmark', 'place.landmark']] as const).map(([part, label], i) => (
                    <li key={part} title={r.reasons.price?.[i]} data-testid={`location-${part}`}>
                      <strong className={`ico-label ico--${part === 'size' ? 'size' : part === 'surroundings' ? 'tree' : 'tower'}`} title={t(label)}>{t(label)}</strong>
                      <span className="bz-place__bar" aria-hidden><i style={{ width: `${Math.min(100, r.location![part] * 5)}%` }} /></span>
                      <b>+{r.location![part]}%</b>
                      <p className="sr">{r.reasons.price?.[i]?.replace(/^[^:]+:\s*/, '')}</p>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <div className="bz-stats bz-stats--scores" data-testid="biz-stats">
              <Score id="attraction" label={t('biz.attraction')} value={r.attraction} level={r.attraction >= 55 ? 'high' : r.attraction >= 30 ? 'mid' : 'low'} why={r.reasons.attraction} icon="M10 2.500 12.300 7.400l5.200.700-3.800 3.700.900 5.200L10 14.500 5.400 17l.900-5.200L2.500 8.100l5.200-.700z" />
              <Score id="quality" label={t('biz.quality')} value={Math.round(r.quality * 100)} level={r.quality >= 0.65 ? 'high' : r.quality >= 0.45 ? 'mid' : 'low'} why={r.reasons.quality} icon="M10 17.500 3.300 10.800a4.100 4.100 0 0 1 5.800-5.800l.900.900.900-.900a4.100 4.100 0 0 1 5.800 5.800z" />
              <Score id="upkeep" label={t('biz.upkeep')} value={r.dailyUpkeep} level="plain" why={r.reasons.upkeep} coin icon="M4 4h12v3H4zM5 8.500h10V16H5z" />
            </div>

            {asset?.community && (
              <p className="bz-community" data-testid="biz-community">
                {t(`community.${asset.community}` as MessageKey, { n: place?.residents ?? communityResidents(asset) })} {t('community.optional')}
              </p>
            )}

            {canOperate && !biz.licensed && (
              <section className="bz-block">
                <h3>{t('biz.describe')}</h3>
                <textarea value={text} maxLength={600} rows={2} onChange={(e) => setText(e.target.value)} placeholder={t('biz.placeholder')} data-testid="biz-text" />
                <button className="mk-make bz-review" disabled={busy || text.trim().length < 2} onClick={() => void post('/api/business/validate', { objectId, description: text }, false)} data-testid="biz-review">
                  {busy ? t('biz.reviewing') : t('biz.review')}
                </button>
                {mock && <p className="mk-note">{t('biz.mockNote')}</p>}
              </section>
            )}

            {otherOffers.length > 0 && (
              <section className="bz-block">
                <h3>{t('biz.approved')}</h3>
                {otherOffers.map(offerCard)}
              </section>
            )}

            {canOperate && r.approved.length > 0 && (
              <section className="bz-block bz-grow" data-testid="biz-grow">
                <h3>{t('grow.title')}</h3>
                <div className="bz-grow__row">
                  <div>
                    <strong className="bz-floors" title={t('grow.levelNote')} data-testid="grow-level">
                      <span className="sr">{t('grow.level', { n: biz.level, max: biz.maxLevel })}</span>
                      <span className="ico ico--floors" aria-hidden />
                      {Array.from({ length: biz.maxLevel }, (_, i) => <i key={i} className={i < biz.level ? 'is-on' : ''} aria-hidden />)}
                    </strong>
                    <p className="sr">{t('grow.levelNote')}</p>
                  </div>
                  {biz.nextLevelCost !== null ? (
                    <button className="mk-make" disabled={busy} onClick={() => void post('/api/business/upgrade', { objectId })} data-testid="grow-upgrade">
                      <span className="sr">{tr('grow.upgrade', { n: biz.nextLevelCost })}</span>
                      <span className="bz-up" aria-hidden><span className="ico ico--floors" />+1<i className="coin" />{num(biz.nextLevelCost)}</span>
                    </button>
                  ) : (
                    <span className="mk-tag">{t(biz.maxLevel > 1 ? 'grow.top' : 'floor.small')}</span>
                  )}
                </div>
              </section>
            )}

            {r.mode === 'landmark' && <p className="mk-note bz-landmark">{t('biz.landmarkNote')}</p>}

          </div>
        )}
      </section>
    </div>
  );
};
