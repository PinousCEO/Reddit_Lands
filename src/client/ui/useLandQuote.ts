import { useEffect, useState } from 'react';
import type { IslandDTO, LandQuoteResponse } from '../../shared/api/contracts';
import type { Rect } from '../../shared/world/editor';
import { canClaim } from '../../shared/world/land';
import { apiHeaders, gameRequest } from '../platform/platform';

/** Only allow a purchase at a price returned for this exact rectangle and island revision. */
export const useLandQuote = (island: IslandDTO | null, viewer: string | null, rect: Rect | null) => {
  const check = island && rect && canClaim(island.grid.w, island.objects, island.claims ?? [], rect, viewer ?? '', island.grid.fishingCourt);
  const body = island && rect && check?.ok ? JSON.stringify({ revision: island.revision, ...rect }) : null;
  const [answer, setAnswer] = useState<{ key: string; quote?: LandQuoteResponse; stale?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt(n => n + 1);
  const key = JSON.stringify([island?.id, viewer, body, attempt]);
  useEffect(() => {
    if (!body) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const res = await gameRequest('/api/land/quote', {
          method: 'POST', body, headers: { ...apiHeaders(), 'Content-Type': 'application/json' }, signal: controller.signal,
        });
        if (res.status === 409) {
          if (!controller.signal.aborted) setAnswer({ key, stale: true });
          return;
        }
        if (!res.ok) throw new Error('Land quote failed');
        const data: LandQuoteResponse = await res.json();
        if (!controller.signal.aborted) setAnswer({ key, quote: data });
      } catch {
        if (!controller.signal.aborted) setAnswer({ key });
      }
    };
    void load();
    return () => controller.abort();
  }, [key, body]);
  if (!check) return null;
  if (!check.ok) return { state: 'invalid' as const, reason: check.reason };
  if (answer?.key !== key) return { state: 'loading' as const };
  if (answer.stale) return { state: 'stale' as const };
  if (!answer.quote) return { state: 'error' as const, retry };
  return { state: 'ready' as const, price: answer.quote.price, tiles: answer.quote.tiles, retry };
};
