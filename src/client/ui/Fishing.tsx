import { useEffect, useMemo, useRef, useState } from 'react';
import {
  pearlFloatEarned,
  SPECIES,
  planCast,
  type FishingRecord,
  type PierRecords,
  type CatchAward,
} from '../../shared/world/fishing';
import { apiHeaders, gameRequest } from '../platform/platform';
import { sound } from '../audio/sound';
import { fishingScene, type FishingFrame, type FishingPhase } from '../render/fishingScene';
import { fishingInput } from '../render/fishingInput';
import { catchEvent } from './FishingShore';
import type { IslandDTO } from '../../shared/api/contracts';
import { FISHING_LAUNCH, type ShoreAngler } from '../../shared/world/fishing';
import { fishingSpot } from '../render/fishingSpot';
import { skippingSpot } from '../render/skippingSpot';
import { StoneSkipping } from './StoneSkipping';
import { IconX } from './icons';
import { t } from '../i18n';
import './fishing.css';

const fieldNotes = {
  'Sea trout': {
    latin: 'Salmo trutta',
    note: 'This traveler hatched in a river. It feeds at sea, then heads back upstream to spawn.',
  },
  'Atlantic mackerel': {
    latin: 'Scomber scombrus',
    note: 'See the ripples on its back? Those dark, wavy stripes are part of its skin.',
  },
  'Sea bass': {
    latin: 'Dicentrarchus labrax',
    note: 'Look along its back for two fins. The one nearest its head has a row of sharp spines.',
  },
} satisfies Record<(typeof SPECIES)[number], { latin: string; note: string }>;

function CatchNote({ name, cm }: { name: (typeof SPECIES)[number]; cm: number }) {
  const fish = fieldNotes[name];
  return (
    <div className="catch-note" data-testid="catch-note" role="status">
      <div className="catch-note__title">
        <h2>{name}</h2>
        <i lang="la">{fish.latin}</i>
      </div>
      <div className="catch-note__length">
        {cm}
        <span> cm</span>
      </div>
      <div className="catch-note__ruler" aria-hidden="true">
        <i style={{ width: `${(cm / 80) * 100}%` }} />
      </div>
      <p>{fish.note}</p>
    </div>
  );
}

// Small field-guide silhouettes use the same markings as their 3D species.
function JournalFish({ kind }: { kind: number }) {
  const colors = [
    ['#597f67', '#eed7b4'],
    ['#426b86', '#d2e1d6'],
    ['#78826e', '#ddd8bb'],
  ][kind];
  return (
    <svg viewBox="0 0 82 40" aria-hidden="true">
      <path d={kind === 2 ? 'M20 17l7-11 8 7 4-7 8 9' : 'M29 15l7-10 7 9'} fill={colors[0]} />
      <path
        d={
          kind === 1
            ? 'M5 22Q20 8 43 15l13 6 17-12-4 12 5 12-18-8Q27 36 5 22Z'
            : 'M5 23Q16 8 39 12q12 2 20 9l15-10-3 12 3 10-15-8Q25 38 5 23Z'
        }
        fill={colors[1]}
        stroke={colors[0]}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path d="M7 21q17-17 41-4l8 5q-28-7-49-1Z" fill={colors[0]} />
      {kind === 1 ? (
        [23, 29, 35, 41, 47].map((x) => (
          <path key={x} d={`M${x} 15q4 2 2 5`} fill="none" stroke="#294c62" strokeWidth="2" />
        ))
      ) : kind === 0 ? (
        [23, 30, 36, 42, 48].map((x, i) => <circle key={x} cx={x} cy={19 + (i % 2) * 3} r="1.2" fill="#b66b48" />)
      ) : (
        <path d="M23 23q15 2 31 0" stroke={colors[0]} fill="none" />
      )}
      <circle cx="14" cy="21" r="2" fill="#283e3a" />
      <path d="M20 21q3 4-1 6" fill="none" stroke={colors[0]} />
    </svg>
  );
}
export function FishIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
    >
      <path d="M2.5 12s4-5.5 9-5.5c3.4 0 5.9 3 5.9 3L22 7v10l-4.6-2.5s-2.5 3-5.9 3c-5 0-9-5.5-9-5.5Z" />
      <path d="M9 7q3 5 0 10" />
      <circle cx="6.6" cy="11.6" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}
async function api(path: string, body?: object, signal?: AbortSignal, keepalive = false) {
  const res = await gameRequest('/api/fishing' + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal,
    keepalive,
  });
  if (!res.ok) throw Error('Fishing request failed');
  return res.json();
}
const initial = (): FishingFrame => ({
  phase: 'ready',
  elapsed: 0,
  phaseTime: 0,
  interested: true,
  noticedAt: 0,
  plan: planCast('shore'),
});
export function Fishing({
  island,
  pierId,
  player,
  onPlaying,
  onClose,
  skipping = false,
}: {
  island: IslandDTO;
  pierId?: string;
  player: string | null;
  onPlaying: (active:ShoreAngler|null)=>void;
  onClose: () => void;
  /** Opened from the stone-skipping medallion: the throw starts at once and leaving returns to the island. */
  skipping?: boolean;
}) {
  const [stones, setStones] = useState(skipping);
  const [records, setRecords] = useState<PierRecords | null>(null);
  const [award, setAward] = useState<CatchAward | null>(null);
  const [bookOpen, setBookOpen] = useState(false);
  const lastRecords = useRef<PierRecords | null>(null);
  const { name: islandName, id: islandId } = island;
  const [boarding, setBoarding] = useState(false);
  const [berth, setBerth] = useState<number | null>(null);
  const started = boarding && berth !== null;
  // Hold one terrain snapshot and berth through a cast, including island refreshes.
  const [boardingIsland] = useState(island);
  const spot = useMemo(() => fishingSpot(boardingIsland, berth ?? 0), [boardingIsland, berth]);
  const beach = useMemo(() => skippingSpot(boardingIsland, pierId), [boardingIsland, pierId]);
  const startButton = useRef<HTMLButtonElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<FishingPhase>('ready');
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [aimHint, setAimHint] = useState(false);
  const [noticed, setNoticed] = useState(true);
  const [record, setRecord] = useState<FishingRecord | null>(null),
    [busy, setBusy] = useState(false);
  const [neighbor, setNeighbor] = useState<string | null>(null);
  const [problem, setProblem] = useState<'cast' | 'record' | null>(null),
    [saved, setSaved] = useState(false);
  const run = useRef({
    frame: initial(),
    id: '',
    hook: 0,

    miss: '',
    time: 0,
  });
  const controller = useRef<AbortController | null>(null);
  const recordVersion = useRef(0);
  const scene = useRef<ReturnType<typeof fishingScene> | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const action = useRef<HTMLButtonElement>(null),
    prevFocus = useRef<HTMLElement | null>(null);
  const saving = useRef(false),
    pending = useRef(false);
  // The cast whose catch the server has confirmed, and who is fishing where, for the close handler below.
  const recorded = useRef('');
  const angler = useRef({ player, islandId });
  angler.current = { player, islandId };
  const setStage = (p: FishingPhase) => {
    const r = run.current;
    r.frame.phase = p;
    r.frame.phaseTime = 0;
    setPhase(p);
  };
  function showRecords(next: PierRecords) {
    lastRecords.current = next;
    setRecords(next);
    setRecord(next.record);
    window.dispatchEvent(new CustomEvent(catchEvent,{detail:{island:islandId,champion:next.champion}}));
    scene.current?.pearl(pearlFloatEarned(next.journal ?? {}));
  }
  useEffect(() => {
    const abort = new AbortController();
    let timer = 0;
    async function refresh() {
      const version = recordVersion.current;
      try {
        const next = await api('', undefined, abort.signal);
        if (!abort.signal.aborted && version === recordVersion.current) showRecords(next);
      } catch {
        /* A missed refresh can be retried while the pier is open. */
      }
      if (!abort.signal.aborted) timer = window.setTimeout(refresh, 15000);
    }
    void refresh();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [spot, player]);
  async function saveCatch() {
    const r = run.current,
      signal = controller.current?.signal;
    if (!player || saving.current) return;
    saving.current = true;
    setProblem(null);
    try {
      const result = await api('/land', { id: r.id, hook: r.hook, noticedAt: r.frame.noticedAt }, signal);
      if (!signal?.aborted && run.current === r) {
        recorded.current = r.id;
        recordVersion.current++;
        showRecords(result);
        setAward(result.award ?? null);
        setSaved(true);
      }
    } catch {
      if (!signal?.aborted && run.current === r) setProblem('record');
    } finally {
      saving.current = false;
    }
  }
  useEffect(() => {
    const native = dialog.current!;
    prevFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    native.showModal();
    startButton.current?.focus({ preventScroll: true });
    return () => {
      native.close();
      const returnTo =
        prevFocus.current?.isConnected && prevFocus.current !== document.body
          ? prevFocus.current
          : document.querySelector<HTMLButtonElement>('[data-testid="pier-fish"], [data-testid="tool-fish"]');
      returnTo?.focus({ preventScroll: true });
    };
  }, []);
  useEffect(
    () => () => {
      // Leaving with a fish already hooked (being reeled in, or landed but not yet saved) still records it.
      const r = run.current,
        { player: name, islandId: island } = angler.current;
      if (!name || !r.id || recorded.current === r.id || (r.frame.phase !== 'landing' && r.frame.phase !== 'caught'))
        return;
      recorded.current = r.id;
      api('/land', { id: r.id, hook: r.hook, noticedAt: r.frame.noticedAt }, undefined, true)
        .then((result: PierRecords) =>
          window.dispatchEvent(new CustomEvent(catchEvent, { detail: { island, champion: result.champion } }))
        )
        .catch(() => {
          /* The cast ticket stays open on the server; nothing else to do once the pier is closed. */
        });
    },
    []
  );
  useEffect(() => {
    if (!boarding) return;
    const abort = new AbortController(), session = crypto.randomUUID();
    let timer = 0;
    async function checkCompany() {
      let assigned: number | undefined;
      try {
        if (player) {
          const result = await api('/company', { seat: FISHING_LAUNCH, session },
            AbortSignal.any([abort.signal, AbortSignal.timeout(4500)]));
          if (abort.signal.aborted) return;
          setNeighbor(result.neighbor);
          assigned = result.berth;
        }
      } catch {
        /* Guests and offline visitors can still board the launch. */
      }
      if (abort.signal.aborted) return;
      setBerth(previous => assigned ?? previous ?? 0);
      if (player) timer = window.setTimeout(checkCompany, 9000);
    }
    void checkCompany();
    return () => {
      abort.abort();
      clearTimeout(timer);
      if (player) void api('/company', { seat: FISHING_LAUNCH, session, leave: true }).catch(() => {});
    };
  }, [boarding, player]);
  useEffect(() => {
    if (!started || berth === null) return;
    onPlaying({name:player ?? 'Guest', seat:FISHING_LAUNCH, berth});
    return () => onPlaying(null);
  }, [started, berth, player, onPlaying]);
  useEffect(() => {
    const engine = window.__engine;
    if (!started || !engine || !surface.current) return;
    const abort = new AbortController();
    controller.current = abort;
    surface.current.focus({ preventScroll: true });
    const world = fishingScene(engine, spot, player ?? 'guest', sound.splash);
    const unbind = fishingInput(engine.rig, surface.current, (point) => activate(point));
    scene.current = world;
    if (lastRecords.current) showRecords(lastRecords.current);
    let last = performance.now();
    const pause = () => {
      last = performance.now();
    };
    window.addEventListener('blur', pause);
    document.addEventListener('visibilitychange', pause);
    const remove = engine.addFrameListener(() => {
      const now = performance.now(),
        dt = document.hidden ? 0 : Math.max(0, (now - last) / 1000);
      last = now;
      const r = run.current,
        f = r.frame;
      r.time += dt;
      const before = f.elapsed;
      f.phaseTime += dt;
      if (f.phase === 'waiting' || f.phase === 'bite') f.elapsed += dt;
      if (f.phase === 'waiting' && !f.interested && f.elapsed >= 0.68 && world.noticeFloat(f.elapsed)) {
        f.interested = true;
        f.noticedAt = f.elapsed;
        setNoticed(true);
      }
      if (f.phase === 'waiting' && f.interested) {
        if (f.elapsed - f.noticedAt >= f.plan.bite) {
          if (f.elapsed - f.noticedAt <= f.plan.bite + f.plan.window) {
            setStage('bite');
            sound.play('bite');
          } else {
            r.miss = 'It slipped away.';
            setStage('missed');
          }
        } else if (f.plan.nibbles.some((at) => before - f.noticedAt < at && f.elapsed - f.noticedAt >= at))
          sound.play('plip');
      } else if (f.phase === 'bite' && f.elapsed - f.noticedAt > f.plan.bite + f.plan.window) {
        r.miss = 'It slipped away.';
        setStage('missed');
      } else if (f.phase === 'landing' && f.phaseTime >= world.landingSeconds()) {
        setStage('caught');
        void saveCatch();
      } else if (f.phase === 'releasing' && f.phaseTime >= 1.05) {
        setStage('ready');
      }
      world.frame(f, r.time);
    });
    return () => {
      abort.abort();
      remove();
      unbind();
      world.dispose();
      scene.current = null;
      window.removeEventListener('blur', pause);
      document.removeEventListener('visibilitychange', pause);
    };
  }, [started, spot, player]);
  useEffect(() => {
    if (!started) return;
    (phase === 'ready' ? surface.current : action.current)?.focus({ preventScroll: true });
  }, [phase, started]);
  function startFishing() {
    sound.start();
    setBoarding(true);
  }
  async function cast(screen: { x: number; y: number }) {
    const world = scene.current;
    if (!world || pending.current || saving.current) return;
    const point = world.castPoint(screen);
    if (!point) {
      setAimHint(true);
      return;
    }
    setAimHint(false);
    setCursor(null);
    if (run.current.frame.phase === 'waiting') setStage('ready');
    pending.current = true;
    setBusy(true);
    setProblem(null);
    setSaved(false);
    setAward(null);
    const signal = controller.current?.signal;
    try {
      const id = player ? (await api('/cast', {}, signal)).id : crypto.randomUUID();
      if (signal?.aborted) return;
      const r = run.current;
      r.id = id;
      r.hook = 0;
      r.miss = '';
      r.frame = { ...initial(), interested: world.placeCast(point), plan: planCast(id) };
      setNoticed(r.frame.interested);
      setStage('waiting');
    } catch {
      if (!signal?.aborted) setProblem('cast');
    } finally {
      pending.current = false;
      if (!signal?.aborted) setBusy(false);
    }
  }
  function activate(screen?: { x: number; y: number }) {
    const r = run.current;
    if (pending.current) return;
    switch (r.frame.phase) {
      case 'ready':
        if (screen) void cast(screen);
        break;
      case 'waiting':
        if (screen) {
          void cast(screen);
          break;
        }
        r.miss = r.frame.interested
          ? 'Too soon. Watch for the float to disappear.'
          : 'Try casting in front of the fish.';
        setStage('missed');
        break;
      case 'bite':
        r.hook = r.frame.elapsed;
        setStage('landing');
        break;
      case 'missed':
        setStage('ready');
        break;
      case 'caught':
        if (!saving.current) setStage('releasing');
        break;
    }
  }
  const f = run.current.frame;
  const hint =
    problem === 'cast'
      ? 'Couldn’t start this cast. Try again.'
      : phase === 'ready'
      ? aimHint
        ? 'Tap open water to place your float.'
        : 'Tap where you want to cast. Drag to turn.'
      : phase === 'waiting'
      ? noticed
        ? 'Wait for the float to go under.'
        : 'Watch the fish approach your float.'
      : phase === 'bite'
      ? 'The float went under!'
      : phase === 'landing'
      ? 'On the line!'
      : phase === 'missed'
      ? run.current.miss
      : phase === 'releasing'
      ? 'Back to the sea.'
      : player
      ? problem === 'record'
        ? 'Catch landed. Record not saved.'
        : saved
        ? 'Entered in this week’s catch.'
        : 'Recording your catch…'
      : 'A good catch.';
  const label = busy
    ? 'Casting…'
    : phase === 'missed'
    ? 'Try again'
    : phase === 'caught'
    ? 'Release'
    : phase === 'waiting' || phase === 'bite'
    ? 'Reel in'
    : '…';
  const disabled =
    busy || phase === 'landing' || phase === 'releasing' || (phase === 'caught' && !!player && !saved && !problem);
  return (
    <dialog
      ref={dialog}
      className="fish-view"
      data-testid="fishing"
      data-phase={started ? phase : boarding ? 'boarding' : 'intro'}
      aria-label="Boat fishing"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="game-focus" aria-hidden />
      {stones && beach ? (
        <StoneSkipping
          spot={beach}
          island={islandId}
          player={player}
          leave={skipping ? t('harbor.skip.leave') : t('harbor.skip.pier')}
          back={() => {
            if (skipping) return onClose();
            setStones(false);
            requestAnimationFrame(() => startButton.current?.focus());
          }}
        />
      ) : (
        <>
          {started && (
            <div
              ref={surface}
              className="fish-water-input"
              data-testid="fish-water"
              tabIndex={0}
              aria-label="Fishing water. Tap to cast, or move the aim with arrow keys and press Enter."
              onPointerDown={() => setCursor(null)}
              onKeyDown={(e) => {
                if (phase !== 'ready') return;
                if (e.key.startsWith('Arrow')) {
                  e.preventDefault();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const p = cursor ?? scene.current?.initialAim();
                  if (!p) return;
                  const step = e.shiftKey ? 30 : 10;
                  setCursor({
                    x: Math.max(
                      rect.left + 2,
                      Math.min(
                        rect.right - 2,
                        p.x + (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')) * step
                      )
                    ),
                    y: Math.max(
                      rect.top + 2,
                      Math.min(
                        rect.bottom - 2,
                        p.y + (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')) * step
                      )
                    ),
                  });
                } else if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (!e.repeat && cursor) void cast(cursor);
                }
              }}
            >
              {cursor && <span className="fish-aim" data-testid="fish-aim" style={{ left: cursor.x, top: cursor.y }} />}
            </div>
          )}
          <header className="fish-header">
            <div>
              <FishIcon />
              <span>
                <b className="pier-place-name">{islandName}</b>
                {neighbor && <small className="pier-companion">Fishing with <b>u/{neighbor}</b></small>}
              </span>
            </div>
            <button onClick={onClose} aria-label="Leave fishing" data-testid="fish-close">
              <IconX />
            </button>
          </header>
          {!started ? (
            <section className="fish-controls pier-lobby">
              {records?.champion && (
                <div className="pier-champion" data-testid="pier-champion">
                  <FishIcon />
                  <div className="pier-record-details">
                    <small>Island record · {records.champion.species}</small>
                    <strong>{records.champion.cm} cm</strong>
                    <b className="pier-holder">u/{records.champion.name}</b>
                  </div>
                </div>
              )}
              <div className="fish-message">
                <strong>Boat fishing</strong>
                <span>Cast near a passing fish. Reel in when the float sinks.</span>
              </div>
              <button type="button" ref={startButton} data-testid="fish-start" disabled={boarding} onClick={startFishing}>
                {boarding ? 'Boarding…' : 'Board boat'}
              </button>
              <div className="pier-choices">
                <button onClick={() => setBookOpen(!bookOpen)} data-testid="fish-book" aria-expanded={bookOpen}>
                  Catch journal
                </button>
              </div>
              {bookOpen && (
                <div className="pier-book" data-testid="fish-journal">
                  {SPECIES.map((name, i) => {
                    const entry = records?.journal?.[name];
                    return (
                      <div key={name} className={entry ? 'discovered' : ''}>
                        <span className="pier-species">
                          <JournalFish kind={i} />
                        </span>
                        <b>{name}</b>
                        <small>
                          {entry
                            ? entry.count + ' caught · Best ' + entry.best + ' cm'
                            : records
                            ? 'Undiscovered'
                            : 'Loading…'}
                        </small>
                      </div>
                    );
                  })}
                  <p>
                    {!player
                      ? 'Sign in to keep your catches.'
                      : pearlFloatEarned(records?.journal ?? {})
                      ? 'Pearl float equipped'
                      : 'Discover all 3 species to earn the pearl float.'}
                  </p>
                </div>
              )}
            </section>
          ) : (
            <section className={phase === 'caught' ? 'fish-controls fish-controls--catch' : 'fish-controls'}>
              {phase === 'caught' ? (
                <CatchNote name={SPECIES[f.plan.species]} cm={f.plan.cm} />
              ) : (
                <div className="fish-message" role="status">
                  <strong>Boat fishing</strong>
                  <span>{hint}</span>
                </div>
              )}
              {phase === 'caught' && (
                <span className="catch-status" role="status">
                  {saved && award && (
                    <b className="catch-award">
                      {[
                        award.champion && 'Island record!',
                        award.pearl && 'Pearl float unlocked',
                        award.discovery ? 'New journal entry' : award.personalBest && 'Personal best',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </b>
                  )}
                  {saved && records?.journal?.[SPECIES[f.plan.species]] && (
                    <small>
                      Journal · {records.journal[SPECIES[f.plan.species]]!.count} caught · Best{' '}
                      {records.journal[SPECIES[f.plan.species]]!.best} cm
                    </small>
                  )}
                  {hint}
                </span>
              )}
              {phase !== 'ready' && (
                <button
                  ref={action}
                  type="button"
                  data-testid="fish-action"
                  aria-disabled={disabled}
                  onPointerDown={(e) => {
                    if (e.button === 0 && e.isPrimary && !disabled) {
                      e.preventDefault();
                      activate();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === ' ' || e.key === 'Enter') {
                      e.preventDefault();
                      if (!disabled && !e.repeat) activate();
                    }
                  }}
                  onClick={(e) => {
                    if (e.detail === 0 && !disabled) activate();
                  }}
                >
                  {label}
                </button>
              )}
              {phase === 'caught' && problem === 'record' && (
                <button type="button" onClick={() => void saveCatch()}>
                  Retry record
                </button>
              )}
              {phase === 'ready' && record && (
                <small className="pier-week"><span>Island best this week · {record.species} · {record.cm} cm</span><b className="pier-holder">u/{record.name}</b></small>
              )}
            </section>
          )}
        </>
      )}
    </dialog>
  );
}
