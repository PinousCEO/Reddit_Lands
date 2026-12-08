import { useState } from 'react';
import type { BoardRequestDTO } from '../../shared/api/contracts';
import { ISLAND_LEVELS } from '../../shared/economy/progress';
import { num, t } from '../i18n';
import type { MessageKey } from '../i18n/en';
import { growthOf, levelName } from './levels';
import { sound } from '../audio/sound';
import { useGame } from '../state/store';
import { IconX } from './icons';
import './board.css';
import { ShareDay } from './ShareDay';

const ICONS: Record<BoardRequestDTO['id'], string> = {
  build: 'M4 16.500 11.500 9l2 2L6 18.500H4zM12.500 8l2-2 2 2-2 2zM3 5.500 5.500 3 8 5.500 5.500 8z',
  visitors: 'M10 3.200a3.200 3.200 0 1 1 0 6.400 3.200 3.200 0 0 1 0-6.400zM3.500 17c.6-3.800 3.200-5.600 6.500-5.600s5.900 1.800 6.500 5.600z',
  sales: 'M4 4h12l1 4a2.300 2.300 0 0 1-4.700 0 2.300 2.300 0 0 1-4.600 0A2.300 2.300 0 0 1 3 8zM4.500 11.500h11V17h-11z',
  profit: 'M10 2.500a7.500 7.500 0 1 1 0 15 7.500 7.500 0 0 1 0-15zm-.9 3.300v1.100c-1.300.3-2.100 1.100-2.100 2.200 0 2.700 4 1.700 4 3 0 .5-.5.800-1.200.800-.8 0-1.500-.4-2-.9l-1 1.200c.6.600 1.400 1 2.300 1.100v1h1.700v-1.100c1.400-.3 2.200-1.100 2.200-2.300 0-2.800-4-1.800-4-3 0-.4.400-.7 1-.7.700 0 1.300.3 1.800.7l.9-1.200c-.5-.4-1.200-.7-1.900-.8V5.800z',
  busiest: 'M10 2.500 12.300 7.400l5.200.700-3.800 3.700.900 5.200L10 14.500 5.400 17l.900-5.200L2.500 8.100l5.200-.700z',
  variety: 'M3 3h6v6H3zM11 3h6v6h-6zM3 11h6v6H3zM14 11.500l3 5.500h-6z',
};

const untilReset = (ms: number): string => {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  return minutes >= 60 ? t('board.hours', { h: Math.floor(minutes / 60), m: minutes % 60 }) : t('board.minutes', { m: minutes });
};

/**
 * The island board: what the island has become and what comes next, and what the residents ask of the viewer today.
 * Every figure is the server's; the buttons only ask the server to pay what it finds met.
 */
export const IslandBoard = () => {
  const board = useGame(s => s.board);
  const name = useGame(s => s.island?.name ?? '');
  const me = useGame(s => s.viewer?.userId ?? null);
  const busy = useGame(s => s.boardBusy);
  const runsPlace = useGame(s => !!me && !!s.economy?.places.some(p => p.operatorId === me && p.licensed));
  const [error, setError] = useState<string | null>(null);
  if (!board) return null;
  const close = (): void => useGame.getState().closeBoard();
  const growth = growthOf(board);
  const collect = async (claim: Parameters<ReturnType<typeof useGame.getState>['claimBoard']>[0]): Promise<void> => {
    const failed = await useGame.getState().claimBoard(claim);
    setError(failed);
    sound.play(failed ? 'error' : 'coin');
  };
  const allMet = board.requests.length > 0 && board.requests.every(r => r.progress >= r.target);

  return (
    <div className="mk-veil" onClick={close}>
      <section className="mk board" role="dialog" aria-label={t('board.open')} onClick={e => e.stopPropagation()} data-testid="board">
        <header className="mk-head">
          <h2>{name}</h2>
          <span className="lg-day" data-testid="board-level">{levelName(board.level)}</span>
          <button className="card__close" onClick={close} aria-label={t('card.close')} data-testid="board-close">
            <IconX />
          </button>
        </header>
        <div className="mk-body board__body">
          <section className="board-growth" data-testid="board-growth">
            <ol className="board-ladder" aria-hidden>
              {ISLAND_LEVELS.map((step, i) => (
                <li key={step.id} className={i < board.level ? 'is-past' : i === board.level ? 'is-now' : ''}>
                  <i />
                  <span>{levelName(i)}</span>
                  <em>{step.residents > 0 ? num(step.residents) : ''}</em>
                </li>
              ))}
            </ol>
            <div className="board-meter" role="progressbar" aria-valuemin={0} aria-valuemax={growth.goal} aria-valuenow={Math.min(growth.goal, board.population)}>
              <i style={{ width: `${Math.round(growth.share * 100)}%` }} />
            </div>
            <p className="board-growth__line" data-testid="board-next">
              <b>{growth.next === null ? t('board.residentsTop', { n: board.population }) : t('board.residents', { n: board.population, goal: growth.goal })}</b>
              {growth.next === null ? t('board.top', { name }) : t('board.next', { n: Math.max(1, growth.goal - board.population), level: levelName(growth.next) })}
            </p>
            <p className="board-note">{t('board.how')}</p>
            {board.grants.map(grant => (
              <div className="board-row board-row--grant is-ready" key={grant.level} data-testid={`board-grant-${grant.level}`}>
                <span className="board-row__icon"><svg viewBox="0 0 20 20" aria-hidden><path d={ICONS.busiest} /></svg></span>
                <p className="board-row__text"><b>{t('board.grant', { level: levelName(grant.level) })}</b><em>{t('board.grantWhy')}</em></p>
                <span className="board-row__reward"><i className="coin" aria-hidden />+{num(grant.amount)}</span>
                <button className="mk-make board-row__go" disabled={busy} onClick={() => void collect({ what: 'grant', level: grant.level })} data-testid={`board-grant-collect-${grant.level}`}>{t('board.collect')}</button>
              </div>
            ))}
          </section>

          <section className="board-requests" data-testid="board-requests">
            <header className="board-requests__head">
              <h3>{t('board.requests')}</h3>
              {board.requests.length > 0 && <span data-testid="board-resets">{t('board.resets', { time: untilReset(board.resetsInMs) })}</span>}
            </header>
            {board.requests.length === 0 && <p className="board-note" data-testid="board-login">{t('board.login')}</p>}
            {board.requests.map((r, i) => {
              const met = r.progress >= r.target;
              return (
                <div className={`board-row${r.claimed ? ' is-done' : met ? ' is-ready' : ''}`} style={{ '--i': i } as React.CSSProperties} key={r.id} data-testid={`board-request-${r.id}`}>
                  <span className="board-row__icon"><svg viewBox="0 0 20 20" aria-hidden><path d={ICONS[r.id]} /></svg></span>
                  <div className="board-row__text">
                    <b>{t(`board.req.${r.id}` as MessageKey, { n: r.target })}</b>
                    <span className="board-row__bar"><i style={{ width: `${Math.round(Math.min(1, r.progress / Math.max(1, r.target)) * 100)}%` }} /></span>
                    <em data-testid={`board-progress-${r.id}`}>{num(Math.min(r.progress, r.target))} / {num(r.target)}</em>
                  </div>
                  <span className="board-row__reward"><i className="coin" aria-hidden />+{num(r.reward)}</span>
                  {r.claimed
                    ? <span className="board-row__done" data-testid={`board-done-${r.id}`}>{t('board.collected')}</span>
                    : <button className="mk-make board-row__go" disabled={!met || busy} onClick={() => void collect({ what: 'request', id: r.id })} data-testid={`board-collect-${r.id}`}>{t('board.collect')}</button>}
                </div>
              );
            })}
            {board.requests.length > 0 && (
              <div className={`board-row board-row--bonus${board.bonus.claimed ? ' is-done' : allMet ? ' is-ready' : ''}`} data-testid="board-bonus">
                <span className="board-row__icon"><svg viewBox="0 0 20 20" aria-hidden><path d="M3 8h14v9H3zM2 5h16v3H2zM9 5h2v12H9zM10 5C8 5 6.500 4 6.500 2.800 6.500 1.500 9 1.500 10 5zm0 0c2 0 3.500-1 3.500-2.200C13.500 1.500 11 1.500 10 5z" /></svg></span>
                <p className="board-row__text"><b>{t('board.bonus')}</b><em>{t('board.bonusWhy', { n: board.requests.filter(r => r.progress >= r.target).length, of: board.requests.length })}</em></p>
                <span className="board-row__reward"><i className="coin" aria-hidden />+{num(board.bonus.amount)}</span>
                {board.bonus.claimed
                  ? <span className="board-row__done">{t('board.collected')}</span>
                  : <button className="mk-make board-row__go" disabled={!allMet || busy} onClick={() => void collect({ what: 'bonus' })} data-testid="board-bonus-collect">{t('board.collect')}</button>}
              </div>
            )}
            {board.requests.length > 0 && !runsPlace && <p className="board-note" data-testid="board-noshop">{t('board.noShop')}</p>}
            {error && <p className="board-error" role="alert" data-testid="board-error">{error}</p>}
            <ShareDay />
          </section>
        </div>
      </section>
    </div>
  );
};
