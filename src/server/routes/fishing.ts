import { Hono } from 'hono';
import type { AppDeps } from '../app';
import {
  SPECIES,
  FISHING_LAUNCH,
  planCast,
  hooked,
  pearlFloatEarned,
  type CatchJournal,
  type CatchAward,
  type FishingRecord,
} from '../../shared/world/fishing';
import { fishingChampionKey } from '../services/championService';

type Ticket = { id: string; at: number; landed?: true; award?: CatchAward };
type Visitor = { user: string; name: string; seat: string; session: string; since?:number; berth?: number; seen: number };
const weekOf = (now: number) => Math.floor((now + 3 * 86400000) / 604800000);
export function fishingRoutes(deps: AppDeps) {
  const api = new Hono(),
    now = deps.now ?? Date.now,
    kv = deps.kv;
  const boardKey = (post: string, at: number) => 'angling:week:' + post + ':' + weekOf(at);
  const journalKey = (user: string) => 'angling:journal:' + user;
  const championKey = fishingChampionKey;
  const highest = (first: FishingRecord | null, next: FishingRecord | null) =>
    first && (!next || first.cm >= next.cm) ? first : next;
  api.post('/fishing/company', async (c) => {
    const { postId, userId, username } = await deps.getContext(c.req.raw);
    if (!postId || !userId) return c.notFound();
    const input = await c.req.json().catch(() => null);
    if (
      typeof input?.seat !== 'string' ||
      input.seat.length > 150 ||
      typeof input.session !== 'string' ||
      input.session.length > 64
    )
      return c.json({ message: 'Choose a fishing spot.' }, 400);
    const key = 'angling:visitors:' + postId;
    for (let i = 0; i < 6; i++) {
      const raw = await kv.get(key),
        at = now();
      const visitors: Visitor[] = JSON.parse(raw ?? '[]');
      const active = visitors.filter(
        (v) => v.seen > at - 35000 && !(v.user === userId && (!input.leave || v.session === input.session))
      );
      const neighbor = active.find((v) => v.seat === input.seat && v.user !== userId);
      let berth: number | undefined;
      if (!input.leave) {
        const previous=visitors.find(v=>v.user===userId && v.seat===input.seat && v.seen>at-35000);
        if (input.seat === FISHING_LAUNCH) {
          const taken = new Set(active.filter(v => v.seat === FISHING_LAUNCH).map(v => v.berth));
          berth = previous?.berth ?? 0;
          while (taken.has(berth)) berth++;
        }
        active.push({berth,user:userId,name:username ?? 'Angler',seat:input.seat,session:input.session,since:previous?.since ?? previous?.seen ?? at,seen:at});
      }
      if (await kv.compareAndSet({ [key]: raw }, { [key]: JSON.stringify(active.slice(-256)) }))
        return c.json({ neighbor: neighbor?.name ?? null, berth });
    }
    return c.json({ message: 'Pier is busy.' }, 409);
  });
  api.get('/fishing/shore', async c=>{
    const {postId}=await deps.getContext(c.req.raw);
    if(!postId)return c.notFound();
    const at=now();
    const [crowd,best,week]=await kv.getMany(['angling:visitors:'+postId,championKey(postId),boardKey(postId,at)]);
    const anglers=(JSON.parse(crowd ?? '[]') as Visitor[]).filter(v=>v.seen>at-35000).sort((l,r)=>(l.since??l.seen)-(r.since??r.seen) || l.name.localeCompare(r.name)).map(({name,seat,berth})=>({name,seat,berth}));
    return c.json({anglers,champion:highest(JSON.parse(best ?? 'null'),JSON.parse(week ?? 'null'))});
  });
  api.get('/fishing', async (c) => {
    const { postId, userId } = await deps.getContext(c.req.raw);
    if (!postId) return c.notFound();
    const [week, best, book] = await kv.getMany([
      boardKey(postId, now()),
      championKey(postId),
      ...(userId ? [journalKey(userId)] : []),
    ]);
    const record = JSON.parse(week ?? 'null');
    let champion = highest(JSON.parse(best ?? 'null'), record);
    if (!best && record && !(await kv.setIfAbsent(championKey(postId), JSON.stringify(record)))) {
      champion = highest(JSON.parse((await kv.get(championKey(postId))) ?? 'null'), record);
    }
    return c.json({ record, champion, journal: userId ? JSON.parse(book ?? '{}') : null });
  });
  api.post('/fishing/cast', async (c) => {
    const { userId, postId } = await deps.getContext(c.req.raw);
    if (!userId || !postId) return c.json({ message: 'Sign in to enter the island record.' }, 403);
    const ticket: Ticket = { id: crypto.randomUUID(), at: now() };
    await kv.set('angling:cast:' + postId + ':' + userId, JSON.stringify(ticket));
    return c.json({ id: ticket.id });
  });
  api.post('/fishing/land', async (c) => {
    const { userId, username, postId } = await deps.getContext(c.req.raw);
    if (!userId || !postId) return c.notFound();
    const input = await c.req.json().catch(() => null);
    const { id, hook, noticedAt = 0 } = input ?? {};
    if (typeof id !== 'string' || !Number.isFinite(hook) || !Number.isFinite(noticedAt) || noticedAt < 0)
      return c.json({ message: 'Invalid cast.' }, 400);
    const key = 'angling:cast:' + postId + ':' + userId;
    for (let attempt = 0; attempt < 8; attempt++) {
      const raw = await kv.get(key);
      const ticket: Ticket | null = JSON.parse(raw ?? 'null');
      if (!ticket || ticket.id !== id) return c.json({ message: 'This cast has ended.' }, 409);
      const landedAt = now();
      const board = boardKey(postId, landedAt);
      const all = championKey(postId),
        book = journalKey(userId);
      const [stored, allRaw, bookRaw] = await kv.getMany([board, all, book]);
      const record: FishingRecord | null = JSON.parse(stored ?? 'null');
      const champion = highest(JSON.parse(allRaw ?? 'null'), record);
      const journal: CatchJournal = JSON.parse(bookRaw ?? '{}');
      if (ticket.landed) return c.json({ record, champion, journal, award: ticket.award });
      const plan = planCast(id),
        elapsed = (landedAt - ticket.at) / 1000;
      if (elapsed > 1800 || !hooked(plan, hook - noticedAt) || hook > elapsed + 0.35)
        return c.json({ message: 'This cast could not be recorded.' }, 400);
      const next: FishingRecord = { name: username ?? 'Angler', species: SPECIES[plan.species], cm: plan.cm, user: userId };
      const best = highest(record, next);
      const species = SPECIES[plan.species],
        prev = journal[species];
      const updated: CatchJournal = {
        ...journal,
        [species]: { count: (prev?.count ?? 0) + 1, best: Math.max(prev?.best ?? 0, next.cm) },
      };
      const winner = highest(champion, next);
      const award: CatchAward = {
        discovery: !prev,
        personalBest: next.cm > (prev?.best ?? 0),
        champion: winner === next,
        pearl: !pearlFloatEarned(journal) && pearlFloatEarned(updated),
      };
      if (
        await kv.compareAndSet(
          { [key]: raw, [board]: stored, [all]: allRaw, [book]: bookRaw },
          {
            [key]: JSON.stringify({ ...ticket, landed: true, award }),
            [board]: JSON.stringify(best),
            [all]: JSON.stringify(winner),
            [book]: JSON.stringify(updated),
          }
        )
      )
        return c.json({ record: best, champion: winner, journal: updated, award });
    }
    return c.json({ message: 'Please retry.' }, 409);
  });
  return api;
}
