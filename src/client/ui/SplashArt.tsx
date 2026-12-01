import { useState } from 'react';
import harbor from '../art/paper-cove.webp';
import portraitHarbor from '../art/paper-cove-portrait.webp';
import { CoveMotion } from './CoveMotion';
import './splash.css';

export const SplashArt = () => {
  const [ready, setReady] = useState(false);
  return <div className="splash-scene" aria-hidden="true" data-testid="splash-art" data-art-ready={ready}>
    <div className="splash-scene__camera">
      <picture>
        <source media="(max-aspect-ratio: 1/1)" srcSet={portraitHarbor} />
        <img className="splash-scene__image" src={harbor} alt="" fetchPriority="high" draggable={false} onLoad={() => setReady(true)} />
      </picture>
      <CoveMotion />
      <span className="splash-scene__canopy" />
    </div>
  </div>;
};
