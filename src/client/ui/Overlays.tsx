import { useEffect, useRef, useState } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import { IconRotate, IconTrash } from './icons';
import { num, t } from '../i18n';
import { ownerColor } from '../render/landColors';
import { onIslandFrame } from '../frame';
import { tr } from '../i18n/rich';
import { useGame } from '../state/store';
import { sound } from '../audio/sound';
import { tipJarSize } from '../../shared/economy/progress';

type Anchor = { tx: number; tz: number; lift: number };

/**
 * Keeps absolutely positioned children glued to points on the island. Each
 * child carries its anchor in data attributes; positions are written straight
 * to the DOM every frame so the camera can move without re-rendering React.
 */
const useAnchored = (declutter = false): React.RefObject<HTMLDivElement | null> => {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const step = (): void => {
      const engine = window.__engine;
      const root = ref.current;
      if (!engine || !root) return;
      const shown: HTMLElement[] = [];
      for (const el of Array.from(root.children) as HTMLElement[]) {
        const pos = engine.screenAtTile(Number(el.dataset.tx), Number(el.dataset.tz), Number(el.dataset.lift));
        if (!pos) {
          el.style.visibility = 'hidden';
          continue;
        }
        el.style.visibility = 'visible';
        el.style.left = `${pos.x}px`;
        el.style.top = `${pos.y}px`;
        shown.push(el);
      }
      if (!declutter) return;
      // Children come in priority order. A tag that would cover one already shown steps out until there is room.
      const kept: DOMRect[] = [];
      for (const el of shown) {
        const box = el.getBoundingClientRect();
        const clash = kept.some(k => box.left < k.right + 4 && k.left < box.right + 4 && box.top < k.bottom + 2 && k.top < box.bottom + 2);
        el.style.visibility = clash ? 'hidden' : 'visible';
        if (!clash) kept.push(box);
      }
    };
    return onIslandFrame(step);
  }, [declutter]);
  return ref;
};

const anchorProps = (a: Anchor): Record<string, number> => ({ 'data-tx': a.tx, 'data-tz': a.tz, 'data-lift': a.lift });

/**
 * Build mode: a name tag over each owner's land, so it is clear whose it is. Tags never pile up: the player's own
 * comes first, then the largest pieces, and a tag that would cover another waits until zooming in makes room.
 * Outside the Land tab they are softer, so they do not compete with what is being built.
 */
export const LandLabels = ({ island, quiet = false, soft = false }: { island: IslandDTO; quiet?: boolean; soft?: boolean }) => {
  const me = useGame((s) => s.viewer?.userId ?? null);
  const ref = useAnchored(true);
  const claims = island.claims ?? [];
  // A player's land may have been bought in several pieces: it gets one label, over its largest piece.
  const mine = claims.filter((c) => c.owner === me).sort((a, b) => b.w * b.d - a.w * a.d)[0];
  const others = new Map<string, (typeof claims)[number]>();
  for (const c of claims) {
    if (c.owner === me) continue;
    const seen = others.get(c.owner);
    if (!seen || c.w * c.d > seen.w * seen.d) others.set(c.owner, c);
  }
  const ranked = [...others.values()].sort((a, b) => b.w * b.d - a.w * a.d);
  // While an object is selected its own controls are what matters: the land labels step aside.
  if (quiet) return null;
  return (
    <div className={'anchors' + (soft ? ' anchors--soft' : '')} ref={ref}>
      {mine && (
        <span className="land-tag is-mine" data-testid="land-tag-mine" {...anchorProps({ tx: mine.x0 + mine.w / 2, tz: mine.y0 + mine.d / 2, lift: 0.5 })}>
          {t('land.tag.mine')}
        </span>
      )}
      {ranked.map((c) => (
        <span key={c.id} className="land-tag" style={{ ['--owner' as string]: ownerColor(c.owner) }} data-testid="land-tag-other" {...anchorProps({ tx: c.x0 + c.w / 2, tz: c.y0 + c.d / 2, lift: 0.5 })}>
          <i aria-hidden />
          u/{c.ownerName}
        </span>
      ))}
    </div>
  );
};

/**
 * Tip jars: a coin over each of the player's shops where guests have left tips. A tap empties the jar into the
 * wallet. A full jar takes no more, so it is worth coming by.
 */
export const TipJars = ({ island }: { island: IslandDTO }) => {
  const tips = useGame((s) => s.tips);
  const places = useGame((s) => s.economy?.places);
  const full = (id: string): boolean => (tips[id] ?? 0) >= tipJarSize(places?.find((p) => p.objectId === id)?.grade);
  const ref = useAnchored();
  const [gains, setGains] = useState<{ id: number; amount: number; tx: number; tz: number; lift: number }[]>([]);
  const seq = useRef(0);
  const jars = island.objects.filter((o) => (tips[o.id] ?? 0) > 0);
  const lift = (o: PlacedObject): number => (window.__engine?.heightOfObject(o.id) ?? 1.6) + 0.35;
  const collect = async (o: PlacedObject): Promise<void> => {
    const at = { tx: o.x, tz: o.z, lift: lift(o) };
    const paid = await useGame.getState().collectTips(o.id);
    if (!paid) {
      sound.play('error');
      return;
    }
    sound.play('coin');
    const id = ++seq.current;
    setGains((all) => [...all.slice(-4), { id, amount: paid, ...at }]);
    window.setTimeout(() => setGains((all) => all.filter((g) => g.id !== id)), 1600);
  };
  return (
    <div className="anchors anchors--top" ref={ref}>
      {jars.map((o) => (
        <button key={o.id} className={`tip-jar${full(o.id) ? ' is-full' : ''}`} onClick={() => void collect(o)} aria-label={t('tips.collect', { n: tips[o.id] })} title={t(full(o.id) ? 'tips.full' : 'tips.collect', { n: tips[o.id] })} data-testid={`tip-jar-${o.id}`} {...anchorProps({ tx: o.x, tz: o.z, lift: lift(o) })}>
          <i className="coin" aria-hidden />
          <b>{num(tips[o.id])}</b>
        </button>
      ))}
      {gains.map((g) => (
        <span key={`gain-${g.id}`} className="tip-gain" data-testid="tip-gain" {...anchorProps(g)}>
          <i className="coin" aria-hidden />+{num(g.amount)}
        </span>
      ))}
    </div>
  );
};

/** Coins leaving (or a free grant) shown right above the place they were spent on. */
export const MoneyPops = () => {
  const pops = useGame((s) => s.moneyPops);
  const ref = useAnchored();
  useEffect(() => {
    if (pops.length === 0) return;
    const id = window.setTimeout(() => useGame.getState().clearMoneyPops(Date.now() - 2400), 2500);
    return () => window.clearTimeout(id);
  }, [pops]);
  return (
    <div className="anchors anchors--top" ref={ref}>
      {pops.map((p) => (
        <span key={p.id} className={`spend${p.amount === 0 ? ' is-free' : ''}`} data-testid="money-pop" {...anchorProps(p)}>
          <b>
            {p.amount === 0 ? (
              t('land.free')
            ) : (
              <>
                <i className="coin" aria-hidden />−{num(p.amount)}
              </>
            )}
          </b>
          <em>{t(`spend.${p.what}`)}</em>
        </span>
      ))}
    </div>
  );
};

/**
 * Build mode: the selected object's controls sit around the object itself.
 * Moving needs no button (drag the object); turning, resizing and removing
 * are one tap each, right next to it. The ring follows the camera and grows
 * with the object on screen.
 */
export const ObjectControls = ({ object, name, min, max }: { object: PlacedObject; name: string; min: number; max: number }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const step = (): void => {
      const engine = window.__engine;
      const el = ref.current;
      if (!engine || !el) return;
      const h = engine.heightOfObject(object.id);
      const base = engine.screenAtTile(object.x, object.z, 0);
      const top = engine.screenAtTile(object.x, object.z, h);
      if (!base || !top) {
        el.style.visibility = 'hidden';
        return;
      }
      el.style.visibility = 'visible';
      el.style.left = `${(base.x + top.x) / 2}px`;
      el.style.top = `${(base.y + top.y) / 2}px`;
      const r = Math.min(190, Math.max(64, Math.hypot(top.x - base.x, top.y - base.y) * 0.5 + 44));
      el.style.setProperty('--r', `${r}px`);
    };
    return onIslandFrame(step);
  }, [object.id, object.x, object.z]);
  const a = useGame.getState();
  return (
    <div className="obj-ctl" ref={ref} data-testid="edit-card">
      <span className="obj-ctl__name">{name}</span>
      <button className="obj-ctl__btn obj-ctl__btn--rotate" onClick={a.rotateSelected} aria-label={t('edit.rotate')} title={t('edit.rotate')} data-testid="obj-rotate">
        <IconRotate />
      </button>
      <button className="obj-ctl__btn obj-ctl__btn--remove" onClick={a.removeSelected} aria-label={t('edit.remove')} title={t('edit.remove')} data-testid="obj-remove">
        <IconTrash />
      </button>
      <button className="obj-ctl__btn obj-ctl__btn--smaller" onClick={() => a.scaleSelected(-0.1)} disabled={object.scale <= min + 0.001} aria-label={t('edit.smaller')} title={t('edit.smaller')} data-testid="obj-smaller">
        −
      </button>
      <button className="obj-ctl__btn obj-ctl__btn--bigger" onClick={() => a.scaleSelected(0.1)} disabled={object.scale >= max - 0.001} aria-label={t('edit.bigger')} title={t('edit.bigger')} data-testid="obj-bigger">
        +
      </button>
    </div>
  );
};

/**
 * "Add a floor", as a round button floating by the viewer's own building (the
 * same place the turn and remove buttons sit while building). It shows the
 * price; one press pays and the building goes up a storey.
 */
export const FloorButton = ({ object, floors, maxFloors, cost, balance }: { object: PlacedObject; floors: number; maxFloors: number; cost: number | null; balance: number }) => {
  const [busy, setBusy] = useState(false);
  const short = cost !== null && cost > balance;
  // A row inside the building's card: it appears when the building is tapped and never sits on top of the island or its name tags.
  return (
    <div className="floor-ctl" data-testid="floor-ctl">
      <span className="floor-ctl__tag" data-testid="floor-tag">
        {t('floor.count', { n: floors, max: maxFloors })}
        {cost !== null && <b>{tr('floor.cost', { n: cost })}</b>}
      </span>
      <button
        className="floor-ctl__btn"
        disabled={cost === null || short || busy}
        title={cost === null ? t('floor.top') : short ? t('floor.short', { n: cost - balance }).replace('{coin}', '') : t('floor.add')}
        onClick={() => {
          setBusy(true);
          void useGame
            .getState()
            .addFloor(object.id)
            .finally(() => setBusy(false));
        }}
        data-testid="floor-add"
      >
        <svg viewBox="0 0 24 24" aria-hidden>
          <path d="M5 20h14v-4H5zM7 15h10v-4H7z" />
          <path d="M12 9.500V3.500M9 6.500h6" fill="none" stroke="currentColor" strokeWidth="2.200" strokeLinecap="round" />
        </svg>
        {t(cost === null ? 'floor.done' : 'floor.add')}
      </button>
      {short && <p className="floor-ctl__note">{tr('floor.short', { n: (cost ?? 0) - balance })}</p>}
    </div>
  );
};
