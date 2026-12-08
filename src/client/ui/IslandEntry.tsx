import { lazy, Suspense, useCallback, useEffect, useState, type ComponentType } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import { t } from '../i18n';
import './islandEntry.css';

const IslandCanvas = lazy(() => import('./IslandCanvas').then(m => ({ default: m.IslandCanvas })));

export const IslandEntry = ({ island, hud: Hud }: { island: IslandDTO | null; hud: ComponentType<{ island: IslandDTO }> }) => {
  const [graphicsFailed, setGraphicsFailed] = useState(false);
  const graphicsError = useCallback(() => { setSceneReady(false); setGraphicsFailed(true); }, []);
  const [sceneReady, setSceneReady] = useState(false);
  const [finished, setFinished] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const ready = useCallback(() => setSceneReady(true), []);
  const finish = useCallback(() => setFinished(true), []);
  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const respectMotion = () => { if (motion.matches) finish(); };
    motion.addEventListener('change', respectMotion);
    return () => motion.removeEventListener('change', respectMotion);
  }, [finish]);
  if (graphicsFailed) return <div className="island-arrival graphics-recovery" role="alert">
    <h2>{t('entry.graphicsTitle')}</h2><p>{t('entry.graphicsHelp')}</p>
    <button className="mk-make" onClick={() => setGraphicsFailed(false)}>{t('app.retry')}</button>
  </div>;
  return <>
    {island && <Suspense fallback={null}><IslandCanvas island={island} interactive onReady={ready} onGraphicsError={graphicsError} onFlyover={finished ? undefined : finish} /></Suspense>}
    {finished && sceneReady && island ? <Hud island={island} /> : finished ?
      <div className="island-arrival" role="status"><p className="splash__message">{t('app.loading')}</p></div> :
      <div className="voyage" data-testid="island-entry" data-ready={sceneReady}>
        <div className="voyage__destination" role="status">{sceneReady && island ? island.name : t('app.loading')}</div>
        <button className="voyage__skip" onClick={finish}>{t('welcome.skip')}</button>
      </div>}
  </>;
};
