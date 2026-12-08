import { useState } from 'react';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import { num, t } from '../i18n';
import { useGame } from '../state/store';
import { IconTag } from './icons';

export const BuildingSale = ({ object, ownerId, editing, setEditing }: {
  object: PlacedObject; ownerId: string; editing: boolean; setEditing: (value: boolean) => void;
}) => {
  const me = useGame(s => s.viewer?.userId ?? null);
  const balance = useGame(s => s.wallet?.balance ?? 0);
  const busy = useGame(s => s.buildingTradeBusy);
  // Where the island has comments to post to (not the standalone game), a new listing is announced there.
  const announces = useGame(s => !!s.note && !s.note.mock);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const mine = me === ownerId;
  const sale = object.sale?.sellerId === ownerId ? object.sale : undefined;
  const price = Number(draft);

  const submit = async (action: 'list' | 'unlist' | 'purchase') => {
    setError(null);
    const result = await useGame.getState().tradeBuilding(action, object.id, action === 'list' ? price : sale?.price, sale?.listedRevision);
    if (result) setError(result);
    else {
      if (useGame.getState().selected?.id === object.id) setEditing(false);
      setDraft('');
    }
  };

  if (!mine && !sale) return error ? <p className="building-sale__error" role="alert">{error}</p> : null;
  return (
    <section className="building-sale" aria-label={t('sale.building')}>
      {sale ? <>
        <div className="building-sale__asking">
          <span><IconTag />{t('sale.forSale')}</span>
          <strong><i className="coin coin--text" aria-label={t('coins.label')} />{num(sale.price)}</strong>
        </div>
        <p>{t('sale.buildingOnly')}</p>
        {mine ? (
          <button className="building-sale__secondary" disabled={busy} onClick={() => void submit('unlist')} data-testid="building-sale-cancel">{t('sale.withdraw')}</button>
        ) : me ? <>
          <button className="building-sale__buy" disabled={busy || balance < sale.price} onClick={() => void submit('purchase')} data-testid="building-sale-buy">
            {t('sale.buyBuilding', { n: sale.price })}
          </button>
          {balance < sale.price && <p>{t('sale.short', { n: sale.price - balance })}</p>}
        </> : <p>{t('sale.signIn')}</p>}
      </> : editing ? (
        <form onSubmit={event => { event.preventDefault(); if (Number.isSafeInteger(price) && price > 0 && !busy) void submit('list'); }}>
          <label>{t('sale.askingPrice')}
            <input type="number" inputMode="numeric" min="1" step="1" required autoFocus value={draft} onChange={event => setDraft(event.target.value)} data-testid="building-sale-price" />
          </label>
          <p>{t('sale.buildingOnly')}{announces && <> {t('share.listing')}</>}</p>
          <div className="building-sale__buttons">
            <button type="submit" className="building-sale__buy" disabled={busy || !Number.isSafeInteger(price) || price <= 0} data-testid="building-sale-list">{t('sale.list')}</button>
            <button type="button" className="building-sale__secondary" disabled={busy} onClick={() => { setEditing(false); setError(null); }}>{t('report.cancel')}</button>
          </div>
        </form>
      ) : (
        <button className="building-sale__open" onClick={() => setEditing(true)} data-testid="building-sale-open"><IconTag />{t('sale.sellBuilding')}</button>
      )}
      {error && <p className="building-sale__error" role="alert">{error}</p>}
    </section>
  );
};
