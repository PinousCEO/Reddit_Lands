import { useEffect, useRef, type RefObject } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import { passengerCrossing, type CoastView } from '../../shared/economy/coast';
import type { Engine } from '../render/Engine';
import { apiHeaders, gameRequest } from '../platform/platform';
import { coastalFerries } from '../render/coastalFerry';

export function useCoastalFerries(engine: RefObject<Engine | null>, island: IslandDTO, interactive: boolean) {
  const live = useRef<{ view: CoastView; received: number } | null>(null);
  useEffect(() => {
    live.current = null;
    if (!island.coastalTrade || !engine.current) return;
    const dispose = coastalFerries(engine.current, island.grid, island.objects, () => live.current, passengerCrossing(island)?.path);
    let active = true;
    let timer = 0;
    async function poll() {
      try {
        const response = await gameRequest('/api/coast', { headers: apiHeaders() });
        if (response.ok) {
          const view: CoastView = await response.json();
          if (active) live.current = { view, received: performance.now() };
        }
      } catch { /* Keep the last crossing on screen through a missed poll. */ }
      if (active) timer = window.setTimeout(poll, 2000);
    }
    void poll();
    return () => { active = false; window.clearTimeout(timer); dispose(); };
  }, [engine, island.id, island.coastalTrade, island.grid, island.objects, island.passengerTerminals, interactive]);
}
