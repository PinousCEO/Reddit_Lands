import { useState } from 'react';
import { t } from '../i18n';
import { openLink } from '../platform/platform';
import { useGame } from '../state/store';
import './shareDay.css';

/**
 * The player's day as a note in the island post's comments. One tap: the server writes it from the island's books
 * and posts it under the island bulletin, once an island day. Afterwards the card shows what was posted and
 * leads to the comment.
 */
export function ShareDay() {
  const note = useGame(s => s.note);
  const lines = useGame(s => s.noteLines);
  const busy = useGame(s => s.noteBusy);
  const [error, setError] = useState<string | null>(null);
  if (!note || (!note.canShare && !note.shared)) return null;
  const share = async (): Promise<void> => {
    setError(null);
    setError(await useGame.getState().shareDay());
  };
  return (
    <section className={`share-day${note.shared ? ' is-shared' : ''}`} data-testid="share-day" data-shared={note.shared}>
      <span className="share-day__icon" aria-hidden>
        <svg viewBox="0 0 24 24"><path d="M4 5.500h16a1.500 1.500 0 0 1 1.500 1.500v9a1.500 1.500 0 0 1-1.500 1.500h-7.200L8 21v-3.500H4A1.500 1.500 0 0 1 2.500 16V7A1.500 1.500 0 0 1 4 5.500z" /></svg>
      </span>
      <div className="share-day__text">
        <b>{t(note.shared ? 'share.done' : 'share.title')}</b>
        {note.shared && lines?.length
          ? <ul data-testid="share-day-lines">{lines.map(line => <li key={line}>{line}</li>)}</ul>
          : <em>{t(note.shared ? 'share.again' : 'share.lead')}</em>}
        {note.shared && note.mock && <em className="share-day__mock" data-testid="share-day-mock">{t('share.mock')}</em>}
        {error && <em className="share-day__error" role="alert">{error}</em>}
      </div>
      {note.shared
        ? note.url && <button className="share-day__go share-day__go--view" onClick={() => openLink(note.url!)} data-testid="share-day-view">{t('share.view')}</button>
        : <button className="mk-make share-day__go" disabled={busy} onClick={() => void share()} data-testid="share-day-go">{t(busy ? 'share.busy' : 'share.go')}</button>}
    </section>
  );
}
