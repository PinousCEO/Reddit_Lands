import { useEffect, useId, useRef, useState } from 'react';
import type { AssetDef } from '../../shared/assets/catalog';
import { t } from '../i18n';
import { useGame } from '../state/store';
import { IconX } from './icons';
import { assetDescription, islandEffect } from './assetDescription';

type ModelViewerProps = {
  asset: AssetDef;
  onClose: () => void;
  onPlace?: () => void;
  chooseOtherSpot?: () => void;
  placementDisabled?: boolean;
  siteUnavailable?: boolean;
};

export function ModelViewer({ asset, onClose, onPlace, chooseOtherSpot, placementDisabled, siteUnavailable }: ModelViewerProps) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const turn = useRef<(angle: number) => void>(() => {});
  const [failed, setFailed] = useState(false);
  const madeByViewer = useGame(s => !!asset.creatorId && asset.creatorId === s.viewer?.userId);
  const description = assetDescription(asset);
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    let stopped = false;
    let dispose: (() => void) | undefined;
    void import('../render/objects/marketViewer').then(({ mountModel }) => {
      if (!stopped && stage.current) dispose = mountModel(stage.current, asset.id, turn);
    }).catch(() => { if (!stopped) setFailed(true); });
    return () => { stopped = true; dispose?.(); modal.close(); };
  }, [asset.id]);
  return <dialog className="model-viewer" ref={dialog} aria-labelledby={titleId} data-craft-preview={onPlace ? true : undefined}
    onCancel={onClose} onClick={e => { e.stopPropagation(); if (e.target === dialog.current) onClose(); }}
    onKeyDown={e => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        turn.current(e.key === 'ArrowRight' ? Math.PI / 6 : -Math.PI / 6);
      }
    }}>
    <div className="model-panel">
      <header><h3 id={titleId}>{asset.name}</h3><button type="button" aria-label={t('card.close')} onClick={onClose}><IconX /></button></header>
      <div className="model-stage" ref={stage} />
      <footer>
        <button aria-label={t('market.turnLeft')} disabled={failed} onClick={() => turn.current(-Math.PI / 6)}>↶</button>
        <span role="status">{t(failed ? 'market.previewError' : 'market.dragModel')}</span>
        <button aria-label={t('market.turnRight')} disabled={failed} onClick={() => turn.current(Math.PI / 6)}>↷</button>
      </footer>
      <section className="model-description" aria-label={t('design.about')}>
        {description && <p>{description}</p>}
        {!asset.hidden && <p>{islandEffect(asset)}</p>}
        {madeByViewer && asset.visualReview && !asset.hidden && <p>{t('studio.reviewed')}</p>}
        <small>{madeByViewer
          ? <>{asset.footprint[0]} × {asset.footprint[1]} · {t('studio.freeToPlace')}</>
          : t('design.placement', { w: asset.footprint[0], d: asset.footprint[1], cost: asset.cost })}</small>
      </section>
      {onPlace && <div className="craft-placement">
        {siteUnavailable ? <p role="alert">{t('craft.siteUnavailable')}</p> :
          <button type="button" className="craft-place" data-testid="studio-delivery-place"
            disabled={placementDisabled} onClick={onPlace}>{t(chooseOtherSpot ? 'craft.placeHere' : 'market.placeNow')}</button>}
        {chooseOtherSpot && <button type="button" className="craft-relocate" data-testid="studio-delivery-relocate"
          disabled={placementDisabled} onClick={chooseOtherSpot}>{t('studio.chooseSpot')}</button>}
      </div>}
    </div>
  </dialog>;
}
