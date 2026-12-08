import { useEffect, useRef, useState } from 'react';
import { onIslandFrame } from '../frame';
import type { Character } from '../render/kit/chibiKit';
import type { PlaceDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { crownLine, visitLine } from '../../shared/economy/chatter';
import { dayOf, sliceOf } from '../../shared/economy/sim';
import { num, t } from '../i18n';
import type { MessageKey } from '../i18n/en';
import { tr } from '../i18n/rich';
import { useGame } from '../state/store';
import { IconX } from './icons';
import { ShareDay } from './ShareDay';
import { Thumb } from './Market';

const signed = (n: number): string => (n > 0 ? `+${num(n)}` : num(n));

const tradingPlace = (p: PlaceDTO) => p.licensed || !!p.coastalBusiness;

const Row = ({ p, mine, assetId }: { p: PlaceDTO; mine: boolean; assetId?: string }) => (
  <button
    className={`lg-row${mine ? ' is-mine' : ''}`}
    onClick={() => {
      window.__engine?.focusObject(p.objectId);
      useGame.getState().closeLedger();
    }}
    data-testid={`ledger-row-${p.objectId}`}
  >
    <span className="lg-row__pic" aria-hidden>
      {assetId && <Thumb assetId={assetId} size={40} />}
    </span>
    <span className="lg-row__name">
      <strong>
        {p.name}
        {p.isNew && <span className="lg-new">{t('ledger.new')}</span>}
      </strong>
      <em>{p.community && !p.licensed ? t('ledger.community', { kind: t(`community.name.${p.community}` as MessageKey), n: p.residents }) : tradingPlace(p) ? (p.operatorName ? `u/${p.operatorName}` : t(p.operatorId ? 'card.otherPlayer' : 'card.village')) : t(assetId && getBuiltinAsset(assetId)?.category === 'building' ? 'ledger.unopened' : 'ledger.landmark', { n: p.attraction })}</em>
      {p.fame > 0 && <em className="lg-fame" data-testid={`ledger-fame-${p.objectId}`}>{t('ledger.fame', { n: p.fame })}</em>}
      {mine && (
        <em className="lg-flow" data-testid={`ledger-flow-${p.objectId}`}>
          <b title={t('books.in')}><span className="ico ico--up" aria-hidden />+{p.revenueToday}</b><span className="sr"> {t('books.in')} · </span><i title={t('books.out')}><span className="ico ico--down" aria-hidden />−{p.revenueToday - p.netToday}</i><span className="sr"> {t('books.out')}</span>
        </em>
      )}
    </span>
    <span className="lg-row__num">
      <b>{p.visitorsToday}</b>
      <i className="ico-label ico--star" title={t('ledger.visitors')}>{t('ledger.visitors')}</i>
    </span>
    <span className="lg-row__num">
      <b className={p.netToday < 0 ? 'is-neg' : ''}>
        {tradingPlace(p) ? (
          <>
            <i className="coin" aria-hidden />
            {signed(p.netToday)}
          </>
        ) : (
          '—'
        )}
      </b>
      <i className="sr">{t('ledger.today')}</i>
    </span>
  </button>
);

/** The island's books: what each place earned today, who runs it, and who lives here. */
export const Ledger = () => {
  const eco = useGame((s) => s.economy);
  const me = useGame((s) => s.viewer?.userId ?? null);
  const loan = useGame((s) => s.loan);
  const bankBusy = useGame((s) => s.bankBusy);
  const balance = useGame((s) => s.wallet?.balance ?? 0);
  const objects = useGame((s) => s.island?.objects);
  const founded = useGame((s) => s.island?.createdAt);
  if (!eco) return null;
  // Days are counted from the island's founding, not from 1970.
  const islandDay = founded === undefined ? eco.day : Math.max(1, eco.day - dayOf(sliceOf(founded)) + 1);
  // Every row shows the building itself, not only its name.
  const assetOf = new Map((objects ?? []).map((o) => [o.id, o.assetId]));
  const close = (): void => useGame.getState().closeLedger();
  const mine = eco.places.filter((p) => me !== null && p.operatorId === me && tradingPlace(p));
  const others = eco.places.filter((p) => !mine.includes(p)).sort((a, b) => b.visitorsToday - a.visitorsToday);
  // The island's visits are every place's whole day; a row shows its current operator's share (like its money).
  const visitors = eco.places.reduce((s, p) => s + p.placeVisitorsToday, 0);
  const books = me ? eco.ownerNet[me] : undefined;
  const myToday = books?.today ?? 0;
  const myYesterday = books?.yesterday ?? null;
  const neighbors = new Map<string, number>();
  for (const p of eco.places) if (p.operatorName && tradingPlace(p)) neighbors.set(p.operatorName, (neighbors.get(p.operatorName) ?? 0) + 1);

  return (
    <div className="mk-veil" onClick={close}>
      <section className="mk lg" role="dialog" aria-label={t('tool.ledger')} onClick={(e) => e.stopPropagation()} data-testid="ledger">
        <header className="mk-head">
          <h2>{t('tool.ledger')}</h2>
          <span className="lg-day">{t('ledger.day', { n: num(islandDay) })}</span>
          <button className="card__close" onClick={close} aria-label={t('card.close')} data-testid="ledger-close">
            <IconX />
          </button>
        </header>
        <div className="mk-body lg-body">
          <div className="bz-stats">
            <div>
              <dt className="ico-label ico--person" title={t('ledger.residents')}>{t('ledger.residents')}</dt>
              <dd data-testid="ledger-population">{eco.population}</dd>
              <small aria-hidden>{t('ledger.residents')}</small>
            </div>
            <div>
              <dt className="ico-label ico--star" title={t('ledger.visitsToday')}>{t('ledger.visitsToday')}</dt>
              <dd data-testid="ledger-visits">{visitors}</dd>
              <small aria-hidden>{t('ledger.visitsToday')}</small>
            </div>
            <div>
              <dt className="ico-label ico--shop" title={t('ledger.youToday')}>{t('ledger.youToday')}</dt>
              <dd data-testid="ledger-mine">
                <i className="coin" aria-hidden />
                {signed(myToday)}
              </dd>
              <small aria-hidden>{t('ledger.youToday')}</small>
            </div>
            <div>
              <dt className="ico-label ico--clock" title={t('ledger.youYesterday')}>{t('ledger.youYesterday')}</dt>
              <dd>{myYesterday === null ? '—' : signed(myYesterday)}</dd>
              <small aria-hidden>{t('ledger.youYesterday')}</small>
            </div>
          </div>

          <p className="lg-event" data-testid="ledger-event">
            <b>{t('ledger.dayIs', { name: t(`event.${eco.event}` as MessageKey), what: t(`event.${eco.event}.b` as MessageKey) })}</b> {t('ledger.dayNext', { name: t(`event.${eco.tomorrow}` as MessageKey) })}
          </p>

          <section className="bz-block">
            <h3>{t('ledger.yours')}</h3>
            {mine.length === 0 ? <p className="lg-empty">{t('ledger.noneYours')}</p> : mine.map((p) => <Row key={p.objectId} p={p} mine assetId={assetOf.get(p.objectId)} />)}
            <ShareDay />
          </section>

          <section className="bz-block">
            <h3>{t('ledger.island')}</h3>
            {others.map((p) => (
              <Row key={p.objectId} p={p} mine={false} assetId={assetOf.get(p.objectId)} />
            ))}
          </section>

          <section className="bz-block" data-testid="ledger-ranking">
            <h3>{t('ledger.ranking')}</h3>
            {eco.ranking.length === 0 ? (
              <p className="lg-empty">{t('ledger.rankNone')}</p>
            ) : (
              <ol className="lg-rank">
                {eco.ranking.map((r, i) => (
                  <li key={r.userId} className={r.userId === me ? 'is-mine' : ''} data-testid={`rank-${i + 1}`}>
                    {/* Tap a row: that operator's places light up on the island. */}
                    <button type="button" className="lg-rank__row" onClick={() => useGame.getState().showSpotlight({ kind: 'rank', rank: i + 1 })}
                      title={t('spot.owner.show')} data-testid={`rank-show-${i + 1}`}>
                      <span className="lg-rank__pos">{i + 1}</span>
                      <strong>u/{r.name}</strong>
                      <em>{tr(r.places === 1 ? 'ledger.rankRow1' : 'ledger.rankRow', { places: r.places, total: r.total })}</em>
                      <b>
                        <i className="coin coin--text" aria-hidden />
                        {signed(r.today)}
                      </b>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </section>

          {loan && (
            <section className="bz-block lg-bank" data-testid="ledger-bank">
              <h3>{t('bank.title')}</h3>
              <p className="lg-bank__owed" data-testid="bank-owed">
                {loan.owed > 0 ? tr('bank.owed', { n: loan.owed }) : t('bank.none')}
              </p>
              <div className="lg-bank__row">
                <button className="mk-make" disabled={bankBusy || loan.owed + loan.step > loan.limit} onClick={() => void useGame.getState().borrow(loan.step)} data-testid="bank-borrow">
                  {tr('bank.borrow', { n: loan.step })}
                </button>
                <button className="mk-make" disabled={bankBusy || loan.owed <= 0 || balance <= 0} onClick={() => void useGame.getState().repay()} data-testid="bank-repay">
                  {tr('bank.repay', { n: Math.min(loan.owed, balance) })}
                </button>
              </div>
              <p className="mk-note">{tr('bank.note', { limit: loan.limit, rate: loan.interestPercentPerDay, share: loan.withheldPercent })}</p>
            </section>
          )}

          {neighbors.size > 0 && (
            <section className="bz-block">
              <h3>{t('ledger.neighbors')}</h3>
              <p className="lg-neighbors">
                {[...neighbors.entries()].map(([name, n]) => (
                  <span key={name}>
                    u/{name} <b>{n}</b>
                  </span>
                ))}
              </p>
            </section>
          )}
          <p className="mk-note">{t('ledger.note')}</p>
        </div>
      </section>
    </div>
  );
};

type Pop = { id: number; x: number; y: number; text: string };

type Heart = { seq: number; resident: number; shop: string };

function ShopHeart({ trip, muted, onEnd }: { trip: Heart; muted: boolean; onEnd: () => void }) {
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => onIslandFrame(() => {
    const el = anchor.current;
    const engine = window.__engine;
    if (!engine || !el) return;
    const person = engine.residentAt(trip.resident);
    const point = person?.visible && person.goal === trip.shop && person.mode === 'walk'
      ? engine.screenAtTile(person.x, person.z, .62) : null;
    el.style.visibility = point ? 'visible' : 'hidden';
    if (point) el.style.transform = `translate(${point.x}px, ${point.y}px)`;
  }), [trip]);
  return <span ref={anchor} className="shop-heart" data-testid="shop-heart" data-resident={trip.resident}
    data-shop={trip.shop} style={{ opacity: muted ? 0 : undefined }}>
    <svg viewBox="0 0 20 19" onAnimationEnd={onEnd} aria-hidden="true">
      <path d="M10 16.6C8.6 15.7 2 11.1 2 6.7 2 2.6 7 1.2 10 5c3-3.8 8-2.4 8 1.7 0 4.4-6.6 9-8 9.9Z" />
    </svg>
  </span>;
}

/** Actual trips cue a regular's heart on departure and a sale's coins on arrival. */
export const VisitEffects = ({ following }: { following: Character | null }) => {
  const recent = useGame((s) => s.economy?.recent);
  const islandId = useGame((s) => s.island?.id);
  const lifetime = useRef(0);
  const seen = useRef<number | null>(null);
  const [pops, setPops] = useState<Pop[]>([]);
  const [hearts, setHearts] = useState<Heart[]>([]);
  const activeTimers = useRef(new Set<number>());
  useEffect(() => {
    const timers = activeTimers.current;
    seen.current = null;
    setPops([]);
    setHearts([]);
    return () => {
      lifetime.current++;
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
    };
  }, [islandId]);

  useEffect(() => {
    if (!recent) return;
    const last = recent.length ? recent[recent.length - 1].seq : 0;
    // Do not replay history on the first load.
    if (seen.current === null) {
      seen.current = last;
      return;
    }
    const fresh = recent.filter((v) => v.seq > (seen.current ?? 0)).slice(-6);
    seen.current = Math.max(seen.current, last);
    const engine = window.__engine;
    if (!engine || fresh.length === 0) return;
    const timers = activeTimers.current;
    const scope = lifetime.current;
    fresh.forEach((v) => {
      // Send the resident walking now. The coin and their remark come when they are really at the shop.
      // Only a real purchase puts someone in the line; a visit without one is just a look.
      if (v.stayedHome) {
        const g = useGame.getState();
        const place = g.economy?.places.find(p => p.objectId === v.objectId);
        const people = engine.residentsSnapshot();
        if (v.reason && people[v.resident]?.visible && place?.licensed) {
          g.sayBuyer(v.resident, visitLine(v.reason, place.label ?? place.name, null, 0, undefined, v.seq),
            place.operatorId !== null && place.operatorId === g.viewer?.userId);
        }
        return;
      }
      if (v.offer === null && !v.reason && !v.likesShop) {
        engine.sendVisitor(v.resident, v.objectId);
        return;
      }

      // The ledger has already booked the sale. Its coin can appear after a long
      // walk, but the receipt still belongs to the actor's eventual turn at the till.
      let incomeShown = false;
      let fallback: number | undefined;
      const initial = useGame.getState();
      const owner = initial.economy?.places.find(p => p.objectId === v.objectId)?.operatorId;
      const myShop = !!owner && owner === initial.viewer?.userId;
      const showIncome = (): void => {
        if (fallback !== undefined) {
          window.clearTimeout(fallback);
          timers.delete(fallback);
          fallback = undefined;
        }
        if (scope !== lifetime.current || incomeShown || v.price <= 0) return;
        incomeShown = true;
        let pos = engine.screenPositionOf(v.objectId);
        if (pos) pos = { x: pos.x, y: pos.y - 30 };
        else if (myShop) {
          const purse = document.querySelector('.purse')?.getBoundingClientRect();
          if (purse) pos = { x: purse.left + purse.width / 2, y: purse.bottom + 16 };
        }
        if (!pos) return;
        const pop: Pop = { id: v.seq, x: pos.x, y: pos.y, text: `+${v.price}` };
        setPops(p => [...p.slice(-8), pop]);
      };
      const actor = engine.sendVisitor(v.resident, v.objectId, v.offer !== null, (speaker, at) => {
        if (scope !== lifetime.current) return;
        showIncome();
        const g = useGame.getState();
        const place = g.economy?.places.find(p => p.objectId === v.objectId);
        if (!at || !place?.licensed) return;
        const other = v.skippedId && g.economy?.places.find(p => p.objectId === v.skippedId);
        // At a champion's place some buyers say why they came.
        const crown = place.crown?.length && v.offer && v.seq % 3 === 0 ? g.economy?.champions?.find(c => c.game === place.crown![0]) : undefined;
        g.sayBuyer(speaker, crown ? crownLine(crown, place.label ?? place.name, v.seq, true) : visitLine(v.reason ?? (v.offer ? 'bought' : 'otherNeed'), place.label ?? place.name,
          v.offer, v.price, other ? other.label ?? other.name : undefined, v.seq),
          place.operatorId !== null && place.operatorId === g.viewer?.userId, v.offer !== null ? at : undefined);
      });
      if (actor !== null && v.likesShop && myShop) {
        const trip = { seq: v.seq, resident: actor, shop: v.objectId };
        setHearts(all => [...all, trip]);
      }
      if (actor === null) showIncome();
      else if (v.price > 0) {
        fallback = window.setTimeout(showIncome, 16_000);
        timers.add(fallback);
      }
    });
  }, [recent, islandId]);

  return (
    <div className="pops" aria-hidden>
      {hearts.map(trip => <ShopHeart key={trip.seq} trip={trip}
        muted={!!following && (following.role !== 'resident' || following.id !== trip.resident)}
        onEnd={() => setHearts(all => all.filter(h => h.seq !== trip.seq))} />)}
      {pops.map((p) => (
        <span key={p.id} className="pop" style={{ left: p.x, top: p.y }} data-testid="coin-pop"
          onAnimationEnd={() => setPops(all => all.filter(other => other.id !== p.id))}>
          <i className="coin" />
          {p.text}
        </span>
      ))}
    </div>
  );
};
