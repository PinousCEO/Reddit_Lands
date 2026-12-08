import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiError, BuyLandResponse, LandMarketResponse, LandParcelDTO } from '../../shared/api/contracts';
import { num, t } from '../i18n';
import { tr } from '../i18n/rich';
import { apiHeaders, gameRequest } from '../platform/platform';
import { useGame } from '../state/store';

type Action = 'list' | 'unlist' | 'purchase';

const Parcel = ({ parcel, busy, trade }: {
  parcel: LandParcelDTO; busy: boolean; trade: (action: Action, claimId: string, price?: number) => Promise<void>;
}) => {
  const { claim, appraisal } = parcel;
  const me = useGame(s => s.viewer?.userId);
  const balance = useGame(s => s.wallet?.balance ?? 0);
  const mine = claim.owner === me;
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? String(claim.askingPrice ?? appraisal);
  const price = Number(value);
  const valid = Number.isSafeInteger(price) && price > 0;
  const locate = () => {
    useGame.getState().closeMarket();
    window.__engine?.focusLand([claim]);
  };
  return (
    <article className="parcel" data-testid={`parcel-${claim.id}`}>
      <header>
        <h3>{t('parcel.size', { w: claim.w, d: claim.d })}</h3>
        <button onClick={locate}>{t('parcel.locate', { x: claim.x0, y: claim.y0 })}</button>
      </header>
      <p>{mine ? t('land.tag.mine') : `u/${claim.ownerName}`} · {parcel.includedObjects > 0 ? t('parcel.improvements', { n: parcel.includedObjects }) : t('parcel.bare')}</p>
      <dl>
        <div><dt>{t('parcel.appraisal')}</dt><dd><i className="coin" aria-hidden /> {num(appraisal)}</dd></div>
        {claim.askingPrice !== undefined && (
          <div><dt>{t('parcel.asking')}</dt><dd><i className="coin" aria-hidden /> {num(claim.askingPrice)}</dd></div>
        )}
      </dl>
      <button className="parcel-link" data-testid="parcel-visit" onClick={() => useGame.getState().openDistrict({ claimId: claim.id, claim })}>{t('parcel.visit')}</button>
      {!mine && claim.askingPrice === undefined && <p>{t('parcel.offMarket')}</p>}
      {mine ? (
        <>
          {parcel.canList ? (
            <form onSubmit={e => { e.preventDefault(); if (valid && !busy) void trade('list', claim.id, price); }}>
              <label>{t('parcel.asking')}
                <input type="number" min="1" step="1" required inputMode="numeric" value={value}
                  onChange={e => setDraft(e.target.value)} />
              </label>
              <button className="mk-buy" disabled={busy || !valid || price === claim.askingPrice}>
                {t(claim.askingPrice === undefined ? 'parcel.list' : 'market.update')}
              </button>
            </form>
          ) : <p>{parcel.restriction}</p>}
          {claim.askingPrice !== undefined && <button className="parcel-link" disabled={busy} onClick={() => void trade('unlist', claim.id)}>{t('market.unlist')}</button>}
        </>
      ) : claim.askingPrice !== undefined && (
        <>
          <button className="mk-buy" disabled={!me || busy || !!parcel.restriction || balance < claim.askingPrice}
            onClick={() => void trade('purchase', claim.id, claim.askingPrice)}>{tr('land.buyFor', { n: claim.askingPrice })}</button>
          {parcel.restriction && <p>{parcel.restriction}</p>}
          {balance < claim.askingPrice && <p>{tr('land.short', { n: claim.askingPrice - balance })}</p>}
        </>
      )}
    </article>
  );
};

export const LandMarket = () => {
  const [market, setMarket] = useState<LandMarketResponse | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const busy = useGame(s => s.marketBusy);
  const announces = useGame(s => !!s.note && !s.note.mock);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++latest.current;
    try {
      const res = await gameRequest('/api/land/market', { headers: apiHeaders() });
      if (!res.ok) throw new Error();
      const data: LandMarketResponse = await res.json();
      if (latest.current === request) setMarket(data);
    } catch {
      if (latest.current === request) { setMarket(null); setError(t('market.error.generic')); }
    }
  }, []);
  useEffect(() => {
    void refresh();
    return () => { latest.current++; };
  }, [refresh]);

  const trade = async (action: Action, claimId: string, price?: number) => {
    if (!market || useGame.getState().marketBusy) return;
    useGame.setState({ marketBusy: true });
    setError('');
    setNotice('');
    try {
      const res = await gameRequest(`/api/land/${action}`, {
        method: 'POST', headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ claimId, price, revision: market.revision }),
      });
      if (!res.ok) {
        const failure: ApiError = await res.json();
        setError(failure.message);
      } else {
        const result: BuyLandResponse = await res.json();
        useGame.setState({ island: result.island, wallet: result.wallet });
        setNotice(t(action === 'purchase' ? 'parcel.bought' : action === 'list' ? 'parcel.listed' : 'parcel.unlisted'));
      }
    } catch { setError(t('market.error.generic')); }
    finally {
      await refresh();
      useGame.setState({ marketBusy: false });
    }
    void useGame.getState().pollEconomy();
  };
  return (
    <section aria-label={t('market.tab.land')}>
      <div className="parcel-tools">
        <p>{t('parcel.terms')}{announces && <> {t('share.listing')}</>}</p>
        <button disabled={busy} onClick={() => { setError(''); void refresh(); }}>{t('parcel.refresh')}</button>
      </div>
      {error && <p className="mk-error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {market ? (market.parcels.length ? (
        <div className="parcel-grid">{market.parcels.map(p => (
          <Parcel key={p.claim.id + ':' + p.claim.owner + ':' + p.claim.askingPrice} parcel={p} busy={busy} trade={trade} />
        ))}</div>
      ) : <p className="mk-empty">{t('parcel.empty')}</p>) : !error && <p role="status">{t('land.pricing')}</p>}
    </section>
  );
};
