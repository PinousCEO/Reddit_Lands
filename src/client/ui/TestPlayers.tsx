import { useState } from 'react';
import { t } from '../i18n';
import { setTestPlayerSlot, testPlayerSlot } from '../platform/platform';
import { useGame } from '../state/store';

/**
 * Lets a moderator of a test community play as a second or third player in this tab.
 * Rendered only when the server offers it; ordinary players never see it.
 */
export const TestPlayers = () => {
  const testers = useGame((s) => s.viewer?.testPlayers);
  const [failed, setFailed] = useState(false);
  if (!testers) return null;
  const choose = (slot: number): void => {
    if ((testers.active ?? 0) === slot && testPlayerSlot() === slot) return;
    if (!setTestPlayerSlot(slot)) { setFailed(true); return; }
    // Everything on screen belongs to the previous player: start over as the new one.
    window.location.reload();
  };
  return (
    <div className="testers" title={t('test.hint')} data-testid="test-players">
      {(failed || testPlayerSlot() !== (testers.active ?? 0)) && <small className="testers__error" role="alert">{t('test.switchFailed')}</small>}
      <span>{t('test.label')}</span>
      <button className={testers.active === null ? 'is-on' : ''} onClick={() => choose(0)} data-testid="test-player-0">{t('test.you')}</button>
      {testers.slots.map((slot) => (
        <button key={slot} className={testers.active === slot ? 'is-on' : ''} onClick={() => choose(slot)} data-testid={`test-player-${slot}`}>
          {t('test.player', { n: slot })}
        </button>
      ))}
    </div>
  );
};
