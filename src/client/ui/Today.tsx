import type { BoardRequestDTO } from '../../shared/api/contracts';
import { num, t } from '../i18n';
import type { MessageKey } from '../i18n/en';
import { useGame } from '../state/store';
import { IconX } from './icons';

/** The icon each kind of request is shown with (names of the masks in styles.css). */
export const REQUEST_ICON: Record<BoardRequestDTO['id'], string> = { build: 'floors', visitors: 'person', sales: 'bag', profit: 'up', busiest: 'star', variety: 'size' };

/**
 * Today's one thing: the next of the day's three requests, as one line under the island's tag.
 * It says what is asked with an icon and a count, and what it pays. A tap opens the island board.
 */
export const TodayPill = () => {
  const board = useGame((s) => s.board);
  if (!board || board.requests.length === 0) return null;
  const waiting = board.requests.find((r) => !r.claimed && r.progress >= r.target);
  const next = waiting ?? board.requests.find((r) => !r.claimed);
  const done = board.requests.filter((r) => r.claimed).length;
  const label = next ? t(`board.req.${next.id}` as MessageKey, { n: next.target }) : t('today.done');
  return (
    <button className={`today${waiting ? ' is-ready' : ''}${next ? '' : ' is-done'}`} onClick={useGame.getState().openBoard} title={label} aria-label={label} data-testid="today">
      <b className="today__count" aria-hidden>{done}/{board.requests.length}</b>
      {next ? <>
        <span className={`ico ico--${REQUEST_ICON[next.id]}`} aria-hidden />
        <span className="today__verb">{t(`today.short.${next.id}` as MessageKey)}</span>
        <span className="today__bar" aria-hidden><i style={{ width: `${Math.round(Math.min(1, next.progress / Math.max(1, next.target)) * 100)}%` }} /></span>
        <span className="today__num" data-testid="today-progress">{num(Math.min(next.progress, next.target))}/{num(next.target)}</span>
        <span className="today__pay" aria-hidden><i className="coin" />+{num(next.reward)}</span>
      </> : <span className="today__num" data-testid="today-progress">{t('today.done')}</span>}
    </button>
  );
};

/**
 * Back on a new island day: one card that says how yesterday went and what today asks, with one next step.
 * Every figure is from the island's books.
 */
export const DayCard = () => {
  const card = useGame((s) => s.dayCard);
  const eco = useGame((s) => s.economy);
  const board = useGame((s) => s.board);
  const me = useGame((s) => s.viewer?.userId ?? null);
  const daily = useGame((s) => s.daily);
  const tips = useGame((s) => s.tips);
  if (!card || !eco || !me) return null;
  const books = eco.ownerNet[me];
  if (!books || books.yesterday === null) return null;
  const guests = books.visitorsYesterday;
  const sales = books.salesYesterday;
  const jar = Object.values(tips).reduce((sum, n) => sum + n, 0);
  const next = board?.requests.find((r) => !r.claimed);
  const close = (): void => useGame.getState().closeDayCard();
  const go = (): void => {
    close();
    useGame.getState().openBoard();
  };
  return (
    <aside className="day-card" role="status" data-testid="day-card">
      <button className="card__close" onClick={close} aria-label={t('card.close')} data-testid="day-card-close"><IconX /></button>
      <h2><span className="ico ico--clock" aria-hidden />{t('today.yesterday')}</h2>
      <p className={`day-card__net${books.yesterday < 0 ? ' is-neg' : ''}`} title={t('earn.net')} data-testid="day-card-net">
        <i className="coin" aria-hidden />{books.yesterday < 0 ? '−' : '+'}{num(Math.abs(books.yesterday))}
      </p>
      <p className="day-card__facts">
        {guests !== undefined && <span title={t('earn.visitors')}><span className="ico ico--person" aria-hidden />{num(guests)}</span>}
        {sales !== undefined && <span title={t('earn.sales')}><span className="ico ico--bag" aria-hidden />{num(sales)}</span>}
        {jar > 0 && <span className="day-card__tips" title={t('tips.collect', { n: jar })}><i className="coin" aria-hidden />{num(jar)}</span>}
        {daily && <span className="day-card__gift" title={`${t('daily.title')} · ${t('daily.streak', { n: daily.streak })}`} data-testid="daily-gift"><span className="ico ico--star" aria-hidden />+{num(daily.amount)}<span className="sr"> {t('daily.streak', { n: daily.streak })}</span></span>}
      </p>
      <button className="mk-make day-card__go" onClick={go} data-testid="day-card-go">
        <span className={`event-dot event-dot--${eco.event}`} aria-hidden />
        {t(`event.${eco.event}` as MessageKey)}
        {next && <span className="day-card__next" aria-hidden><span className={`ico ico--${REQUEST_ICON[next.id]}`} />{num(next.target)}<i className="coin" />+{num(next.reward)}</span>}
      </button>
    </aside>
  );
};
