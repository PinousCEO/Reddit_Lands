import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { GolfResult } from '../../shared/world/harborGolf';
import { num, t } from '../i18n';
import { sound } from '../audio/sound';
import './golfCelebration.css';

const confettiColors = ['#e2806c', '#4fb3a5', '#efbd57', '#fff6dd', '#6aa968', '#f4a6b8'];

/** What the round is called against par: the word that goes on the ribbon. */
export function scoreName(par: number, strokes: number) {
  if (strokes === 1) return t('golf.ace');
  const diff = strokes - par;
  if (diff <= -2) return t('golf.eagle');
  if (diff === -1) return t('golf.birdie');
  if (diff === 0) return t('golf.par');
  if (diff === 1) return t('golf.bogey');
  return t('golf.over', { n: diff });
}

function CountUp({ to, delay }: { to: number; delay: number }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    let frame = 0;
    const begin = performance.now() + delay;
    const tick = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - begin) / 850));
      setShown(Math.round(to * (1 - Math.pow(1 - k, 3))));
      if (k < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [to, delay]);
  return <>{num(shown)}</>;
}

/**
 * The moment the ball drops: a burst over the cup, the title stamped across the centre,
 * the points counted up, any prize unwrapped, and only then the way to the next level.
 */
export function GolfCelebration({
  strokes,
  par,
  result,
  player,
  cup,
  onNext,
}: {
  strokes: number;
  par: number;
  result: GolfResult | null;
  player: boolean;
  cup: { x: number; y: number } | null;
  onNext: () => void;
}) {
  const ace = strokes === 1;
  const title = ace ? t('golf.ace') : t('golf.inCup');
  const pieces = useMemo(
    () =>
      Array.from({ length: 34 }, (_, i) => {
        const a = (i / 34) * Math.PI * 2 + (i % 3) * 0.4;
        const reach = 150 + ((i * 37) % 120);
        return {
          '--dx': Math.cos(a) * reach + 'px',
          '--dy': Math.sin(a) * reach * 0.62 - 120 + 'px',
          '--spin': ((i * 97) % 720) - 360 + 'deg',
          '--delay': (i % 7) * 22 + 'ms',
          '--c': confettiColors[i % confettiColors.length],
          '--w': 6 + (i % 4) * 2 + 'px',
        } as CSSProperties;
      }),
    []
  );
  const clear = result?.clear;
  const prize = clear?.prize;
  // The button waits for the numbers (and a prize) to land.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setReady(true), prize ? 2300 : 1500);
    if (prize) {
      const coin = window.setTimeout(() => sound.play('coin'), 1250);
      return () => { clearTimeout(timer); clearTimeout(coin); };
    }
    return () => clearTimeout(timer);
  }, [result, prize]);
  return (
    <div className={'golf-win' + (ace ? ' golf-win--ace' : '')} data-testid="golf-win">
      {cup && <span className="golf-win__splash" style={{ left: cup.x, top: cup.y }} aria-hidden />}
      <div className="golf-win__stage">
        <span className="golf-win__rays" aria-hidden />
        <div className="golf-win__confetti" aria-hidden>
          {pieces.map((style, i) => <i key={i} style={style} />)}
        </div>
        <svg className="golf-win__flag" viewBox="0 0 60 70" aria-hidden="true">
          <ellipse cx="22" cy="64" rx="16" ry="4.5" fill="#244a3c" />
          <line x1="22" y1="64" x2="22" y2="8" stroke="#fff4d8" strokeWidth="3.4" strokeLinecap="round" />
          <path className="golf-win__cloth" d="M22 8 L52 16 L22 26 Z" fill="#e2806c" />
          <circle cx="22" cy="7" r="3.2" fill="#efbd57" />
        </svg>
        <h2 className="golf-win__title" aria-label={title}>
          {[...title].map((ch, i) => (
            <span key={i} style={{ '--n': i } as CSSProperties} aria-hidden>
              {ch === ' ' ? ' ' : ch}
            </span>
          ))}
        </h2>
        <p className="golf-win__ribbon">
          <span>{ace ? t('golf.oneStroke') : scoreName(par, strokes) + ' · ' + t('golf.strokeCount', { n: strokes })}</span>
        </p>
        {clear ? (
          <p className="golf-win__points" aria-label={'+' + clear.points + ' ' + t('golf.pts')}>
            +<CountUp to={clear.points} delay={350} />
            <small>{t('golf.pts')}</small>
          </p>
        ) : (
          <p className="golf-win__saving">{t('golf.saving')}</p>
        )}
        {prize && (
          <div className="golf-win__prize">
            <span
              className={'golf-token golf-win__token' + (prize.ball ? '' : ' golf-token--coins')}
              style={{ '--ball-color': prize.color ?? '#dfbd72' } as CSSProperties}
              aria-hidden
            />
            <div>
              <small>{t('golf.prizeKicker')}</small>
              <h3>{prize.ball ?? t('golf.coinPurse')}</h3>
              <span role="status">
                {t('golf.coins', { n: prize.coins })}
                {prize.ball ? ' · ' + t('golf.ballEquipped') : ''}
              </span>
            </div>
          </div>
        )}
        {result && !player && <p className="golf-win__note">{t('golf.signIn')}</p>}
        {result && ready && (
          <button className="golf-win__next" autoFocus onClick={onNext}>
            {t('golf.next')}
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M4 10h11M11 5l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
