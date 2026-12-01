import { useState } from 'react';
import { num, t } from '../i18n';
import { useGame } from '../state/store';

/**
 * Buy game Gold with Reddit Gold. Only rendered where the server says packs can be bought
 * (on Reddit); the standalone build has a test balance and shows nothing here.
 */
export const GoldShop = () => {
  const packs = useGame((s) => s.gold?.packs);
  const busy = useGame((s) => s.goldBusy);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!packs?.length) return null;

  const buy = async (sku: string): Promise<void> => {
    setNote(null);
    const problem = await useGame.getState().buyGold(sku);
    if (problem) setNote(problem);
    else {
      setNote(t('gold.buy.done'));
      setOpen(false);
    }
  };

  return (
    <div className="gold-shop" data-testid="gold-shop">
      {!open ? (
        <button className="gold-shop__open" onClick={() => setOpen(true)} data-testid="gold-shop-open">
          <i className="gold" aria-hidden />
          {t('gold.buy.open')}
        </button>
      ) : (
        <div className="gold-shop__packs">
          <p>{t('gold.buy.title')}</p>
          {packs.map((pack) => (
            <button key={pack.sku} disabled={busy} onClick={() => void buy(pack.sku)} data-testid={`gold-pack-${pack.sku}`}>
              <b><i className="gold" aria-hidden />{num(pack.gold)}</b>
              <span>{t('gold.buy.price', { n: pack.price })}</span>
            </button>
          ))}
          <button className="gold-shop__close" disabled={busy} onClick={() => setOpen(false)}>{t('report.cancel')}</button>
        </div>
      )}
      {note && <p className="gold-shop__note" role="status">{note}</p>}
    </div>
  );
};
