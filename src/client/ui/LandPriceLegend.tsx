import { useEffect, useState } from 'react';
import type { LandValueMap } from '../../shared/api/contracts';
import { num, t } from '../i18n';
import { apiHeaders, gameRequest } from '../platform/platform';
import { landValueBands } from '../render/landColors';

export function LandPriceLegend({ postId, revision, viewer }: { postId: string; revision: number; viewer: string | null }) {
  const [base, setBase] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const load = async () => {
      try {
        const res = await gameRequest('/api/land/values', {
          method: 'POST', headers: { ...apiHeaders(), 'Content-Type': 'application/json' }, body: '{}', signal: controller.signal,
        });
        if (!res.ok) throw new Error('Land values unavailable');
        const map: LandValueMap = await res.json();
        if (controller.signal.aborted) return;
        window.__engine?.setLandPrices(map);
        setBase(map.base);
        setFailed(false);
      } catch {
        if (controller.signal.aborted) return;
        setFailed(true);
      }
      timer = window.setTimeout(load, 30_000);
    };
    setBase(null);
    setFailed(false);
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.__engine?.setLandPrices(null);
    };
  }, [postId, revision, viewer]);
  if (!base) return <p className="ed-land__note">{t(failed ? 'land.mapUnavailable' : 'land.pricing')}</p>;
  const bands = landValueBands(base);
  return <div className="ed-land__legend" data-testid="land-value-legend">
    <strong>{t('land.mapLabel')}</strong>
    {bands.map(({ max, color }, i) => <span key={color}><i style={{ backgroundColor: color }} aria-hidden="true" />
      {i === 0 ? num(base) : Number.isFinite(max) ? `${num(bands[i - 1].max + 1)}\u2013${num(max)}` : `${num(bands[i - 1].max + 1)}+`}
    </span>)}
  </div>;
}
