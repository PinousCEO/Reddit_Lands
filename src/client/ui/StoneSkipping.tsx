import { useEffect, useRef, useState } from 'react';
import { stoneSkipping } from '../render/stoneSkipping';
import { fishingInput } from '../render/fishingInput';
import type { FishingSpot } from '../render/fishingSpot';
import { sound } from '../audio/sound';
import { IconX } from './icons';

export function StoneSkipping({
  spot,
  player,
  island,
  back,
  leave,
}: {
  spot: FishingSpot;
  player: string | null;
  island: string;
  back: () => void;
  /** Names where the close button goes: back to the pier, or out to the island. */
  leave: string;
}) {
  const surface = useRef<HTMLDivElement>(null),
    button = useRef<HTMLButtonElement>(null),
    meter = useRef<HTMLMeterElement>(null);
  const world = useRef<ReturnType<typeof stoneSkipping> | null>(null);
  const [phase, setPhase] = useState<'aim' | 'charge' | 'flight' | 'rest'>('aim');
  const phaseRef = useRef(phase);
  const stage = (p: typeof phase) => {
    phaseRef.current = p;
    setPhase(p);
  };
  const [round, setRound] = useState(0),
    [total, setTotal] = useState(0);
  const [last, setLast] = useState({ points: 0, skips: 0, gap: 0 });
  const key = JSON.stringify(['lands-skipping', island, player]);
  const [best, setBest] = useState(() => {
    try {
      return Number(localStorage.getItem(key)) || 0;
    } catch {
      return 0;
    }
  });
  const down = useRef(0),
    level = useRef(0.5);
  const powerAt = (ms: number) => (1 - Math.cos(Math.max(0, ms - down.current) * 0.0027)) * 0.5;
  useEffect(() => {
    const e = window.__engine;
    if (!surface.current || !e) return;
    const game = stoneSkipping(
      e,
      spot,
      island + '-' + new Date().toISOString().slice(0, 10),
      player ?? 'guest',
      sound.splash,
      (points, skips, gap) => {
        setLast({ points, skips, gap });
        setTotal((t) => t + points);
        stage('rest');
      }
    );
    world.current = game;
    button.current?.focus();
    const input = fishingInput(e.rig, surface.current, (p) => {
      if (phaseRef.current === 'aim') game.point(p.x, p.y);
    });
    const tick = e.addFrameListener(() => {
      if (phaseRef.current !== 'charge') return;
      level.current = powerAt(performance.now());
      game.power(level.current);
      if (meter.current) meter.current.value = level.current;
    });
    const cancel = () => {
      if (phaseRef.current === 'charge') stage('aim');
    };
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      tick();
      input();
      game.dispose();
      world.current = null;
    };
  }, [spot, island, player]);
  useEffect(() => {
    if (round === 2 && phase === 'rest' && total > best) {
      setBest(total);
      try {
        localStorage.setItem(key, String(total));
      } catch {
        /* The current round still has its score. */
      }
    }
  }, [round, phase, total, best, key]);
  function charge() {
    if (phaseRef.current !== 'aim') return;
    sound.start();
    down.current = performance.now();
    stage('charge');
  }
  function launch() {
    if (phaseRef.current !== 'charge') return;
    stage('flight');
    world.current?.launch(powerAt(performance.now()));
  }
  function next() {
    const n = (round + 1) % 3;
    if (n === 0) setTotal(0);
    setRound(n);
    world.current?.round(n);
    stage('aim');
    requestAnimationFrame(() => button.current?.focus());
  }
  return (
    <>
      <div className="fish-water-input" ref={surface} data-testid="skip-water" />
      <header className="fish-header">
        <div>Stone skipping</div>
        <button aria-label={leave} onClick={back} data-testid="skip-close">
          <IconX />
        </button>
      </header>
      <section
        className="fish-controls skip-controls"
        data-testid="stone-game"
        data-phase={phase}
        data-round={round + 1}
      >
        <div className="fish-message">
          <strong>{round === 2 && phase === 'rest' ? total + ' points' : 'Stone ' + (round + 1) + ' / 3'}</strong>
          <span>
            {phase === 'rest'
              ? (last.gap <= 0.39
                  ? 'In the ring!'
                  : last.gap <= 0.85
                  ? 'Near the ring.'
                  : last.skips
                  ? 'Wide of the ring.'
                  : 'Hit the bank.') +
                ' ' +
                last.skips +
                ' skips · +' +
                last.points
              : phase === 'flight'
              ? 'Watch the first splash.'
              : phase === 'charge'
              ? 'Release when the line reaches the ring.'
              : (
                  // Touch screens have no arrow keys: they get the tap hint only (see harborGames.css).
                  <>
                    <span className="skip-hint--keys">Tap the water or use ← → to aim at the floating ring.</span>
                    <span className="skip-hint--touch">Tap the water to aim at the floating ring.</span>
                  </>
                )}
          </span>
        </div>
        {phase === 'rest' ? (
          <button autoFocus onClick={next}>
            {round === 2 ? 'Play again' : 'Next stone'}
          </button>
        ) : (
          <button
            ref={button}
            data-testid="skip-throw"
            aria-disabled={phase === 'flight'}
            onPointerDown={(e) => {
              if (e.isPrimary && e.button === 0) {
                e.currentTarget.setPointerCapture(e.pointerId);
                charge();
              }
            }}
            onPointerUp={launch}
            onPointerCancel={() => {
              if (phaseRef.current === 'charge') stage('aim');
            }}
            onKeyDown={(e) => {
              if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && phase === 'aim') {
                e.preventDefault();
                world.current?.turn(e.key === 'ArrowLeft' ? -0.08 : 0.08);
              }
              if (e.key === ' ' || e.key === 'Enter') {
                e.preventDefault();
                if (!e.repeat) charge();
              }
            }}
            onKeyUp={(e) => {
              if (e.key === ' ' || e.key === 'Enter') {
                e.preventDefault();
                launch();
              }
            }}
          >
            {phase === 'charge' ? 'Release' : phase === 'flight' ? 'Skipping…' : 'Hold to throw'}
          </button>
        )}
        {phase === 'charge' && <meter ref={meter} min={0} max={1} aria-label="Throw distance" />}
        <small>
          {phase === 'rest' && round === 2
            ? 'Best on this device · ' + best
            : 'Score ' + total + ' · First splash in the ring +12 · Each skip +1'}
        </small>
      </section>
    </>
  );
}
