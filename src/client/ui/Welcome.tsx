import { PolicyLinks } from './PolicyLinks';
import { useEffect, useRef, useState } from 'react';
import { FREE_TILES } from '../../shared/world/land';
import cafe from '../art/stall-cafe.webp';
import well from '../art/stall-well.webp';
import { t } from '../i18n';
import { useGame } from '../state/store';
import { IconBook, IconGrid, IconHammer, IconHand, IconShop } from './icons';
import './welcome.css';

const steps = [
  { scene: 'claim', title: 'welcome.claim.title', body: 'welcome.claim.body', icon: IconGrid, tool: 'edit.tool.land' },
  { scene: 'build', title: 'welcome.build.title', body: 'welcome.build.body', icon: IconHammer, tool: 'edit.tool.objects' },
  { scene: 'shop', title: 'welcome.shop.title', body: 'welcome.shop.body', icon: IconShop, tool: 'act.prices' },
] as const;

type Step = typeof steps[number];

function Demonstration({ step }: { step: Step }) {
  const ToolIcon = step.icon;
  return (
    <div className={`field-scene field-scene--${step.scene}`} aria-hidden="true">
      <div className="field-scene__model">
        <div className="field-scene__shore" />
        <div className="field-scene__ground">
          <i className="field-scene__plot" />
        </div>
        <img className="field-scene__well" src={well} draggable={false} alt="" />
        {step.scene === 'claim' ? (
          <>
            <i className="field-scene__flag" />
            <span className="field-scene__cursor"><IconHand /></span>
          </>
        ) : <img className="field-scene__cafe" src={cafe} draggable={false} alt="" />}
        {step.scene === 'shop' && <>
          <span className="field-scene__visitor"><i /></span>
          <i className="field-scene__sale coin" />
        </>}
      </div>
      <span className="field-scene__tool"><ToolIcon />{t(step.tool)}</span>
    </div>
  );
}

export function Welcome() {
  const [index, setIndex] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const dismiss = useGame(s => s.dismissTutorial);
  const step = steps[index];
  const last = index === steps.length - 1;

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => { headingRef.current?.focus({ preventScroll: true }); }, [index]);

  return (
    <dialog className="field-guide" ref={dialogRef} data-testid="welcome" data-step={index + 1}
      aria-labelledby="field-guide-name" onKeyDown={e => e.stopPropagation()}
      onCancel={e => { e.preventDefault(); dismiss(); }}>
      <div className="field-guide__head">
        <span id="field-guide-name"><IconBook />{t('welcome.title')}</span>
        <button className="field-guide__skip" onClick={dismiss} data-testid="welcome-skip">{t('welcome.skip')}</button>
      </div>
      <Demonstration key={step.scene} step={step} />
      <div className="field-guide__body">
        <h2 id="field-guide-step" ref={headingRef} tabIndex={-1} aria-describedby="field-guide-progress field-guide-description">{t(step.title)}</h2>
        <p id="field-guide-description">{t(step.body, { n: FREE_TILES })}</p>
        {last && <PolicyLinks />}
      </div>
      <footer className="field-guide__footer">
        <span id="field-guide-progress">{t('welcome.progress', { n: index + 1, total: steps.length })}</span>
        {index > 0 && <button onClick={() => setIndex(index - 1)} data-testid="welcome-back">{t('welcome.back')}</button>}
        <button className="field-guide__next" onClick={last ? dismiss : () => setIndex(index + 1)} data-testid={last ? 'welcome-go' : 'welcome-next'}>
          {t(last ? 'welcome.finish' : 'welcome.next')}<span aria-hidden="true">›</span>
        </button>
      </footer>
    </dialog>
  );
}
