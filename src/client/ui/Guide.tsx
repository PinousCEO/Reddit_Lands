import { useState } from 'react';
import type { IslandDTO } from '../../shared/api/contracts';
import { BUILTIN_ASSETS, getBuiltinAsset } from '../../shared/assets/catalog';
import { feedbackHint } from '../../shared/economy/feedback';
import { objectReach, reachOf } from './objectReach';
import { LAND_PRICE, MAX_CLAIM_SIDE, businessOwnerId, freeTilesLeft, tilesOwnedBy } from '../../shared/world/land';
import type { ReactNode } from 'react';
import { t } from '../i18n';
import { tr } from '../i18n/rich';
import type { MessageKey } from '../i18n/en';
import { useGame } from '../state/store';

type Step = { id: 'land' | 'build' | 'biz' | 'earn' | 'community' | 'reach' | 'fishery' | 'pier'; done: boolean; body: ReactNode; go: () => void };

const KEY = 'islands.guideClosed';

/**
 * What the player can do next and what it costs, read from the real state:
 * land they own, what they have built, the business they run and today's books.
 */
export const Guide = ({ island }: { island: IslandDTO }) => {
  const me = useGame((s) => s.viewer?.userId ?? null);
  const balance = useGame((s) => s.wallet?.balance ?? 0);
  const places = useGame((s) => s.economy?.places);
  const [closed, setClosed] = useState(() => {
    try {
      // On a phone the island is small, so the guide starts folded to one line.
      const saved = window.localStorage.getItem(KEY);
      return saved === null ? import.meta.env.MODE === 'harbor' || window.innerWidth < 900 || window.innerHeight < 700 : saved === '1';
    } catch {
      return false;
    }
  });
  if (!me) return null;

  const a = useGame.getState();
  const mine = island.objects.filter(o => {
    if (o.owner !== me) return false;
    const def = getBuiltinAsset(o.assetId);
    return def && (def.category === 'building' || def.category === 'landmark' || reachOf(o, undefined) > 0);
  });
  const target = mine.at(-1) ?? island.objects.find(o => {
    const p = places?.find(place => place.objectId === o.id);
    return p && businessOwnerId(o, p.operatorId, island.claims ?? []) === me;
  });
  const place = places?.find(p => p.objectId === target?.id);
  const def = target && getBuiltinAsset(target.assetId);
  const reach = target && objectReach(target, island.objects, places, island.grid);
  const cheapest = BUILTIN_ASSETS.filter(x => x.category === 'building').sort((x, y) => x.cost - y.cost)[0];
  const inspect = () => {
    if (!target) return;
    a.select(target);
    window.__engine?.focusObject(target.id);
    a.toggleInfo();
  };
  const steps: Step[] = [
    {
      id: 'land',
      done: tilesOwnedBy(island.claims ?? [], me) > 0,
      body: tr('guide.land.b', { free: freeTilesLeft(island.claims ?? [], me), max: MAX_CLAIM_SIDE, price: LAND_PRICE }),
      go: () => {
        a.startEdit();
        useGame.getState().setTool('claim');
      },
    },
    {
      id: 'build',
      done: !!target,
      body: tr(balance >= cheapest.cost ? 'guide.build.b' : 'guide.build.short', { name: cheapest.name, cost: cheapest.cost, balance }),
      go: () => {
        a.startEdit();
        useGame.getState().chooseAsset(cheapest.id);
      },
    },
  ];
  if (place?.coastalBusiness) {
    steps.push({ id:place.coastalBusiness, done:place.revenueToday > 0, body: t(place.coastalBusiness === 'fishery' ? 'guide.fishery.b' : 'guide.pier.b'), go:inspect });
  } else if (def?.community) {
    steps.push({ id: 'community', done: place !== undefined, body: place
      ? t('guide.community.b', { name: def.name, n: place.residents }) : t('guide.check'), go: inspect });
  } else if (reach && !place?.licensed && def?.category !== 'building') {
    const { radius, recipients, nearest } = reach;
    const inRange = recipients.length > 0 || (reach.kind === 'none' && !!nearest && nearest.distance < radius);
    const body = reach.role === 'village' ? reach.summary : inRange ? reach.kind === 'none' ? reach.summary : t('guide.reach.inside', { radius, names: recipients.map(shop => shop.name).join(', ') })
      : nearest ? t('guide.reach.near', { radius, name: nearest.name, distance: Math.max(1, Math.ceil(nearest.distance - radius)) })
      : t('guide.reach.empty', { radius });
    steps.push({ id: 'reach', done: inRange, body, go: inspect });
  } else {
    const sale = place?.firstSale ?? place?.recentSales[0];
    const feedback = place?.customerFeedback.find(f => f.reason !== 'bought');
    steps.push({
      id: 'biz', done: !!place?.licensed, body: tr('guide.biz.b'),
      go: () => {
        if (!target) return;
        window.__engine?.focusObject(target.id);
        a.openBusiness(target.id);
      },
    }, {
      id: 'earn', done: !!sale,
      body: sale ? t(place?.firstSale ? 'guide.sale.first' : 'guide.sale.recorded', { name: sale.name, price: sale.price })
        : feedback ? feedbackHint(feedback.reason) : t('guide.sale.wait'),
      go: inspect,
    });
  }
  const current = steps.find(s => !s.done) ?? steps[steps.length - 1];
  const toggle = (): void => {
    const next = !closed;
    setClosed(next);
    try {
      window.localStorage.setItem(KEY, next ? '1' : '0');
    } catch {
      /* private mode: it simply opens again next time */
    }
  };

  if (closed) {
    return (
      <button className="guide-pill" onClick={toggle} data-testid="guide-open">
        <b>{steps.indexOf(current) + 1}</b>
        {t(`guide.${current.id}` as MessageKey)}
      </button>
    );
  }

  return (
    <aside className="guide" data-testid="guide">
      <header className="guide__head">
        <h2>{t('guide.title')}</h2>
        <button onClick={toggle} data-testid="guide-close">
          {t('guide.hide')}
        </button>
      </header>
      <ol className="guide__steps">
        {steps.map((s, i) => {
          const on = s === current;
          return (
            <li key={s.id} className={`guide__step${s.done ? ' is-done' : ''}${on ? ' is-on' : ''}`} data-testid={`guide-${s.id}`} data-state={s.done ? 'done' : on ? 'current' : 'later'}>
              <span className="guide__num" aria-hidden>
                {s.done ? '✓' : i + 1}
              </span>
              <div>
                <strong>{t(`guide.${s.id}` as MessageKey)}</strong>
                {on && (
                  <>
                    <p>{s.body}</p>
                    <button className="guide__go" onClick={s.go} data-testid="guide-go">
                      {t(`guide.${s.id}.go` as MessageKey)}
                    </button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </aside>
  );
};
