import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import { BUILTIN_ASSETS, getBuiltinAsset, type AssetCategory } from '../../shared/assets/catalog';
import { Terrain, type TerrainType } from '../../shared/world/terrain';
import { MAX_LOT } from '../../shared/world/editor';
import { num, t } from '../i18n';
import { tr } from '../i18n/rich';
import type { MessageKey } from '../i18n/en';
import { LAND_PRICE, MAX_CLAIM_SIDE, MAX_TILES_PER_PLAYER, freeTilesLeft, newLandIn, tilesOwnedBy } from '../../shared/world/land';
import { STUDIO_QUEUE_MAX, canEditObject, isDirty, pendingCost, useGame } from '../state/store';
import { IconHand, IconRedo, IconRotate, IconUndo } from './icons';
import { ObjectControls } from './Overlays';
import { LandPriceLegend } from './LandPriceLegend';
import { useLandQuote } from './useLandQuote';
import { Studio } from './Studio';

const TERRAINS: { type: TerrainType; key: MessageKey; className: string }[] = [
  { type: Terrain.Grass, key: 'terrain.grass', className: 'sw--grass' },
  { type: Terrain.Dirt, key: 'terrain.dirt', className: 'sw--dirt' },
  { type: Terrain.Sand, key: 'terrain.sand', className: 'sw--sand' },
  { type: Terrain.Stone, key: 'terrain.stone', className: 'sw--stone' },
  { type: Terrain.Road, key: 'terrain.road', className: 'sw--road' },
  { type: Terrain.Sea, key: 'terrain.sea', className: 'sw--sea' },
];

const GROUPS: { key: MessageKey; categories: AssetCategory[] }[] = [
  { key: 'group.buildings', categories: ['building', 'landmark'] },
  { key: 'group.nature', categories: ['nature'] },
  { key: 'group.decor', categories: ['decor', 'infrastructure'] },
];

const ERROR_KEYS: Record<string, MessageKey> = {
  forbidden: 'land.error.forbidden',
  insufficient_funds: 'edit.error.funds',
  conflict: 'edit.error.conflict',
  invalid_edit: 'edit.error.invalid',
  unauthorized: 'edit.error.login',
};

type Tab = 'terrain' | 'objects';
type ObjectGroup = 'owned' | number;

/**
 * Thumbnails for every catalog asset, rendered by the engine from the real
 * models. Rendered a few per frame so opening the editor never stalls.
 */
const useThumbnails = (ids: readonly string[]): Record<string, string> => {
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const key = ids.join(',');
  useEffect(() => {
    if (!ids.length) return;
    let cancelled = false;
    let i = 0;
    const step = (): void => {
      if (cancelled) return;
      const engine = window.__engine;
      if (!engine) {
        requestAnimationFrame(step);
        return;
      }
      const batch: Record<string, string> = {};
      for (let n = 0; n < 4 && i < ids.length; n++, i++) {
        const url = engine.thumbnail(ids[i], 112);
        if (url) batch[ids[i]] = url;
      }
      setThumbs((prev) => ({ ...prev, ...batch }));
      if (i < ids.length) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    return () => {
      cancelled = true;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return thumbs;
};

/** Says, for a few seconds, that unsaved work from before a reload was brought back. */
const DraftRestored = () => {
  const at = useGame(s => s.draftRestoredAt);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!at) return;
    setNow(Date.now());
    const timer = window.setTimeout(() => setNow(Date.now()), 6000);
    return () => clearTimeout(timer);
  }, [at]);
  if (!at || now - at > 5500) return null;
  return <p className="ed-restored" role="status" data-testid="draft-restored">{t('edit.restored')}</p>;
};

/** Why the piece under the cursor cannot go there, and the way out when the player has no land yet. */
const PlaceWhy = ({ noLand }: { noLand: boolean }) => {
  const why = useGame(s => s.placeWhy);
  if (!why) return null;
  const key = (noLand && why === 'not_yours' ? 'edit.why.noLand' : `edit.why.${why}`) as MessageKey;
  return (
    <p className="ed-why" role="status" data-testid="place-why" data-why={why}>
      {t(key)}
      {noLand && why === 'not_yours' && (
        <button onClick={() => useGame.getState().setTool('claim')} data-testid="place-why-claim">{t('edit.why.claim')}</button>
      )}
    </p>
  );
};

/** Build mode: top action bar, tool palette, and actions for the selected object. */
export const Editor = ({ island }: { island: IslandDTO }) => {
  const edit = useGame((s) => s.edit);
  const wallet = useGame((s) => s.wallet);
  const selected = useGame((s) => s.selected);
  const editableSelection = useGame(s => !!s.selected && canEditObject(s, s.selected));
  const places = useGame(s => s.economy?.places);
  const removesShop = useMemo(() => {
    if (!places || !edit || !isDirty(edit) || edit.state.objects === edit.base.objects) return false;
    const remaining = new Set(edit.state.objects.map(object => object.id));
    const removed = new Set(edit.base.objects.filter(object => !remaining.has(object.id)).map(object => object.id));
    return places.some(place => place.licensed && removed.has(place.objectId));
  }, [places, edit]);
  const [browsing, setBrowsing] = useState<{ group: ObjectGroup; pickedId: string | null } | null>(null);
  const pickedId = edit?.assetId ?? null;
  const owned = useGame((s) => s.owned);
  const customAssets = useGame((s) => s.customAssets);
  // A new lot can always be marked: while a design is being made, the order waits in line. Only a full line says no.
  const studioOccupied = useGame(s => s.studioQueue.length >= STUDIO_QUEUE_MAX);
  const ownedAssets = useMemo(() => {
    const byId = new Map(customAssets.map(asset => [asset.id, asset]));
    return [...new Set(owned)].reverse().flatMap(id => byId.get(id) ?? []);
  }, [owned, customAssets]);
  const pickedAsset = pickedId ? getBuiltinAsset(pickedId) : undefined;
  const catalogGroup = pickedAsset ? GROUPS.findIndex(g => g.categories.includes(pickedAsset.category)) : 0;
  // A placement opened from the Studio or market should reveal that design's shelf.
  const pickedGroup = pickedId && ownedAssets.some(asset => asset.id === pickedId) ? 'owned' : Math.max(0, catalogGroup);
  const group = browsing && browsing.pickedId === pickedId ? browsing.group : pickedGroup;
  const assets = group === 'owned' ? ownedAssets :
    [...ownedAssets, ...BUILTIN_ASSETS].filter(asset => GROUPS[group].categories.includes(asset.category));
  const thumbs = useThumbnails(edit?.tool === 'place' ? assets.map(asset => asset.id) : []);
  const shelf = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (group === 'owned' && edit?.tool === 'place') {
      shelf.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [group, pickedId, edit?.tool]);
  const a = useGame.getState();
  const viewerId = useGame((s) => s.viewer?.userId ?? null);
  const quote = useLandQuote(island, viewerId, edit?.tool === 'claim' ? edit.claim : null);
  if (!edit) return null;

  const cost = pendingCost(edit, viewerId);
  const balance = wallet?.balance ?? 0;
  const short = cost > balance;
  const showTab: Tab | null = edit.tool === 'hand' || edit.tool === 'lot' || edit.tool === 'claim' ? null : edit.tool === 'terrain' ? 'terrain' : 'objects';
  const landRules = useGame.getState().landRules;
  const ownedTiles = tilesOwnedBy(island.claims ?? [], viewerId ?? '');
  const freeLeft = freeTilesLeft(island.claims ?? [], viewerId ?? '');
  const rc = edit.claim;
  const values = quote?.state === 'ready' ? quote.tiles?.map(tile => tile.value) : undefined;
  const low = values?.length ? Math.min(...values) : 0;
  const high = values?.length ? Math.max(...values) : 0;
  const blocker = rc ? (island.claims ?? []).find((c) => c.owner !== viewerId && c.x0 < rc.x0 + rc.w && rc.x0 < c.x0 + c.w && c.y0 < rc.y0 + rc.d && rc.y0 < c.y0 + c.d) : undefined;
  // Marked land may run over the player's own: only the new tiles are bought.
  const newTiles = rc ? newLandIn(island.claims ?? [], viewerId ?? '', rc).reduce((n, p) => n + p.w * p.d, 0) : 0;
  const selectedDef = selected ? getBuiltinAsset(selected.assetId) : undefined;
  const reloadLabel = t(isDirty(edit) ? 'edit.reloadDraft' : 'edit.reload');
  const createTile = (
    <button className="ed-asset ed-asset--new" disabled={studioOccupied} onClick={a.openWorkshop} data-testid="asset-create">
      <span className="ed-asset__pic"><span className="ed-plus" aria-hidden /></span>
      <span className="ed-asset__name">{t('edit.createNew')}</span>
      <span className="ed-asset__meta">{t(studioOccupied ? 'edit.studioOccupied' : 'edit.createNewHint')}</span>
    </button>
  );
  let quoteNote: ReactNode;
  switch (quote?.state) {
    case 'loading':
      quoteNote = t('land.pricing');
      break;
    case 'stale':
      quoteNote = <button onClick={() => void a.reloadEdit()}>{reloadLabel}</button>;
      break;
    case 'error':
      quoteNote = <button onClick={quote.retry}>{t('land.retryQuote')}</button>;
      break;
    case 'invalid':
      quoteNote = quote.reason === 'taken' && blocker ? t('land.no.takenBy', { name: blocker.ownerName }) : t(`land.no.${quote.reason ?? 'taken'}` as MessageKey, { max: MAX_CLAIM_SIDE, limit: MAX_TILES_PER_PLAYER, left: Math.max(0, MAX_TILES_PER_PLAYER - ownedTiles) });
      break;
    case 'ready':
      if (quote.price > balance) quoteNote = tr('land.short', { n: quote.price - balance });
      else if (quote.price === 0) quoteNote = tr('land.noteFree', { n: balance });
      else if (rc && newTiles < rc.w * rc.d) quoteNote = t('land.noteOverlap', { own: rc.w * rc.d - newTiles, n: newTiles });
      else if (freeLeft && rc) quoteNote = t('land.notePart', { free: freeLeft, paid: rc.w * rc.d - freeLeft });
      else quoteNote = t('land.note');
  }

  return (
    <div className="editor" data-testid="editor">
      <div className="ed-bar">
        <button className="ed-icon" onClick={a.undo} disabled={edit.past.length === 0} aria-label={t('edit.undo')} title={t('edit.undo')} data-testid="edit-undo">
          <IconUndo />
        </button>
        <button className="ed-icon" onClick={a.redo} disabled={edit.future.length === 0} aria-label={t('edit.redo')} title={t('edit.redo')} data-testid="edit-redo">
          <IconRedo />
        </button>
        <div className={`ed-money${short ? ' is-short' : ''}`} data-testid="edit-money">
          <span className="ed-money__cost" data-testid="edit-cost">
            {cost === 0 ? t('edit.free') : tr('edit.cost', { n: cost })}
          </span>
          <span className="ed-money__wallet">{tr('edit.wallet', { n: balance })}</span>
        </div>
        <button className="ed-text" onClick={a.cancelEdit} data-testid="edit-cancel">
          {t('edit.cancel')}
        </button>
        <button className="ed-save" onClick={() => void a.save()} disabled={edit.saving || short} data-testid="edit-save">
          {edit.saving ? t('edit.saving') : isDirty(edit) ? t('edit.save') : t('edit.done')}
        </button>
      </div>

      {edit.saving && (
        <div className="saving" role="status" data-testid="saving">
          <span className="saving__ring" aria-hidden />
          <strong>{t('edit.savingTitle')}</strong>
          <em>{t('edit.savingNote')}</em>
        </div>
      )}
      {edit.error && (
        <p className="ed-error" role="alert" data-testid="edit-error">
          {t(ERROR_KEYS[edit.error] ?? 'edit.error.generic')}
          {edit.error === 'conflict' && <button onClick={() => void a.reloadEdit()}>{reloadLabel}</button>}
        </p>
      )}

      {editableSelection && selected && selectedDef && edit.tool === 'hand' && <ObjectControls object={selected} name={selectedDef.name} min={selectedDef.scaleRange[0]} max={selectedDef.scaleRange[1]} />}

      {edit.tool === 'lot' && <Studio />}

      <div className={`ed-panel${edit.tool === 'lot' ? ' ed-panel--quiet' : ''}`}>
        <div className="ed-notes">
          <DraftRestored />
          {edit.tool === 'place' && <PlaceWhy noLand={!!landRules && ownedTiles === 0} />}
        </div>
        <div className={`ed-tabs${landRules ? ' ed-tabs--4' : ''}`} role="tablist">
          <button role="tab" aria-selected={edit.tool === 'hand'} className={edit.tool === 'hand' ? 'is-on' : ''} onClick={() => a.setTool('hand')} data-testid="tool-hand">
            <IconHand />
            <span>{t('edit.tool.hand')}</span>
          </button>
          {landRules && (
            <button role="tab" aria-selected={edit.tool === 'claim'} className={edit.tool === 'claim' ? 'is-on' : ''} onClick={() => a.setTool('claim')} data-testid="tool-land">
              <span className="ed-flag" aria-hidden />
              <span>{t('edit.tool.land')}</span>
            </button>
          )}
          <button role="tab" aria-selected={edit.tool === 'terrain'} className={edit.tool === 'terrain' ? 'is-on' : ''} onClick={() => a.setTerrain(edit.terrain)} data-testid="tool-terrain">
            <span className={`sw sw--mini ${TERRAINS.find((x) => x.type === edit.terrain)?.className ?? ''}`} aria-hidden />
            <span>{t('edit.tool.terrain')}</span>
          </button>
          <button
            role="tab"
            aria-selected={edit.tool === 'place' || edit.tool === 'lot'}
            className={edit.tool === 'place' || edit.tool === 'lot' ? 'is-on' : ''}
            onClick={() => {
              const previous = ownedAssets.find(asset => asset.id === pickedId);
              setBrowsing(null);
              a.chooseAsset(previous?.id ?? ownedAssets[0]?.id ?? pickedId ?? 'builtin:tree_round');
            }}
            data-testid="tool-objects"
          >
            <span className="ed-house" aria-hidden />
            <span>{t('edit.tool.objects')}</span>
          </button>
        </div>

        {showTab === 'terrain' && (
          <div className="ed-row">
            <div className="ed-swatches">
              {TERRAINS.map((x) => (
                <button
                  key={x.type}
                  className={`ed-swatch${edit.terrain === x.type ? ' is-on' : ''}`}
                  onClick={() => a.setTerrain(x.type)}
                  title={t(x.key)}
                  data-testid={`terrain-${x.type}`}
                >
                  <span className={`sw ${x.className}`} aria-hidden />
                  <span className="ed-swatch__label">{t(x.key)}</span>
                </button>
              ))}
            </div>
            <div className="ed-brush" aria-label={t('edit.brush')}>
              {[1, 2, 3].map((n) => (
                <button key={n} className={edit.brush === n ? 'is-on' : ''} onClick={() => a.setBrush(n)} title={`${n}×${n}`} data-testid={`brush-${n}`}>
                  <span style={{ width: 6 + n * 5, height: 6 + n * 5 }} />
                </button>
              ))}
            </div>
          </div>
        )}

        {showTab === 'objects' && (
          <>
            <div className={`ed-groups${ownedAssets.length ? ' ed-groups--owned' : ''}`}>
              {ownedAssets.length > 0 && (
                <button className={group === 'owned' ? 'is-on' : ''} aria-pressed={group === 'owned'} onClick={() => setBrowsing({ group: 'owned', pickedId })} data-testid="group-owned">
                  {t('group.owned')}
                </button>
              )}
              {GROUPS.map((g, i) => (
                <button key={g.key} className={group === i ? 'is-on' : ''} aria-pressed={group === i} onClick={() => setBrowsing({ group: i, pickedId })} data-testid={`group-${i}`}>
                  {t(g.key)}
                </button>
              ))}
              <button className="ed-rotate" onClick={a.rotateGhost} title={t('edit.rotateHint')} aria-label={t('edit.rotateHint')} data-testid="ghost-rotate">
                <IconRotate />
                <span>{t('edit.rotate')}</span>
              </button>
            </div>
            <div className={group === 'owned' ? 'ed-palette--owned' : undefined}>
              <div className="ed-assets" key={group} ref={shelf}>
                {group !== 'owned' && createTile}
                {assets.map((x) => (
                  <button key={x.id} className={`ed-asset${edit.assetId === x.id && !edit.movingId ? ' is-on' : ''}${x.creatorId ? ' is-custom' : ''}`}
                    aria-pressed={edit.assetId === x.id && !edit.movingId} title={x.name} onClick={() => {
                      setBrowsing({ group, pickedId: x.id });
                      a.chooseAsset(x.id);
                    }} data-testid={`asset-${x.id}`}>
                    <span className="ed-asset__pic">{thumbs[x.id] && <img src={thumbs[x.id]} alt="" draggable={false} data-testid={`thumb-${x.id}`} />}</span>
                    <span className="ed-asset__name">{x.name}</span>
                    <span className="ed-asset__meta">
                      {x.footprint[0]}×{x.footprint[1]} ·{' '}
                      {x.cost === 0 || x.creatorId === viewerId ? (
                        t('card.free')
                      ) : (
                        <>
                          <i className="coin coin--text" aria-hidden />
                          {num(x.cost)}
                        </>
                      )}
                    </span>
                  </button>
                ))}
              </div>
              {group === 'owned' && createTile}
            </div>
            {group === 'owned' && pickedGroup === 'owned' && !edit.movingId && (
              <p className="ed-hint ed-owned-hint">{t('edit.placeOwnedHint')}</p>
            )}
          </>
        )}

        {edit.tool === 'claim' && (
          <div className="ed-land" data-testid="land-panel">
            <LandPriceLegend postId={island.id} revision={island.revision} viewer={viewerId} />
            {!quote ? (
              <p className="ed-hint">
                {tr(freeLeft > 0 ? 'land.hintFirst' : 'land.hint', { price: LAND_PRICE, max: MAX_CLAIM_SIDE, free: freeLeft })}
                <br />
                <b data-testid="land-owned">{t('land.owned', { n: ownedTiles, limit: MAX_TILES_PER_PLAYER })}</b>
              </p>
            ) : (
              <>
                <div className="ed-land__quote">
                  <strong data-testid="land-size">
                    {edit.claim?.w} × {edit.claim?.d}
                  </strong>
                  <span data-testid="land-price">
                    {quote.state === 'ready' && quote.price === 0 ? (
                      <em className="ed-land__free">{t('land.free')}</em>
                    ) : (
                      <>
                        {quote.state === 'ready' ? <><i className="coin" aria-hidden />{num(quote.price)}</> : '—'}
                      </>
                    )}
                  </span>
                </div>
                <button className="ed-save ed-land__buy" disabled={quote.state !== 'ready' || quote.price > balance || edit.saving} onClick={async () => {
                  if (quote.state !== 'ready') return;
                  await a.buyLand(quote.price);
                  if (useGame.getState().edit?.error === 'conflict') quote.retry();
                }} data-testid="land-buy">
                  {quote.state === 'ready' && quote.price > 0 ? tr('land.buyFor', { n: quote.price }) : t('land.buy')}
                </button>
                {quote.state === 'ready' && rc && quote.tiles?.length > 0 && (
                  <details className="ed-land__values">
                    <summary>{t(low === high ? 'land.tileValue' : 'land.tileValues', { low, high })}</summary>
                    <div className="ed-land__scroll">
                      <div className="ed-land__grid" style={{ gridTemplateColumns: `repeat(${rc.w}, minmax(48px, 1fr))` }}>
                        {quote.tiles.map((tile, i) => <span key={i} className={`ed-land__tile is-${tile.status}`}>
                          {num(tile.value)}{tile.status !== 'paid' && <small>{t(tile.status === 'owned' ? 'land.tileOwned' : 'land.free')}</small>}
                        </span>)}
                      </div>
                    </div>
                  </details>
                )}
                <p className="ed-land__note" data-testid="land-note">
                  {quoteNote}
                </p>
              </>
            )}
          </div>
        )}
        {removesShop ? <p className="ed-hint" role="status">{t('edit.hint.removeShop')}</p> :
          edit.tool === 'hand' && <p className="ed-hint">{t(isDirty(edit) && !selected ? 'edit.hint.saveChanges' : 'edit.hint.hand')}</p>}
        {edit.tool === 'lot' && <p className="ed-hint">{t(landRules ? 'studio.pickHintLand' : 'studio.pickHint', { max: MAX_LOT })}</p>}
      </div>
    </div>
  );
};
