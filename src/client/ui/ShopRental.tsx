import { useState } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import { t } from '../i18n';
import { apiHeaders, gameRequest } from '../platform/platform';
import { useGame } from '../state/store';

export function ShopRental({ island }: { island:IslandDTO }) {
  const rental = island.rental!;
  const viewer = useGame(s => s.viewer?.userId);
  const balance = useGame(s => s.wallet?.balance ?? 0);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  async function rent() {
    setBusy(true);
    setError('');
    try {
      const response = await gameRequest('/api/building/rent',{
        method:'POST',headers:{...apiHeaders(),'Content-Type':'application/json'},
        body:JSON.stringify({objectId:rental.objectId,revision:island.revision}),
      });
      if (!response.ok) setError((await response.json()).message);
      await useGame.getState().fetchIsland();
    } catch { setError(t('lease.offline')); }
    finally { setBusy(false); }
  }
  return <section className="building-sale" aria-label={t('lease.label')} data-testid="shop-rental">
    <div className="building-sale__asking"><strong>{t(rental.tenant ? 'lease.active' : 'lease.available')}</strong></div>
    <p>{t('lease.owner', { name:rental.landlordName })} {rental.tenant
      ? t('lease.term', { name:rental.tenant.name, end:new Date(rental.tenant.until).toLocaleString('en-US', { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }) })
      : t('lease.earn')}</p>
    {!rental.tenant && viewer && viewer !== rental.landlord && <button className="building-sale__buy" disabled={busy || balance < rental.price} onClick={() => void rent()}>
      {t('lease.rent', { price:rental.price })}
    </button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
