import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import {
  firstTee, golfLevel, golfPoints, nextGolfPrize, maxStrokes, rollPutt, stepSeconds,
  type Putt, type GolfProgress, type GolfResult,
} from '../../shared/world/harborGolf';
import { harborCourse, type HarborCourse } from '../render/harborGolf';
import { sound } from '../audio/sound';
import { useGame } from '../state/store';
import { harborApi } from './harborApi';
import { IconX } from './icons';
import { GolfCelebration } from './GolfCelebration';
import { t } from '../i18n';
import './harborGames.css';

export function useHarborCourse(id: string, width: number) {
  const [course, setCourse] = useState<HarborCourse | null>(null);
  useEffect(() => {
    let model: HarborCourse | undefined,
      raf = 0;
    function attach() {
      if (!window.__engine) {
        raf = requestAnimationFrame(attach);
        return;
      }
      model = harborCourse(window.__engine, width);
      setCourse(model);
    }
    attach();
    return () => {
      cancelAnimationFrame(raf);
      model?.dispose();
    };
  }, [id, width]);
  return course;
}

const bearing = (x: number, z: number) => Math.atan2(x, -z);
type Props = { course: HarborCourse; player: boolean; close: () => void };
export function HarborGolf({ course, player, close }: Props) {
  const [pass, setPass] = useState<GolfProgress | null>(player ? null : firstTee);
  const [error, setError] = useState(''), [attempt, retry] = useState(0);
  useEffect(() => {
    if (!player) return;
    const ac = new AbortController();
    setError('');
    harborApi<GolfProgress>('golf', undefined, ac.signal)
      .then(data => { if (!ac.signal.aborted) setPass(data); })
      .catch(e => { if (!ac.signal.aborted) setError(e.message); });
    return () => ac.abort();
  }, [attempt, player]);
  useEffect(() => {
    const engine = window.__engine!;
    const saved = engine.rig.captureView();
    const enabled = engine.rig.controls.enabled;
    engine.holdCamera(true);
    sound.start();
    course.focus(0.16);
    return () => {
      course.hide();
      engine.rig.controls.enabled = enabled;
      engine.rig.restoreView(saved);
    };
  }, [course]);

  if (pass) return <GolfTee key={pass.level} course={course} player={player} pass={pass} advance={setPass} close={close}/>;
  return <section className="harbor-game golf-game" aria-label={t('golf.title')}>
    <div className="game-focus" aria-hidden />
    <div className="golf-surface" />
    <header className="golf-top">
      <div className="golf-hole harbor-paper"><h2>{t('golf.title')}</h2><small role="status">{error || t('golf.opening')}</small>
        {error && <button className="golf-retry" onClick={()=>retry(n=>n+1)}>{t('golf.retry')}</button>}</div>
      <button className="golf-close" onClick={close} aria-label={t('golf.leave')}><IconX/></button>
    </header>
  </section>;
}

/** Keep the course framed below the top bar whenever the screen or the bar changes size. */
function useCourseFrame(course: HarborCourse, bar: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const engine = window.__engine!;
    let frame = 0;
    const refocus = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const bottom = bar.current?.getBoundingClientRect().bottom ?? 0;
        course.focus(bottom / Math.max(1, window.innerHeight));
      });
    };
    // The island recalculates the camera frustum in its own canvas resize observer first.
    const resize = new ResizeObserver(refocus);
    resize.observe(engine.renderer.domElement);
    if (bar.current) resize.observe(bar.current);
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [course, bar]);
}

function GolfTee({course, player, close, pass, advance}: Props & {pass: GolfProgress; advance: (p: GolfProgress) => void}) {
  const current = useMemo(() => golfLevel(pass.level), [pass.level]);
  const [phase, stage] = useState<'aim'|'roll'|'saving'|'cleared'|'missed'|'error'>('aim');
  const [angle, setAngle] = useState(bearing(current.cup.x - current.tee.x, current.cup.z - current.tee.z));
  const [power, setPower] = useState(.68), [count, setCount] = useState(0);
  const [result, setResult] = useState<GolfResult | null>(null), [note, setNote] = useState('');
  const surface = useRef<HTMLDivElement>(null), pos = useRef(current.tee);
  const transcript = useRef<Putt[]>([]), receipt = useRef(''), busy = useRef(false);
  const animation = useRef(0), end = useRef<AbortController | null>(null);
  const drag = useRef<{id: number; x: number; y: number} | null>(null);
  const bar = useRef<HTMLElement>(null);
  const [cup, setCup] = useState<{ x: number; y: number } | null>(null);
  useCourseFrame(course, bar);
  useEffect(() => {
    receipt.current = crypto.randomUUID();
    course.showLevel(pass.level, player ? pass.points : 0);
    course.locate(current.tee);
    surface.current?.focus({ preventScroll: true });
    return () => { cancelAnimationFrame(animation.current); end.current?.abort(); };
  }, [course, pass, player, current]);
  useEffect(() => { course.aim(angle, power, phase === 'aim'); }, [course, angle, power, phase]);

  async function finish() {
    stage('saving');
    const ac = new AbortController();
    end.current?.abort();
    end.current = ac;
    try {
      const points = golfPoints(current.par, transcript.current.length);
      const data: GolfResult = player
        ? await harborApi('golf', { level: pass.level, id: receipt.current, shots: transcript.current }, ac.signal)
        : { progress: { level: pass.level + 1, points: pass.points + points }, clear: { points } };
      if (ac.signal.aborted) return;
      setResult(data);
      stage('cleared');
      if (data.clear?.prize) void useGame.getState().pollEconomy();
    } catch (e) {
      if (!ac.signal.aborted) { setNote((e as Error).message); stage('error'); }
    }
  }
  function retryTee() {
    transcript.current = [];
    pos.current = current.tee;
    course.locate(current.tee);
    busy.current = false;
    setCount(0);
    setPower(.68);
    setAngle(bearing(current.cup.x - current.tee.x, current.cup.z - current.tee.z));
    stage('aim');
  }
  function putt(shot: Putt) {
    if (busy.current || phase !== 'aim') return;
    busy.current = true;
    stage('roll');
    course.aim(shot.angle, shot.power, false);
    transcript.current.push(shot);
    const n = transcript.current.length;
    setCount(n);
    sound.play('tap');
    const { path, sunk } = rollPutt(current, pos.current, shot);
    const start = performance.now(),
      duration = (path.length - 1) * stepSeconds;
    function animate(now: number) {
      // Browsers that align input with frames stamp the first frame before the putt began: never run time backwards.
      const time = Math.max(0, (now - start) / 1000);
      course.followThrough(time);
      const at = Math.min(path.length - 1, time / stepSeconds),
        i = Math.floor(at),
        p = path[i],
        q = path[Math.min(i + 1, path.length - 1)],
        mix = at - i;
      course.locate(
        { x: p.x + (q.x - p.x) * mix, z: p.z + (q.z - p.z) * mix },
        sunk ? Math.min(1, Math.max(0, (time - duration) / 0.21)) : 0
      );
      if (time < duration + (sunk ? 0.24 : 0)) {
        animation.current = requestAnimationFrame(animate);
        return;
      }
      pos.current = path[path.length - 1];
      if (sunk) {
        sound.play('done');
        setCup(course.screenOf(current.cup));
        void finish();
      } else if (n === maxStrokes) {
        stage('missed');
      } else {
        setAngle(bearing(current.cup.x - pos.current.x, current.cup.z - pos.current.z));
        busy.current = false;
        stage('aim');
      }
    }
    animation.current = requestAnimationFrame(animate);
  }
  function pull(x: number, y: number) {
    const d = drag.current;
    if (!d) return null;
    const a = course.onPlane(d.x, d.y),
      b = course.onPlane(x, y);
    if (!a || !b) return null;
    const vx = a.x - b.x,
      vz = a.z - b.z;
    return { angle: bearing(vx, vz), power: Math.max(0.04, Math.min(1, Math.hypot(vx, vz) / 3)) };
  }

  const score = result?.progress.points ?? pass.points;
  const next = nextGolfPrize(score);
  const won = phase === 'saving' || phase === 'cleared';
  const status = phase === 'roll' ? t('golf.rolling') : t('golf.aim');
  return (
    <section className={'harbor-game golf-game' + (won ? ' golf-game--won' : '')} data-testid="harbor-golf" data-level={pass.level} data-phase={phase}
      aria-label={t('golf.title')} onKeyDown={e => { if(e.key === 'Escape') close(); }}>
      <div className="game-focus" aria-hidden />
      <div
        ref={surface}
        className="golf-surface"
        tabIndex={0}
        aria-label={t('golf.surface')}
        onKeyDown={(e) => {
          if (phase !== 'aim') return;
          if (e.key.startsWith('Arrow')) {
            e.preventDefault();
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              const a = angle + (e.key === 'ArrowLeft' ? -0.075 : 0.075);
              setAngle(Math.atan2(Math.sin(a), Math.cos(a)));
            } else setPower(Math.min(1, Math.max(0.04, power + (e.key === 'ArrowUp' ? 0.04 : -0.04))));
          }
          if (e.key === 'Enter' && !e.repeat) putt({ angle, power });
        }}
        onPointerDown={(e) => {
          if (phase === 'aim' && e.isPrimary && e.button === 0) {
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
            e.currentTarget.setPointerCapture(e.pointerId);
          }
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d?.id !== e.pointerId || Math.hypot(e.clientX - d.x, e.clientY - d.y) < 8) return;
          const s = pull(e.clientX, e.clientY);
          if (s) {
            setAngle(s.angle);
            setPower(s.power);
          }
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          if (d?.id !== e.pointerId) return;
          if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 8) {
            const p = course.onPlane(e.clientX, e.clientY);
            if (p) setAngle(bearing(p.x - pos.current.x, p.z - pos.current.z));
          } else {
            const s = pull(e.clientX, e.clientY);
            if (s) putt(s);
          }
          drag.current = null;
        }}
      />

      {/* Everything the player reads sits in one bar across the top, so the whole course stays in view below it. */}
      <header className="golf-top" ref={bar}>
        <div className="golf-hole harbor-paper">
          <small>{t('golf.hole', { n: pass.level, par: current.par })}</small>
          <h2>{current.name}</h2>
          <div className="golf-strokes" aria-label={t('golf.strokes', { n: count, max: maxStrokes })}>
            {Array.from({ length: Math.max(current.par, Math.min(maxStrokes, count + (won ? 0 : 1))) }, (_, i) => (
              <i key={i} className={(i < count ? 'is-used' : '') + (i >= current.par ? ' is-over' : '')} />
            ))}
          </div>
        </div>
        {!won && phase !== 'missed' && phase !== 'error' && (
          <div className="golf-aim harbor-paper">
            <label className="golf-power">
              <span>{t('golf.power')}</span>
              <input aria-label={t('golf.powerLabel')} type="range" min="4" max="100" value={Math.round(power * 100)}
                style={{ '--fill': Math.round(power * 100) + '%' } as CSSProperties}
                disabled={phase !== 'aim'} onChange={e => setPower(+e.target.value / 100)} />
              <b>{Math.round(power * 100)}</b>
            </label>
            <button className="golf-putt" disabled={phase !== 'aim'} onClick={() => putt({ angle, power })}>{t('golf.putt')}</button>
            <small className="golf-hint" aria-live="polite">{status}</small>
          </div>
        )}
        <aside className={'golf-pass harbor-paper' + (result?.clear ? ' golf-pass--bump' : '')} aria-label={t('golf.pass')}>
          <span className={next.ball ? 'golf-token' : 'golf-token golf-token--coins'} style={{ '--ball-color': next.color ?? '#dfbd72' } as CSSProperties} aria-hidden />
          <div>
            <strong>{score} <small>{t('golf.pts')}</small></strong>
            <progress value={score} max={next.at} aria-label={t('golf.progress')} />
            <small>{player ? t('golf.nextPrize', { name: next.ball ?? t('golf.coinPurse'), n: next.at }) : t('golf.guest')}</small>
          </div>
        </aside>
        <button className="golf-close" onClick={close} aria-label={t('golf.leave')}><IconX /></button>
      </header>
      {won && (
        <GolfCelebration strokes={count} par={current.par} result={result} player={player} cup={cup}
          onNext={() => result && advance(result.progress)} />
      )}
      {phase === 'missed' && (
        <div className="golf-card" role="dialog" aria-label={t('golf.outTitle')}>
          <div>
            <h3>{t('golf.outTitle')}</h3>
            <p>{t('golf.outBody')}</p>
            <button className="harbor-primary" autoFocus onClick={retryTee}>{t('golf.retryLevel')}</button>
          </div>
        </div>
      )}
      {phase === 'error' && (
        <div className="golf-card" role="dialog" aria-label={t('golf.saveTitle')}>
          <div>
            <h3>{t('golf.saveTitle')}</h3>
            <p>{note}</p>
            <button className="harbor-primary" autoFocus onClick={() => void finish()}>{t('golf.retrySave')}</button>
          </div>
        </div>
      )}
    </section>
  );
}
