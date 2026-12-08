import { IslandDesignOffer } from './IslandDesignOffer';
import { FishIcon } from './Fishing';
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import type { ObjectReach } from './objectReach';
import type { PlacedObject } from '../../shared/world/islandGenerator';
import { businessOwnerId, canOperateBusiness, ownerAt } from '../../shared/world/land';
import { onIslandFrame } from '../frame';
import { num, t } from '../i18n';
import type { MessageKey } from '../i18n/en';
import { canEditObject, useGame } from '../state/store';
import { IconPerson, IconBook, IconCoin, IconFloors, IconInfo, IconMail, IconRotate, IconTag, IconTrash } from './icons';

type Action = {
  id: string; testId?: string; label: string; icon: ReactNode; onClick: () => void; disabled?: boolean; on?: boolean;
  /** Where it sits: the two at the top, the ring below them, or the two small size buttons underneath. */
  slot: 'top-left' | 'top-right' | 'ring' | 'smaller' | 'bigger';
  /** Each kind of action has its own colour, so they can be told apart at a glance. */
  tone: 'up' | 'info' | 'money' | 'turn' | 'sale' | 'book' | 'mail' | 'staff' | 'size' | 'remove';
  /** A red dot: something is waiting here (a letter, somebody asking to buy). */
  dot?: number; tag?: ReactNode; tagId?: string;
};

/**
 * Everything that can be done with the tapped object, as round buttons around the object itself. Raising a floor
 * and Info sit on top; prices, turning, the plot's sale, the guestbook and the mail go round below; the two small
 * size buttons sit underneath. Moving needs no button: the object is dragged. No panel opens by itself.
 */
/** A framed print on an easel: the photo frame's own action. */
const IconPhoto = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
    <rect x="4" y="3.5" width="16" height="12" rx="1.2" />
    <path d="M6.5 13.5l3.6-4 2.6 2.7 2-2 2.8 3.3" />
    <circle cx="15.5" cy="7.3" r="1.2" fill="currentColor" stroke="none" />
    <path d="M8 15.5 6 21M16 15.5l2 5.5M12 15.5V20" strokeLinecap="round" />
  </svg>
);

export const ObjectActions = ({ island, object, reach, onBuildingSale, onRegulars, onFish, onPhoto }: { island: IslandDTO; object: PlacedObject; reach: ObjectReach | null; onBuildingSale: () => void; onRegulars: () => void; onFish?: () => void; onPhoto?: () => void }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const me = useGame((s) => s.viewer?.userId ?? null);
  const mine = useGame(s => canEditObject(s, object));
  const place = useGame((s) => s.economy?.places.find((p) => p.objectId === object.id));
  const balance = useGame((s) => s.wallet?.balance ?? 0);
  const quick = useGame((s) => s.quick);
  const quickError = useGame((s) => s.quickError);
  const infoOpen = useGame((s) => s.infoOpen);
  const unread = useGame((s) => s.mailUnread);
  const busyFloor = useGame((s) => s.bankBusy);
  const def = getBuiltinAsset(object.assetId);
  const land = ownerAt(island.claims ?? [], object.x, object.z);

  const actions: Action[] = [];
  const a = useGame.getState();
  if (def) {
    if(onFish) actions.push({ id:'fish',slot:'ring',tone:'book',label:'Go fishing',icon:<FishIcon/>,tag:'Fish',testId:'pier-fish',onClick:onFish });
    if (onPhoto) actions.push({ id: 'photo', slot: 'ring', tone: 'book', label: t('frame.choose'), icon: <IconPhoto />, tag: t('frame.choose'), testId: 'frame-photo', onClick: onPhoto });
    const owner = businessOwnerId(object, place?.operatorId, island.claims ?? []);
    const canManage = !!place && canOperateBusiness(object, owner, me);
    const runs = canManage && place.licensed;
    const [min, max] = def.scaleRange;
    const business = !def.community && (def.category === 'building' || def.category === 'landmark');
    if (runs && place.maxFloors > 1) {
      const cost = place.nextFloorCost;
      const short = cost !== null && cost > balance;
      actions.push({
        id: 'floor', slot: 'top-right', tone: 'up', testId: 'floor-add', label: cost === null ? t('floor.top') : short ? t('floor.short', { n: cost - balance }).replace('{coin}', '') : t('floor.add'),
        icon: <IconFloors />, disabled: cost === null || short || busyFloor, onClick: () => void a.addFloor(object.id), tagId: 'floor-tag',
        tag: <>{t('floor.count', { n: place.floors, max: place.maxFloors })}{cost !== null && <b><i className="coin coin--text" aria-hidden />{num(cost)}</b>}</>,
      });
    }
    actions.push({ id: 'info', slot: 'top-left', tone: 'info', label: t('act.info'), icon: <IconInfo />, onClick: a.toggleInfo, on: infoOpen });
    if (business && place && canManage) {
      const ticket = place.offers.find(offer => offer.mode === 'admission');
      const first = ticket ?? place.offers[0];
      const label = t(runs ? (ticket ? 'act.tickets' : 'act.prices') : 'act.open');
      actions.push({
        id: runs ? 'prices' : 'open', slot: 'ring', tone: 'money',
        testId: 'open-business', label,
        icon: <IconCoin />, onClick: () => a.openBusiness(object.id), tagId: 'act-selling',
        tag: first ? <>{label}<b>{first.price === 0 ? t('biz.freeEntry') : <><i className="coin coin--text" aria-hidden />{num(first.price)}</>}</b></> : label,
      });
    }
    if (place?.licensed || place?.coastalBusiness === 'pier') actions.push({ id: 'regulars', slot: 'ring', tone: 'book', label: t('regular.title'), icon: <IconBook />, onClick: onRegulars });
    if (runs) actions.push({
      id: 'staff', slot: 'ring', tone: 'staff', testId: 'open-staff', label: t('grow.team'), icon: <IconPerson />, onClick: () => a.openBusiness(object.id), tagId: 'act-staff-tag',
      tag: <>{t('grow.team')}<b>{place.staff}</b></>,
    });
    if (mine) actions.push({ id: 'rotate', slot: 'ring', tone: 'turn', label: t('edit.rotate'), icon: <IconRotate />, disabled: quick, onClick: () => void a.quickChange(object.id, 'rotate') });
    const localMail = unread.filter(m => m.postId === island.id);
    const asking = localMail.filter((m) => land && m.claimId === land.id).length;
    if (def.category === 'building' || def.category === 'landmark') {
      if (me && owner === me && island.rental?.objectId !== object.id) actions.push({
        id: 'sale', slot: 'ring', tone: 'sale', label: t('sale.sellBuilding'), icon: <IconTag />, onClick: onBuildingSale, tagId: 'act-sale-tag',
        tag: object.sale ? <>{t('act.forSale')}<b><i className="coin coin--text" aria-hidden />{num(object.sale.price)}</b></> : t('sale.sellBuilding'),
      });
    } else if (land && (land.owner === me || land.askingPrice !== undefined)) {
      actions.push({
        id: 'sale', slot: 'ring', tone: 'sale', label: t('act.sale'), icon: <IconTag />, dot: land.owner === me ? asking : 0, onClick: () => (land.owner === me ? a.openMarket('land') : a.openDistrict({ claimId: land.id })), tagId: 'act-sale-tag',
        tag: land.askingPrice !== undefined ? <>{t('act.forSale')}<b><i className="coin coin--text" aria-hidden />{num(land.askingPrice)}</b></> : t('act.notForSale'),
      });
    }
    // The board of whoever answers for this place: an independently run shop has its own, otherwise the land's.
    const ownBoard = (def.category === 'building' || def.category === 'landmark') && typeof owner === 'string' && owner !== land?.owner;
    if (ownBoard) actions.push({ id: 'book', slot: 'ring', tone: 'book', testId: 'shop-district-open', label: t('act.guestbook'), icon: <IconBook />, onClick: () => a.openDistrict({ objectId: object.id }) });
    else if (land) actions.push({ id: 'book', slot: 'ring', tone: 'book', testId: 'district-open', label: t('act.guestbook'), icon: <IconBook />, onClick: () => a.openDistrict({ claimId: land.id }) });
    const mailHere = localMail.filter((m) => m.objectId === object.id || (land && m.claimId === land.id)).length;
    if (me !== null && ((ownBoard && owner === me) || (!ownBoard && land?.owner === me))) {
      actions.push({ id: 'mail', slot: 'ring', tone: 'mail', label: t('act.mail'), icon: <IconMail />, dot: mailHere, onClick: () => a.openMailbox() });
    }
    if (mine) {
      actions.push({ id: 'remove', slot: 'ring', tone: 'remove', label: t('edit.remove'), icon: <IconTrash />, disabled: quick, onClick: a.removeSelected });
      actions.push({ id: 'smaller', slot: 'smaller', tone: 'size', label: t('edit.smaller'), icon: <b className="act__sign">−</b>, disabled: quick || object.scale <= min + 0.001, onClick: () => void a.quickChange(object.id, 'smaller') });
      actions.push({ id: 'bigger', slot: 'bigger', tone: 'size', label: t('edit.bigger'), icon: <b className="act__sign">+</b>, disabled: quick || object.scale >= max - 0.001, onClick: () => void a.quickChange(object.id, 'bigger') });
    }
  }
  const ring = actions.filter((x) => x.slot === 'ring');
  const hasFloor = actions.some((x) => x.slot === 'top-right');

  useEffect(() => {
    const step = (): void => {
      const engine = window.__engine;
      const el = ref.current;
      if (!engine || !el) return;
      const bounds = engine.screenBoundsOf(object.id);
      if (!bounds) {
        el.style.visibility = 'hidden';
        return;
      }
      el.style.visibility = 'visible';
      const x = bounds.x + bounds.width / 2;
      const y = bounds.y + bounds.height / 2;
      // The ring is drawn at the interface's scale (see --ui): its radius is given in the ring's own, unscaled pixels.
      const ui = Number(document.documentElement.style.getPropertyValue('--ui')) || 1;
      const r = Math.max(50, ring.length * 17, Math.max(bounds.width, bounds.height) / 2 + 34);
      const width = window.innerWidth;
      const height = window.innerHeight;
      // Keep the ring centred on the mesh. At an edge, attach a compact menu to its visible side.
      const compact = x - r < 58 * ui || x + r > width - 58 * ui || y - r < 100 * ui || y + r > height - (mine ? 172 : 100) * ui;
      el.classList.toggle('act--compact', compact);
      let left = x;
      let top = y;
      if (compact) {
        const above = y > height / 2;
        const visibleX = Math.max(0, Math.min(width, x));
        left = Math.max(6, Math.min(width - el.offsetWidth - 6, visibleX - el.offsetWidth / 2));
        const edge = above ? bounds.top - 9 : bounds.bottom + 9;
        top = Math.max(6, Math.min(height - el.offsetHeight - 6, above ? edge - el.offsetHeight : edge));
        el.style.setProperty('--pin', `${Math.max(8, Math.min(el.offsetWidth - 8, visibleX - left))}px`);
        el.dataset.side = above ? 'above' : 'below';
      }
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      const k = compact ? 1 : ui;
      el.style.setProperty('--target-x', `${(bounds.x - left - 2) / k}px`);
      el.style.setProperty('--target-y', `${(bounds.y - top - 2) / k}px`);
      el.style.setProperty('--target-w', `${(bounds.width + 4) / k}px`);
      el.style.setProperty('--target-h', `${(bounds.height + 4) / k}px`);
      el.style.setProperty('--r', `${r / k}px`);
    };
    return onIslandFrame(step);
  }, [object.id, ring.length, mine]);

  if (!def) return null;
  const renderAction = (act: Action, i: number) => {
    // Floor and Info on top, either side of the name; the rest spread round the sides and the bottom;
    // the two size buttons small, underneath.
    const at = ring.indexOf(act);
    const deg = act.slot === 'top-right' ? -58 : act.slot === 'top-left' ? (hasFloor ? -122 : -90) : ring.length === 1 ? 90 : -12 + ((at + 0.5) * 204) / ring.length;
    const angle = (deg * Math.PI) / 180;
    const small = act.slot === 'smaller' || act.slot === 'bigger';
    const style = small
      ? { left: act.slot === 'smaller' ? '-24px' : '24px', top: 'calc(var(--r) + 74px)', animationDelay: `${i * 28}ms` }
      : { left: `calc(var(--r) * ${Math.cos(angle).toFixed(4)})`, top: `calc(var(--r) * ${Math.sin(angle).toFixed(4)})`, animationDelay: `${i * 28}ms` };
    return (
      <span key={act.id} className={`act__slot${small ? ' act__slot--small' : ''}`} style={style}>
        <button className={`act__btn act__btn--${act.tone}${act.on ? ' is-on' : ''}`} onClick={act.onClick} disabled={act.disabled} aria-label={act.label} title={act.label} data-testid={act.testId ?? `act-${act.id}`}>
          {act.icon}
          {act.dot ? <i className="act__dot" data-testid={`act-${act.id}-dot`}>{act.dot}</i> : null}
        </button>
        {!small && <small data-testid={act.tagId}>{act.tag ?? act.label}</small>}
      </span>
    );
  };
  return (
    <div className="act" ref={ref} data-testid="object-actions" style={{ '--cols': Math.min(4, actions.length - (mine ? 2 : 0)) } as CSSProperties}>
      <span className="act__name" data-testid="act-name">
        <b>{def.name}</b>
        {!infoOpen && def.creatorId && !def.hidden && <IslandDesignOffer compact key={object.id} assetId={def.id} />}
        {place?.label && place.label !== def.name && <i>{place.label}</i>}
        {reach && (
          <span className="act__reach" data-testid="reach-label">
            {reach.title}{reach.summary && ` · ${reach.summary}`}
          </span>
        )}
        {quickError && <em role="alert">{t((`edit.error.${quickError === 'invalid_edit' ? 'invalid' : quickError === 'insufficient_funds' ? 'funds' : quickError}`) as MessageKey)}</em>}
      </span>
      {mine && <span className="act__drag" data-testid="act-drag-hint">{t('act.dragHint')}</span>}
      <span className="act__main">{actions.filter(act => act.tone !== 'size').map(renderAction)}</span>
      {mine && <span className="act__sizes">{actions.filter(act => act.tone === 'size').map(renderAction)}</span>}
    </div>
  );
};

/** A letter over every place a conversation with something unread is about; a tap opens the mailbox. */
export const MailFlags = ({ island }: { island: IslandDTO }) => {
  const unread = useGame((s) => s.mailUnread);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const step = (): void => {
      const engine = window.__engine;
      const root = ref.current;
      if (!engine || !root) return;
      for (const el of Array.from(root.children) as HTMLElement[]) {
        const id = el.dataset.object ?? '';
        const lift = id ? engine.heightOfObject(id) + 1.1 : 1.2;
        const pos = engine.screenAtTile(Number(el.dataset.tx), Number(el.dataset.tz), lift);
        el.style.visibility = pos ? 'visible' : 'hidden';
        if (pos) {
          el.style.left = `${pos.x}px`;
          el.style.top = `${pos.y}px`;
        }
      }
    };
    return onIslandFrame(step);
  }, []);
  // One flag per place, however many conversations are waiting there.
  const spots = new Map<string, { tx: number; tz: number; object?: string; count: number }>();
  for (const thread of unread) {
    if (thread.postId !== island.id) continue;
    const object = thread.objectId ? island.objects.find((o) => o.id === thread.objectId) : undefined;
    const claim = thread.claimId ? (island.claims ?? []).find((c) => c.id === thread.claimId) : undefined;
    const key = object ? `o:${object.id}` : claim ? `c:${claim.id}` : null;
    if (!key) continue;
    const spot = spots.get(key) ?? (object ? { tx: object.x, tz: object.z, object: object.id, count: 0 } : { tx: claim!.x0 + claim!.w / 2, tz: claim!.y0 + claim!.d / 2, count: 0 });
    spot.count++;
    spots.set(key, spot);
  }
  return (
    <div className="anchors" ref={ref}>
      {[...spots.entries()].map(([key, s]) => (
        <button key={key} className="mail-flag" data-tx={s.tx} data-tz={s.tz} data-object={s.object ?? ''} onClick={() => useGame.getState().openMailbox()} title={t('act.mail')} aria-label={t('mail.flag', { n: s.count })} data-testid="mail-flag">
          <IconMail />
          <b>{s.count}</b>
        </button>
      ))}
    </div>
  );
};
