import { useEffect, useRef, useState } from 'react';
import type { IslandChampionDTO, IslandDTO, PlaceDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { residentName } from '../../shared/economy/residentProfile';
import { chatterLine, neighborExchange, type ChatPlace } from '../../shared/economy/chatter';
import { watchHudBounds } from './hudBounds';
import { onIslandFrame } from '../frame';
import { useGame } from '../state/store';
import { islandHour } from '../time';

type Bubble = { resident: number; text: string; id: number; until: number; ms: number; question: boolean };

/** Zoom at which the words can be read; farther out a bubble is just "...". */
const NEAR_ZOOM = 1.9;
/** Most residents talking at the same moment. */
const BUBBLES = 2;
/** How long one remark stays up, and the pause before the next resident speaks (ms). */
/** A remark stays long enough to read: a base time plus a little for every letter. */
const sayMs = (text: string): number => 4600 + text.length * 55;
const GAP_MS: [number, number] = [2100, 3100];
/** No two bubbles closer than this on screen (px): they would cover each other. */
const CLEAR_X = 215;
const CLEAR_Y = 86;
const REACH = 2.8;
const nearCounter = (person: { x: number; z: number }, counter?: { x: number; z: number }): boolean =>
  !counter || Math.hypot(person.x - counter.x, person.z - counter.z) <= 1;

const toChatPlace = (p: PlaceDTO, champions: readonly IslandChampionDTO[] = []): ChatPlace => ({
  crown: p.crown?.flatMap(game => champions.filter(c => c.game === game).map(c => ({ game, detail: c.detail }))),
  label: p.label ?? p.name,
  licensed: p.licensed,
  isNew: p.isNew,
  quality: p.quality,
  attraction: p.attraction,
  community: p.community,
  feedback: p.customerFeedback,
  offers: p.offers.map((o) => ({ name: o.name, price: o.price, dear: o.dear, soldOut: o.soldToday >= o.dailyLimit, free: o.price === 0 })),
});

/**
 * Residents talk. From far away a few of them show a little "..." bubble; zoom
 * in and the words fade in. What they say is about the place they are at,
 * taken from the island's real books (prices, quality, new or sold out).
 */
export const Chatter = ({ island }: { island: IslandDTO }) => {
  const places = useGame((s) => s.economy?.places);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const buyers = useGame((st) => st.buyerSays);
  const [near, setNear] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const turn = useRef(0);
  const heard = useRef<number | null>(null);

  // People speak one at a time: someone says something, a little later someone else does.
  // Lively but never a chorus: remarks start one after another, a handful are up at once.
  const placesRef = useRef(places);
  placesRef.current = places;
  const islandRef = useRef(island);
  islandRef.current = island;
  useEffect(() => {
    let timer = 0;
    let current: Bubble[] = [];
    const recent: string[] = [];
    let reply: { id: number; from: number; to: number; text: string; after: number } | null = null;
    const speak = (): void => {
      const engine = window.__engine;
      const now = Date.now();
      const people = engine?.residentsSnapshot() ?? [];
      const alive = current.filter((b) => b.until > now);
      const buying = useGame.getState().buyerSays.filter((b) => {
        const person = people[b.resident];
        return b.until > now && person && person.visible !== false && nearCounter(person, b.counter) && engine?.screenAtTile(person.x, person.z, 0.78);
      });
      const nextLine = (): Bubble | null => {
        const limit = window.innerWidth < 600 ? 1 : BUBBLES;
        if (!engine || !people.length || alive.length + buying.length >= limit) return null;
        turn.current++;
        // Someone who is not already talking and stands clear of everyone who is, so no bubble covers another.
        const speaking = [...alive, ...buying];
        const taken = speaking.map((b) => (people[b.resident] ? engine.screenAtTile(people[b.resident].x, people[b.resident].z, 0.78) : null)).filter((p): p is { x: number; y: number } => !!p);
        let i = -1;
        const response = reply && reply.after <= now ? reply : null;
        if (response) reply = null;
        const from = response && people[response.from], to = response && people[response.to];
        const canReply = response && heard.current === response.id && now - response.after < 5000 && from && to && Math.hypot(from.x - to.x, from.z - to.z) < 2;
        const start = canReply ? response.to : (turn.current * 7 + Math.floor(Math.random() * people.length)) % people.length;
        for (let n = 0; n < people.length; n++) {
          const c = (start + n) % people.length;
          if (people[c].visible === false) continue;
          if (speaking.some((b) => b.resident === c)) continue;
          const at = engine?.screenAtTile(people[c].x, people[c].z, 0.78);
          if (!at || at.x < 110 || at.x > window.innerWidth - 110 || at.y < 120 || at.y > window.innerHeight - 110) continue;
          if (taken.some((t0) => Math.abs(t0.x - at.x) < CLEAR_X && Math.abs(t0.y - at.y) < CLEAR_Y)) continue;
          i = c;
          break;
        }
        if (i < 0) return null;
        const who = people[i];
        const all = placesRef.current ?? [];
        const objects = islandRef.current.objects;
        // The place they are headed for or standing at; else the nearest building within a few tiles.
        const target = who.mode === 'sit' ? who.likedShop : who.goal;
        let place = target && who.mode !== 'walk' ? all.find((p) => p.objectId === target) : undefined;
        if (!place && who.mode !== 'sit') {
          let best = REACH;
          for (const p of all) {
            const o = objects.find((x) => x.id === p.objectId);
            if (!o) continue;
            const d = Math.hypot(o.x - who.x, o.z - who.z);
            if (d < best) {
              best = d;
              place = p;
            }
          }
        }
        const fallbackName = place ? (getBuiltinAsset(objects.find((x) => x.id === place?.objectId)?.assetId ?? '')?.name ?? place.name) : '';
        const ctx = { place: place ? { ...toChatPlace(place, useGame.getState().economy?.champions), label: place.label ?? fallbackName } : null, mode: who.mode, hour: islandHour(now) };
        // Not the very words someone else is saying right now: try a few other lines for this situation.
        let text = chatterLine(ctx, turn.current * 31 + i * 17);
        for (let k = 1; k <= 9 && recent.includes(text); k++) text = chatterLine(ctx, turn.current * 31 + i * 17 + k);
        const activity = who.activity;
        const shop = activity?.shopId && all.find(p => p.objectId === activity.shopId);
        const shopName = shop && (shop.label ?? shop.name);
        if (activity?.kind === 'recommending' && shopName) text = `I keep going back to ${shopName}. Come sometime!`;
        else if (activity?.kind === 'listening' && shopName) text = `I'll look out for ${shopName}.`;
        else if (activity?.kind === 'greeting') text = `Hey, ${residentName(islandRef.current.seed, activity.peer).split(' ')[0]}!`;
        else if (activity?.kind === 'reading' && shopName) text = `${shopName}? Oh, just over there.`;
        else if (canReply && response.to === i) text = response.text;
        else if (!reply && engine.getZoom() >= NEAR_ZOOM && turn.current % 3 === 1) {
          const other = people.findIndex((p, j) => j !== i && !p.activity && p.visible !== false && p.mode !== 'walk' && who.mode !== 'walk' &&
            !speaking.some((b) => b.resident === j) && Math.hypot(p.x - who.x, p.z - who.z) < 2);
          const [question, answer] = neighborExchange(ctx, turn.current);
          if (other >= 0 && !recent.includes(question)) {
            text = question;
            reply = { id: turn.current, from: i, to: other, text: answer, after: now + sayMs(question) };
          }
        }
        if (recent.includes(text)) return null;
        return { resident: i, text, id: turn.current, until: now + sayMs(text), ms: sayMs(text), question: reply?.id === turn.current };
      };
      const next = nextLine();
      if (next) {
        recent.push(next.text);
        if (recent.length > 10) recent.shift();
        alive.push(next);
      } else if (recent.length && !alive.length && !buying.length) recent.shift();
      current = alive;
      setBubbles(alive);
      timer = window.setTimeout(speak, GAP_MS[0] + Math.random() * (GAP_MS[1] - GAP_MS[0]));
    };
    timer = window.setTimeout(speak, 1200);
    return () => window.clearTimeout(timer);
  }, []);

  // Bubbles ride above their residents; the words appear once the camera is close.
  useEffect(() => {
    let wasNear = false;
    const hud = root.current?.parentElement;
    if (!hud) return;
    // HUD controls always win over a bubble. Roof name tags do not: while someone speaks, an ordinary tag under
    // the bubble fades out and comes back when the bubble is gone. Only the tags that matter most (the day's
    // winner, your own places, places the selected building reaches) still push a bubble away.
    const hudBounds = watchHudBounds(hud, false);
    const ducked = new Set<HTMLElement>();
    const unduck = (keep: Set<HTMLElement> = new Set()): void => {
      for (const tag of ducked) if (!keep.has(tag)) { tag.classList.remove('is-ducked'); ducked.delete(tag); }
    };
    const step = (): void => {
      const engine = window.__engine;
      const el = root.current;
      if (!engine || !el) return;
      const isNear = engine.getZoom() >= NEAR_ZOOM;
      if (isNear !== wasNear) {
        wasNear = isNear;
        setNear(isNear);
      }
      if (!el.childElementCount) return unduck();
      // Rectangles of the bubbles already placed this frame (left, top, right, bottom).
      const now = Date.now();
      const shown: DOMRect[] = [];
      const children = Array.from(el.children) as HTMLElement[];
      // Move every anchor first, then measure the rendered bubbles together (including wrapping and animation).
      for (const child of children) {
        const who = Number(child.dataset.until) > now ? engine.residentAt(Number(child.dataset.resident)) : null;
        const counter = child.dataset.buyer ? useGame.getState().buyerSays.find(b => b.id === Number(child.dataset.buyer))?.counter : undefined;
        const pos = who && who.visible !== false && nearCounter(who, counter) ? engine.screenAtTile(who.x, who.z, 0.78) : null;
        if (!pos) {
          child.hidden = true;
          continue;
        }
        child.hidden = false;
        child.style.visibility = 'visible';
        child.style.left = `${pos.x}px`;
        child.style.top = `${pos.y}px`;
      }
      if (children.every(child => child.hidden)) return unduck();
      const occupied = new Set<string>();
      const captions = new Set<string>();
      const limit = window.innerWidth < 600 ? 1 : BUBBLES;
      const actions = el.parentElement?.querySelector<HTMLElement>('.act');
      const bounds = hudBounds.read(engine.groundProjectionRevision);
      const controls = actions && actions.style.visibility === 'visible'
        ? (actions.classList.contains('act--compact') ? [actions.getBoundingClientRect()]
          : Array.from(actions.querySelectorAll('.act__btn, small, .act__name, .act__drag'), node => node.getBoundingClientRect()))
        : [];
      const roofTags = Array.from(hud.querySelectorAll<HTMLElement>('.place-tag'))
        .filter(tag => tag.style.visibility !== 'hidden')
        .map(tag => ({ tag, box: tag.getBoundingClientRect(), key: tag.dataset.rank === '1' || !!tag.querySelector('.is-mine') || tag.hasAttribute('data-reached') || tag.hasAttribute('data-crown') }))
        .filter(t => t.box.width > 0 && t.box.height > 0);
      const obstacles = [...bounds, ...controls, ...roofTags.filter(t => t.key).map(t => t.box)];
      for (const child of children) {
        if (child.hidden) continue;
        // Near a screen edge the bubble slides sideways to stay whole; its tail keeps pointing at the speaker.
        const bubble = child.firstElementChild as HTMLElement;
        const drawn = bubble.getBoundingClientRect();
        const nudged = parseFloat(bubble.style.getPropertyValue('--nudge')) || 0;
        const rawLeft = drawn.left - nudged, room = Math.max(0, drawn.width / 2 - 18);
        const want = Math.max(-room, Math.min(room, rawLeft < 6 ? 6 - rawLeft : rawLeft + drawn.width > window.innerWidth - 6 ? window.innerWidth - 6 - rawLeft - drawn.width : 0));
        if (Math.abs(want - nudged) > 0.5) bubble.style.setProperty('--nudge', `${Math.round(want)}px`);
        const measured = new DOMRect(rawLeft + want, drawn.top, drawn.width, drawn.height);
        const reflected = new DOMRect(measured.x, 2 * parseFloat(child.style.top) - measured.bottom, measured.width, measured.height);
        const below = child.classList.contains('is-below');
        const aboveBox = below ? reflected : measured;
        const belowBox = below ? measured : reflected;
        const speaker = child.dataset.resident!;
        const caption = child.textContent ?? '';
        const fits = (box: DOMRect): boolean => {
          const overlaps = (r: DOMRect) => box.left < r.right + 8 && box.right + 8 > r.left && box.top < r.bottom + 10 && box.bottom + 10 > r.top;
          return box.left >= 4 && box.right <= window.innerWidth - 4 && box.top >= 4 && box.bottom <= window.innerHeight - 10 &&
            !obstacles.some(overlaps) && !shown.some(overlaps);
        };
        const box = fits(aboveBox) ? aboveBox : fits(belowBox) ? belowBox : null;
        const crowded = !box || shown.length >= limit || occupied.has(speaker) || captions.has(caption);
        child.classList.toggle('is-crowded', crowded);
        if (box && !crowded) {
          child.classList.toggle('is-below', box === belowBox);
          shown.push(box);
          occupied.add(speaker);
          captions.add(caption);
          if (isNear && child.dataset.question) heard.current = Number(child.dataset.question);
        }
      }
      const under = new Set<HTMLElement>();
      for (const { tag, box, key } of roofTags) {
        if (key || !shown.some(r => box.left < r.right + 6 && box.right + 6 > r.left && box.top < r.bottom + 6 && box.bottom + 6 > r.top)) continue;
        under.add(tag);
        if (!ducked.has(tag)) { tag.classList.add('is-ducked'); ducked.add(tag); }
      }
      unduck(under);
    };
    const stop = onIslandFrame(step);
    return () => {
      stop();
      unduck();
      hudBounds.dispose();
    };
  }, []);

  return (
    <div className={`anchors chatter${near ? ' is-near' : ''}`} ref={root} data-testid="chatter" data-near={near}>
      {buyers.map((b) => (
        <span key={`buy${b.id}`} className={`say say--buyer${b.mine ? ' is-mine' : ''}`} data-resident={b.resident} data-until={b.until} data-buyer={b.id} data-testid="say-buyer">
          <span className="say__bubble" style={{ animationDuration: '6500ms' }}>
            {near && <small className="say__speaker">{residentName(island.seed,b.resident)}</small>}
            <b className="say__text">{b.text}</b>
          </span>
        </span>
      ))}
      {bubbles.map((b) => (
        <span key={b.id} className="say" data-resident={b.resident} data-until={b.until} data-question={b.question ? b.id : undefined} data-testid="say">
          <span className="say__bubble" style={{ animationDuration: `${b.ms}ms` }}>
            <i className="say__dots" aria-hidden>
              <u />
              <u />
              <u />
            </i>
            {near && <small className="say__speaker">{residentName(island.seed,b.resident)}</small>}
            <b className="say__text">{b.text}</b>
          </span>
        </span>
      ))}
    </div>
  );
};
