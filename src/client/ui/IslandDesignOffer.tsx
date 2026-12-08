import { useEffect, useState } from 'react';
import type { DesignOffer } from '../../shared/api/contracts';
import { Thumb } from './Thumb';
import './designShowcase.css';
import { num, t } from '../i18n';
import type { MessageKey } from '../i18n/en';
import { apiHeaders, gameRequest } from '../platform/platform';
import { useGame } from '../state/store';

export function IslandDesignOffer({ assetId, compact = false }: { assetId: string; compact?: boolean }) {
  const [offer, setOffer] = useState<DesignOffer | null>(null);
  const [notice, setNotice] = useState<MessageKey | null>(null);
  const [refresh, setRefresh] = useState(0);
  const busy = useGame(s => s.marketBusy);
  const me = useGame(s => s.viewer?.userId);
  const balance = useGame(s => s.wallet?.balance ?? 0);
  const owned = useGame(s => s.owned.includes(assetId));

  useEffect(() => {
    let active = true;
    async function load() {
      const result = await gameRequest('/api/market/design/' + encodeURIComponent(assetId), { headers: apiHeaders() });
      if (!result.ok) throw new Error('Design price unavailable');
      const { offer: current } = await result.json() as { offer: DesignOffer | null };
      if (active) setOffer(current);
    }
    void load().catch(() => { if (active) setNotice('market.error.generic'); });
    return () => { active = false; };
  }, [assetId, refresh]);

  async function buy() {
    if (!offer || busy) return;
    setNotice(null);
    const error = await useGame.getState().buyListing(offer.id, offer.price);
    if (error === 'conflict' || error === 'not_found') {
      setOffer(null);
      setNotice(error === 'conflict' ? 'market.priceChanged' : 'market.error.gone');
      setRefresh(n => n + 1);
    } else if (error) {
      setNotice(error === 'insufficient_funds' ? 'market.error.coins' : 'market.error.generic');
    }
  }

  if (!offer && !notice) return null;
  const collected = owned || me === offer?.sellerId;
  return <span className={`design-showcase${compact ? ' design-showcase--compact' : ''}${collected ? ' is-collected' : ''}`}>
    {offer && <>
      {!compact && <span className="design-stage" aria-hidden="true">
        <span className="design-plinth" />
        <span className="design-miniature"><Thumb assetId={assetId} size={192} /></span>
        <span className="design-seal">{collected ? '\u2713' : '\u2726'}</span>
      </span>}
      {collected
        ? <span className="design-receipt" role="status"><b aria-hidden="true">&#10003;</b>{t('market.copyOwned')}</span>
        : <button className="design-purchase" data-testid="island-buy-design" disabled={busy || !me || balance < offer.price}
            aria-label={t('market.buyCopy', { n: offer.price })} onClick={() => void buy()}>
            <span>{t('market.buyCopyLabel')}</span><span className="design-price"><i className="coin" aria-hidden="true" />{num(offer.price)}</span>
          </button>}
      {!collected && (!me ? <small>{t('market.copyLogin')}</small> : balance < offer.price && <small>{t('sale.short', { n: offer.price - balance })}</small>)}
    </>}
    {notice && <small role="status">{t(notice)}</small>}
  </span>;
}
