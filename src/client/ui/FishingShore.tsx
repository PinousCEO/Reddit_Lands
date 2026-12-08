import { useEffect, useMemo, useRef, useState } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import { FISHING_LAUNCH, type ShoreAngler, type FishingRecord } from '../../shared/world/fishing';
import { apiHeaders, gameRequest } from '../platform/platform';
import { fishingMonument } from '../render/pierRecordSign';
import { boatMooring, fishingSpot, SEATS_PER_BOAT } from '../render/fishingSpot';
import { fishingFleet, shoreAnglers, type FishingSeat } from '../render/shoreAnglers';

export const catchEvent = 'lands-fishing-record';
export function FishingShore({
  island,
  localAngler,
  onRecord,
}: {
  island: IslandDTO;
  localAngler: ShoreAngler | null;
  onRecord?: (record: FishingRecord | null) => void;
}) {
  const [anglers, setAnglers] = useState<ShoreAngler[]>([]);
  const [best, setBest] = useState<FishingRecord | null>(null);
  useEffect(() => {
    onRecord?.(best);
  }, [best, onRecord]);
  const sign = useRef<ReturnType<typeof fishingMonument> | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    let timer = 0;
    const remember = (record: FishingRecord | null) => {
      if (record) setBest((old) => (old && old.cm >= record.cm ? old : record));
    };
    const landed = (e: Event) => {
      const data = (e as CustomEvent).detail;
      if (data.island === island.id) remember(data.champion);
    };
    async function refresh() {
      try {
        if (!document.hidden) {
          const res = await gameRequest('/api/fishing/shore', { headers: apiHeaders(), signal: abort.signal });
          if (!res.ok) throw Error('Shore request failed');
          const data = (await res.json()) as { champion: FishingRecord | null; anglers: ShoreAngler[] };
          if (!abort.signal.aborted) {
            remember(data.champion);
            setAnglers((old) => (JSON.stringify(old) === JSON.stringify(data.anglers) ? old : data.anglers));
          }
        }
      } catch {
        /* The next heartbeat refreshes the pier. */
      }
      if (!abort.signal.aborted) timer = window.setTimeout(refresh, 4500);
    }
    void refresh();
    window.addEventListener(catchEvent, landed);
    return () => {
      abort.abort();
      clearTimeout(timer);
      window.removeEventListener(catchEvent, landed);
    };
  }, [island.id]);
  const court = island.grid.fishingCourt;
  const x = court && court.x0 + 2.5 - island.grid.w / 2,
    z = court && court.y0 + 2.5 - island.grid.h / 2;
  const recent = useRef(best);
  recent.current = best;
  useEffect(() => {
    if (x === undefined || z === undefined) return;
    const model = fishingMonument();
    model.root.position.set(x, 0, z);
    sign.current = model;
    model.root.userData.footprint = { x0: x - 2.5, y0: z - 2.5, w: 5, d: 5 };
    let frame = 0;
    let stopSwimming: (() => void) | undefined;
    const untap: (() => void)[] = [];
    const attach = () => {
      const e = window.__engine;
      if (!e) {
        frame = requestAnimationFrame(attach);
        return;
      }
      e.scene.add(model.root);
      // The trophy can be tapped: it shows who holds the island's crowns and lights up the champion's buildings.
      model.root.traverse(part => { if ((part as { isMesh?: boolean }).isMesh) untap.push(e.registerActivityMesh(part, 'record')); });
      model.record(recent.current);
      const started = performance.now();
      stopSwimming = e.addFrameListener(() => model.frame((performance.now()-started)/1000, e.lampGlow.value));
    };
    attach();
    return () => {
      cancelAnimationFrame(frame);
      stopSwimming?.();
      for (const off of untap) off();
      model.dispose();
      sign.current = null;
    };
  }, [x, z]);
  useEffect(() => {
    sign.current?.record(best);
  }, [best]);
  const seats = useMemo(() => {
    const list: FishingSeat[] = [];
    const occupied = new Set<number>();
    if (localAngler) occupied.add(localAngler.berth ?? 0);
    for (const { name, seat, berth } of anglers) {
      if (seat !== FISHING_LAUNCH || localAngler?.name.toLowerCase() === name.toLowerCase()) continue;
      let index = berth ?? 0;
      while (occupied.has(index)) index++;
      occupied.add(index);
      list.push({ name, resident:false, spot:fishingSpot(island, index), berth:index });
    }
    if (!localAngler && !list.length) {
      list.push({ name:'Harbor keeper', resident:true, spot:fishingSpot(island), berth:0 });
    }
    return list;
  }, [island, anglers, localAngler]);
  const boatIds = [...new Set([0, Math.floor((localAngler?.berth ?? 0) / SEATS_PER_BOAT),
    ...seats.map(s => Math.floor(s.berth / SEATS_PER_BOAT))])].sort((a,b) => a-b);
  const moorings = boatIds.map(id => boatMooring(island, id));
  const fleetKey = JSON.stringify(moorings);
  const latestMoorings = useRef(moorings);
  latestMoorings.current = moorings;
  useEffect(() => {
    let frame = 0, remove: (() => void) | undefined;
    const attach = () => {
      if (window.__engine) remove = fishingFleet(window.__engine, latestMoorings.current);
      else frame = requestAnimationFrame(attach);
    };
    attach();
    return () => { cancelAnimationFrame(frame); remove?.(); };
  }, [fleetKey]);
  const latestSeats = useRef(seats);
  latestSeats.current = seats;
  const pose = JSON.stringify(
    seats.map((s) => [s.name, s.resident, s.spot.key, s.spot.x, s.spot.z, s.spot.deck, s.spot.yaw, s.berth])
  );
  useEffect(() => {
    let frame = 0,
      remove: (() => void) | undefined;
    const attach = () => {
      const e = window.__engine;
      if (!e) {
        frame = requestAnimationFrame(attach);
        return;
      }
      remove = shoreAnglers(e, latestSeats.current);
    };
    attach();
    return () => {
      cancelAnimationFrame(frame);
      remove?.();
    };
  }, [pose]);
  return null;
}
