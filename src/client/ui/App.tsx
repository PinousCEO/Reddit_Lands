import { Suspense, lazy, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import { num, t } from '../i18n';
import type { MessageKey } from '../i18n/en';
import { levelName } from './levels';
import { enterGame } from '../platform/platform';
import { useGame } from '../state/store';
import { islandNews } from './islandNews';
import { Logo } from './Logo';
import { SplashArt } from './SplashArt';

const IslandCanvas = lazy(() => import('./IslandCanvas').then((m) => ({ default: m.IslandCanvas })));

type Props = { mode: 'inline'; hud?: never } | { mode: 'expanded'; hud: ComponentType<{ island: IslandDTO }> };

const Cover = ({ children, role }: { children: ReactNode; role?: 'status' | 'alert' }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [logoReady, setLogoReady] = useState(false);

  useEffect(() => {
    const cover = ref.current;
    if (!cover) return;
    let onScreen = true;
    const updateMotion = () => cover.toggleAttribute('data-motion-paused', !onScreen || document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      updateMotion();
    });
    observer.observe(cover);
    document.addEventListener('visibilitychange', updateMotion);
    updateMotion();
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', updateMotion);
    };
  }, []);

  return <div ref={ref} className="splash" role={role} data-logo-ready={logoReady}>
    <SplashArt />
    <div className="splash__masthead">
      <h1 className="splash__lockup">
        <Logo onLoad={() => setLogoReady(true)} />
        <span className="splash__lockup-light" aria-hidden="true" />
      </h1>
    </div>
    <div className="splash__foot">{children}</div>
  </div>;
};

export const App = ({ mode, hud: Hud }: Props) => {
  const load = useGame((s) => s.load);
  const island = useGame((s) => s.island);
  const economy = useGame((s) => s.economy);
  const board = useGame((s) => s.board);
  const story = mode === 'inline' && island ? islandNews(island, economy) : null;
  const me = useGame((s) => s.viewer?.userId ?? null);
  const ownBooks = me && economy ? economy.ownerNet[me] : undefined;
  const leader = economy?.ranking.find(row => row.today > 0);
  const openShops = economy?.places.filter(p => p.licensed).length ?? 0;
  const myPlaces = economy?.places.filter(p => p.licensed && p.operatorId === me).length ?? 0;
  // Somebody who runs a place sees their own figures from the first minute, before the first sale.
  const books = ownBooks ?? (myPlaces > 0 ? { today: 0, yesterday: null } : undefined);
  const fetchIsland = useGame((s) => s.fetchIsland);

  useEffect(() => {
    void fetchIsland(mode === 'inline');
  }, [fetchIsland, mode]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void useGame.getState().pollEconomy(mode === 'inline');
    }, 20_000);
    return () => window.clearInterval(id);
  }, [mode]);

  const failed = load === 'error';
  const feedback = <>
    <p className="splash__message">{t(failed ? 'app.error' : 'app.loading')}</p>
    {failed && <button className="splash__enter" onClick={() => void fetchIsland(mode === 'inline')}>{t('app.retry')}</button>}
  </>;
  let content;
  if (mode === 'inline') {
    content = <Cover role={failed ? 'alert' : island ? undefined : 'status'}>
      {island && !failed ? <>
        <div className="splash-board" data-testid="splash-board">
          <strong className="splash-board__name">{island.name}</strong>
          {economy && <p className="splash-board__day">
            <b>{t(`event.${economy.event}` as MessageKey)}</b>
            {board && <span data-testid="splash-level">{levelName(board.level)}</span>}
            <span title={t('splash.people', { n: economy.population })} aria-label={t('splash.people', { n: economy.population })}>
              <svg viewBox="0 0 20 20" aria-hidden><circle cx="10" cy="6" r="3.4" /><path d="M3.500 17.500c.600-4 3.200-6 6.500-6s5.900 2 6.500 6z" /></svg>{num(economy.population)}
            </span>
            <span title={t('splash.shops', { n: openShops })} aria-label={t('splash.shops', { n: openShops })}>
              <svg viewBox="0 0 20 20" aria-hidden><path d="M2.500 8 4 3h12l1.500 5a2.500 2.500 0 0 1-5 0 2.500 2.500 0 0 1-5 0 2.500 2.500 0 0 1-5 0z" /><path d="M4 11.500h12V17H4z" /></svg>{num(openShops)}
            </span>
          </p>}
          <p className="splash-board__line" data-testid="splash-line">
            {books ? <>
              <span className="splash-stat splash-stat--main" title={t('splash.mineToday')} aria-label={t('splash.mineToday')} data-testid="splash-today">
                <i className="coin" aria-hidden />{books.today < 0 ? '−' : '+'}{num(Math.abs(books.today))}
              </span>
              {books.yesterday !== null && <span className="splash-stat splash-stat--dim" title={t('splash.mineYesterday')} aria-label={t('splash.mineYesterday')} data-testid="splash-yesterday">
                <svg viewBox="0 0 20 20" aria-hidden><path d="M10 2.500a7.500 7.500 0 1 1-7.400 8.700h2.100A5.500 5.500 0 1 0 6 6.300L8 8.300H2.500V2.800l2 2A7.500 7.500 0 0 1 10 2.500zM9.200 6h1.600v3.700l2.600 1.500-.8 1.400-3.400-2z" /></svg>
                {books.yesterday < 0 ? '−' : '+'}{num(Math.abs(books.yesterday))}
              </span>}
            </> : leader ? <span className="splash-stat" title={t('splash.leader')} aria-label={t('splash.leader')}>
              <svg viewBox="0 0 20 20" aria-hidden><path d="M5 3h10v2h3v2.500A3.500 3.500 0 0 1 14.600 11 5 5 0 0 1 11 13.900V15.500h3V17H6v-1.500h3v-1.600A5 5 0 0 1 5.400 11 3.500 3.500 0 0 1 2 7.500V5h3zm-1.500 3.500v1a2 2 0 0 0 1.500 1.900V6.500zm11.500 0v2.900a2 2 0 0 0 1.500-1.900v-1z" /></svg>
              {leader.name}<i className="coin" aria-hidden />{num(leader.today)}
            </span> : t('splash.pitch')}
          </p>
        </div>
        {story && <p className="tag__meta">{story.text}</p>}
        <button className="splash__enter" onClick={(e) => enterGame(e.nativeEvent, island.id, story?.objectId)} data-testid="enter">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M11.8 2.4v12.1H3.5zM13.6 5v9.5h6.7zM2 16.1h20l-4 4.2H6.1z" fill="currentColor" />
          </svg>
          {t(story ? 'news.visit' : 'splash.enter')}
        </button>
      </> : feedback}
    </Cover>;
  } else {
    // The expanded WebView is a new document, including when opened from the cover.
    const arrival = <div className="island-arrival" role={failed ? 'alert' : 'status'}>{feedback}</div>;
    content = island && !failed ? <Suspense fallback={arrival}>
      <IslandCanvas island={island} interactive />
      <Hud island={island} />
    </Suspense> : arrival;
  }
  return <main className={`app app--${mode}`} data-load={load}>{content}</main>;
};
