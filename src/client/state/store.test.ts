import { afterEach, expect, it, vi } from 'vitest';
import type { IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset, registerAssets } from '../../shared/assets/catalog';
import { canEditObject, pendingCost, readDraft, useGame } from './store';

vi.mock('../platform/platform', () => ({
  apiHeaders: () => ({}),
  gameRequest: (...args: Parameters<typeof fetch>) => fetch(...args),
  onIslandChanged: () => () => undefined,
  platformReady: Promise.resolve(),
}));

const well = { id: 'o1', assetId: 'builtin:well', x: 1.5, z: 1.5, rot: 0, scale: 1 };
const base: IslandDTO = {
  id: 'test', name: 'Island', seed: 1, createdAt: 1, revision: 1, rulesVersion: 1,
  grid: { w: 3, h: 3, t: '111111111' }, objects: [well],
};
const initial = useGame.getInitialState();

it('keeps a neighbour\'s objects out of the plot owner\'s editing controls in both land modes', () => {
  const viewer = { userId: 'plot-owner', username: 'plot-owner' };
  const claim = { id: 'plot', owner: viewer.userId, ownerName: viewer.username, x0: 0, y0: 0, w: 3, d: 3 };
  const island = { ...base, claims: [claim] };
  for (const landRules of [true, false]) {
    const state = { island, viewer, landRules, economy: null };
    expect(canEditObject(state, { ...well, owner: 'neighbour' })).toBe(false);
    expect(canEditObject(state, { ...well, owner: viewer.userId })).toBe(true);
  }
});

it('keeps a two-storey cafe on its starting tiles after four turns in Build', () => {
  const cafe = { id: 'c', assetId: 'builtin:cafe', x: 4.5, z: 4, rot: 0, scale: 1, floors: 2, owner: 'builder' };
  useGame.setState({ island: { ...base, grid: { w: 12, h: 12, t: '1'.repeat(144) }, objects: [cafe] }, viewer: { userId: cafe.owner, username: 'builder' }, landRules: false });
  const game = useGame.getState();
  game.startEdit();
  game.select(cafe);
  for (let turn = 1; turn <= 4; turn++) {
    game.rotateSelected();
    expect(useGame.getState().selected?.rot).toBe((turn % 4) * Math.PI / 2);
  }
  expect(useGame.getState().edit?.state.objects).toEqual([cafe]);
});

afterEach(() => {
  useGame.setState(initial, true);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('keeps the local draft and its quote while refreshing the committed island only once', async () => {
  const remote = { ...base, revision: 2, objects: [] };
  const fetch = vi.fn(async (url: string) => Response.json(url === '/api/economy'
    ? { revision: 2, economy: null } : { island: remote }));
  vi.stubGlobal('fetch', fetch);
  useGame.setState({ island: base });
  useGame.getState().startEdit();
  const draft = useGame.getState().edit!;
  await useGame.getState().pollEconomy(true);
  await vi.waitFor(() => expect(useGame.getState().island).toEqual(remote));
  expect(useGame.getState().edit).toBe(draft);
  expect(pendingCost(draft)).toBe(0);
  await useGame.getState().pollEconomy(true);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/economy', '/api/init?preview=1', '/api/economy']);
  useGame.getState().cancelEdit();
  expect(useGame.getState().island?.objects).toEqual([]);
});

it('closes a removed selection and preserves a newer wallet when a refresh finishes late', async () => {
  let finish!: (response: Response) => void;
  const refresh = new Promise<Response>(resolve => { finish = resolve; });
  vi.stubGlobal('fetch', (url: string) => url === '/api/economy' ? Response.json({ revision: 2, economy: null }) : refresh);
  const viewer = { userId: 'curator', username: 'curator' };
  useGame.setState({ island: base, viewer, selected: well, infoOpen: true, businessFor: well.id, wallet: { balance: 5000 } });
  await useGame.getState().pollEconomy(true);
  useGame.setState({ wallet: { balance: 4000 }, owned: ['gen:delivered'] });
  finish(Response.json({ island: { ...base, objects: [], revision: 2 }, viewer, owned: ['gen:bought'], wallet: { balance: 5000 } }));
  await vi.waitFor(() => expect(useGame.getState().island?.revision).toBe(2));
  expect(useGame.getState()).toMatchObject({ selected: null, infoOpen: false, businessFor: null, wallet: { balance: 4000 }, owned: ['gen:delivered', 'gen:bought'] });
});

const studioWell = { ...getBuiltinAsset('builtin:well')!, id: 'gen:shorewell', name: 'Shore well' };
const studioIsland = { ...base, grid: { w: 12, h: 12, t: '1'.repeat(144) } };
const gold = { balance: 75, sandbox: true };
const finishedDesign = { asset: studioWell, gold, charged: 25 };

it('restores a completed receipt on entry without overwriting Gold received while it was loading', async () => {
  let finish!: (response: Response) => void;
  const receipt = new Promise<Response>(resolve => { finish = resolve; });
  const viewer = { userId: 'returning', username: 'returning' };
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/assets/jobs') return receipt;
    if (url === '/api/mail') return Response.json({ threads: [] });
    return Response.json({ island: studioIsland, viewer, owned: ['gen:bought'], gold });
  });
  await useGame.getState().fetchIsland();
  useGame.setState({ gold: { ...gold, balance: 225 } });
  finish(Response.json({ job: { id: 'returned-order', createdAt: 1, prompt: 'Shore well', status: 'ready', result: finishedDesign } }));
  await vi.waitFor(() => expect(useGame.getState().studioJob?.status).toBe('ready'));
  expect(useGame.getState()).toMatchObject({ lastCreated: studioWell, owned: ['gen:bought', studioWell.id], gold: { balance: 225 }, edit: null });
});

it('takes a second and third order while a design is being made, and sends them one after another', async () => {
  const sent: { requestId: string; prompt: string }[] = [];
  const replies: ((response: Response) => void)[] = [];
  vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Promise.resolve(Response.json({ job: null }));
    sent.push(JSON.parse(init.body as string));
    return new Promise<Response>(resolve => { replies.push(resolve); });
  });
  registerAssets([studioWell]);
  useGame.setState({ island: studioIsland, landRules: false, owned: [] });
  const game = useGame.getState();
  const order = (x0: number, prompt: string) => {
    game.startEdit();
    game.setTool('lot');
    game.setLot({ x0, y0: 4, w: 1, d: 1 });
    void game.createOnLot(prompt);
  };
  order(3, 'First well');
  expect(useGame.getState()).toMatchObject({ studioBusy: true, studioQueue: [], edit: { tool: 'hand', lot: null } });
  // The Studio is busy: the next two orders wait on their own lots, and the player keeps building each time.
  order(5, 'Second well');
  order(7, 'Third well');
  expect(sent.map(o => o.prompt)).toEqual(['First well']);
  expect(useGame.getState().studioQueue.map(o => [o.prompt, o.site!.x0])).toEqual([['Second well', 5], ['Third well', 7]]);
  expect(useGame.getState().edit).toMatchObject({ tool: 'hand', lot: null });
  // One can be taken back before its turn.
  game.cancelQueuedDesign(useGame.getState().studioQueue[1].id);
  expect(useGame.getState().studioQueue.map(o => o.prompt)).toEqual(['Second well']);

  const first = useGame.getState().studioJob!;
  replies[0](Response.json({ job: { ...first, status: 'ready', result: finishedDesign } }));
  await vi.waitFor(() => expect(sent.map(o => o.prompt)).toEqual(['First well', 'Second well']));
  // The finished design stays on its lot, to be looked at and set down, while the next one is made.
  expect(useGame.getState()).toMatchObject({ studioBusy: true, studioQueue: [], studioJob: { prompt: 'Second well', site: { x0: 5 } }, studioDone: [{ id: first.id, status: 'ready' }] });
  expect(sent[1].requestId).toBe(useGame.getState().studioJob!.id);
  expect(game.placeStudioAtSite(first.id)).toBe(true);
  expect(useGame.getState().studioDone).toEqual([]);
  game.cancelEdit();

  // A failed design holds the line until it is retried or put away.
  order(9, 'Fourth well');
  const second = useGame.getState().studioJob!;
  replies[1](Response.json({ job: { ...second, status: 'failed', canRetry: true, error: { status: 'error', code: 'generation_failed', message: 'x' } } }));
  await vi.waitFor(() => expect(useGame.getState().studioJob?.status).toBe('failed'));
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(sent).toHaveLength(2);
  game.skipFailedDesign();
  expect(sent.map(o => o.prompt)).toEqual(['First well', 'Second well', 'Fourth well']);
});

it('only replays the original Studio order through a lost acknowledgement and a missing receipt', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout });
  const submissions: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method !== 'POST') return Response.json({}, { status: 404 });
    submissions.push(String(init.body));
    if (submissions.length === 1) throw new TypeError('Connection lost before acknowledgement');
    const id = JSON.parse(submissions[0]!).requestId as string;
    return Response.json({ job: { id, prompt: 'Shore well', createdAt: 1000, status: 'ready', result: finishedDesign } });
  });
  const game = useGame.getState();
  await game.createAsset('Shore well', 'decor');
  expect(useGame.getState()).toMatchObject({ studioBusy: true, studioReconnecting: true });
  await game.createAsset('A different order', 'building');
  expect(submissions).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(submissions).toEqual([submissions[0], submissions[0]]);
  expect(useGame.getState()).toMatchObject({ studioBusy: false, studioReconnecting: false, owned: [studioWell.id], gold });
});

it('keeps the building draft open with its undo history while a design is ordered, and places the result into the same draft', async () => {
  let acknowledge!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { acknowledge = resolve; });
  const post = vi.fn(() => pending);
  vi.stubGlobal('fetch', post);
  registerAssets([studioWell]);
  useGame.setState({ island: studioIsland, landRules: false, owned: [studioWell.id] });
  const game = useGame.getState();
  game.startEdit();
  game.placeAsset('builtin:well');
  expect(game.placeAt(4.5, 4.5)).toBe(true);
  expect(game.placeAt(7.5, 7.5)).toBe(true);
  game.undo();
  const draft = useGame.getState().edit!;
  game.setTool('lot');
  game.setLot({ x0: 4, y0: 4, w: 1, d: 1 });
  const submitted = game.createOnLot('Shore well');
  // Nothing the player was decorating is hidden or parked: the same draft stays on screen and editable.
  expect(useGame.getState()).toMatchObject({ studioSubmitting: true, parkedEdit: null, edit: { tool: 'hand', lot: null, state: draft.state, past: draft.past, future: draft.future } });
  const receipt = useGame.getState().studioJob!;
  acknowledge(Response.json({ job: { ...receipt, status: 'ready', result: finishedDesign } }));
  await submitted;
  expect(useGame.getState().edit!.state).toBe(draft.state);
  useGame.setState({ marketTab: 'land', districtPage: { objectId: well.id }, mailboxOpen: true, ledgerOpen: true, businessFor: well.id, cinematic: true });
  expect(game.placeAsset(studioWell.id)).toBe(true);
  expect(useGame.getState()).toMatchObject({
    marketTab: null, districtPage: null, mailboxOpen: false, ledgerOpen: false, businessFor: null, cinematic: false,
    edit: { tool: 'place', assetId: studioWell.id, state: draft.state, future: draft.future },
  });
  expect(useGame.getState().edit!.state).toBe(draft.state);
  expect(useGame.getState().edit!.past).toBe(draft.past);
  expect(useGame.getState().edit!.future).toHaveLength(1);
  expect(useGame.getState().parkedEdit).toBeNull();
  useGame.setState({ owned: [] });
  expect(game.placeAsset(studioWell.id)).toBe(false);
});

it('stays in Build on submit, leaves the open market alone on delivery, then places only by explicit request', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout });
  const site = { islandId: studioIsland.id, x0: 4, y0: 4, w: 1, d: 1 };
  let id = '';
  let delivered = false;
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      const request = JSON.parse(String(init.body));
      expect(request.site).toEqual(site);
      id = request.requestId;
    }
    return Response.json({ job: { id, site, prompt: 'Shore well', createdAt: 1000, ...(delivered
      ? { status: 'ready', result: finishedDesign } : { status: 'queued' }) } });
  });
  const game = useGame.getState();
  useGame.setState({ island: studioIsland, landRules: false });
  game.startEdit();
  game.setTool('lot');
  game.setLot({ x0: 4, y0: 4, w: 1, d: 1 });
  await game.createOnLot('Shore well');
  expect(useGame.getState().edit).toMatchObject({ tool: 'hand', lot: null });
  game.openMarket('land');
  delivered = true;
  await vi.advanceTimersByTimeAsync(1600);
  expect(useGame.getState()).toMatchObject({ marketTab: 'land', studioResult: null, owned: [studioWell.id], gold });
  expect(game.placeStudioAtSite()).toBe(true);
  expect(useGame.getState()).toMatchObject({ marketTab: null, edit: { tool: 'lot' }, studioResult: studioWell });
  expect(useGame.getState().edit!.state.objects.map(o => o.assetId)).toEqual([well.assetId, studioWell.id]);
  expect(useGame.getState().island!.objects).toEqual([well]);
  expect(game.placeStudioAtSite()).toBe(false);
  game.undo();
  expect(useGame.getState().edit!.state.objects).toEqual([well]);
});

it('keeps the active screen when the original Studio site is occupied, on another island or no longer owned', () => {
  registerAssets([studioWell]);
  const job = { id: 'arrived', createdAt: 1, status: 'ready' as const, prompt: 'Shore well', result: finishedDesign,
    site: { islandId: studioIsland.id, x0: 1, y0: 1, w: 1, d: 1 } };
  useGame.setState({ island: studioIsland, landRules: false, owned: [studioWell.id], studioJob: job, mailboxOpen: true });
  const game = useGame.getState();
  expect(game.placeStudioAtSite()).toBe(false);
  useGame.setState({ studioJob: { ...job, site: { ...job.site, islandId: 'different', x0: 4 } } });
  expect(game.placeStudioAtSite()).toBe(false);
  useGame.setState({ studioJob: { ...job, site: { ...job.site, x0: 4 } }, landRules: true });
  expect(game.placeStudioAtSite()).toBe(false);
  expect(useGame.getState()).toMatchObject({ edit: null, mailboxOpen: true, owned: [studioWell.id] });
  expect(game.placeAsset(studioWell.id)).toBe(true);
});

it('shows a rejected submission at its original site without interrupting another action', async () => {
  let rejectOrder!: (response: Response) => void;
  vi.stubGlobal('fetch', () => new Promise<Response>(resolve => { rejectOrder = resolve; }));
  const game = useGame.getState();
  const lot = { x0: 6, y0: 6, w: 1, d: 1 };
  useGame.setState({ island: studioIsland, landRules: false, gold });
  game.startEdit();
  game.setTool('lot');
  game.setLot(lot);
  const submitting = game.createOnLot('Shore well');
  game.openMailbox();
  rejectOrder(Response.json({ status: 'error', code: 'insufficient_gold', message: 'Not enough Gold.' }, { status: 402 }));
  await submitting;
  expect(useGame.getState()).toMatchObject({
    mailboxOpen: true, edit: { tool: 'hand', lot: null }, studioBusy: false, studioSubmitting: false, gold, owned: [],
    studioJob: { status: 'failed', site: { ...lot, islandId: studioIsland.id }, error: { code: 'insufficient_gold' } },
  });
});

it('replays a lost retry against the same failed receipt without closing the current screen', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout });
  const site = { islandId: studioIsland.id, x0: 4, y0: 4, w: 1, d: 1 };
  const failed = { id: 'retry-this', createdAt: 12, prompt: 'Shore well', status: 'failed' as const, site, canRetry: true };
  const posts: unknown[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method !== 'POST') return Response.json({ job: failed });
    posts.push(JSON.parse(String(init.body)));
    if (posts.length === 1) throw new TypeError('Retry did not reach the server');
    return Response.json({ job: { ...failed, createdAt: 13, status: 'ready', result: finishedDesign } });
  });
  const game = useGame.getState();
  useGame.setState({ island: { ...studioIsland, id: 'another-island' }, studioJob: failed, marketTab: 'mine' });
  await game.retryStudioJob();
  expect(posts).toHaveLength(0);
  useGame.setState({ island: studioIsland });
  await Promise.all([game.retryStudioJob(), game.retryStudioJob()]);
  expect(posts).toHaveLength(1);
  expect(useGame.getState()).toMatchObject({ marketTab: 'mine', studioJob: { site }, studioBusy: true, studioReconnecting: true });
  await vi.advanceTimersByTimeAsync(5000);
  expect(posts).toEqual(Array(2).fill({ requestId: failed.id, retryOf: failed.id, retryFailedAt: failed.createdAt }));
  expect(useGame.getState()).toMatchObject({ marketTab: 'mine', studioJob: { status: 'ready', site }, studioBusy: false, owned: [studioWell.id] });
});

it('orders from the workshop by size without touching the draft, queues while busy, and keeps the draft across a reload', async () => {
  const memory = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k),
  });
  const sent: { prompt: string; footprint: [number, number]; site?: unknown }[] = [];
  vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Promise.resolve(Response.json({ job: null }));
    sent.push(JSON.parse(init.body as string));
    return new Promise<Response>(() => undefined);
  });
  registerAssets([studioWell]);
  useGame.setState({ island: studioIsland, landRules: false, owned: [], viewer: { userId: 'maker', username: 'maker' } });
  const game = useGame.getState();
  game.startEdit();
  game.placeAsset('builtin:well');
  expect(game.placeAt(4.5, 4.5)).toBe(true);
  const draft = useGame.getState().edit!;
  game.openWorkshop();
  expect(useGame.getState()).toMatchObject({ workshopOpen: true, edit: { state: draft.state, past: draft.past } });
  void game.createInWorkshop('A lemon stall', [3, 2], true);
  void game.createInWorkshop('A blue bench', [1, 1], false);
  expect(sent).toEqual([expect.objectContaining({ prompt: 'A lemon stall', footprint: [3, 2], daily: true })]);
  expect(sent[0].site).toBeUndefined();
  // The second order waits its turn even though it has no lot on the island.
  expect(useGame.getState().studioQueue.map(o => [o.prompt, o.site])).toEqual([['A blue bench', undefined]]);
  expect(useGame.getState().edit!.state).toBe(draft.state);
  // The draft is written to this browser shortly after the change and comes back on the next Build.
  await vi.waitFor(() => expect(readDraft('maker', studioIsland.id)?.objects).toHaveLength(2));
  useGame.setState({ edit: null });
  game.startEdit();
  expect(useGame.getState().edit!.state.objects.map(o => o.assetId)).toEqual(['builtin:well', 'builtin:well']);
  expect(useGame.getState().draftRestoredAt).not.toBeNull();
  // Cancel throws it away on purpose.
  game.cancelEdit();
  expect(readDraft('maker', studioIsland.id)).toBeNull();
});