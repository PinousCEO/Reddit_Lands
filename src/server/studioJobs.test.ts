import { describe, expect, it, vi } from 'vitest';
import type { StudioJobDTO } from '../shared/api/contracts';
import { BENCHMARKS, designGold, writtenDesignFootprint } from '../shared/economy/benchmarks';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { ornamentRemakeId } from '../shared/assets/ornamentCorrection';
import { createApi } from './app';
import { createMemoryKv } from './adapters/memoryKv';
import { createMockGenerator, createSandboxGold } from './adapters/providers';
import { DesignProviderError, type AssetGenerator, type DesignReview } from './ports/providers';
import { createStudioJobs, STUDIO_HANDOVER_MS, studioNextKey } from './services/studioJobs';
import { ownedAssetIds } from './services/marketService';

const request = { requestId: 'test_123456', prompt: 'a pink flower pot', footprint: [2, 2] };
const user = { id: 't2_owner', name: 'owner' };
const fixture = (generator: AssetGenerator = createMockGenerator()) => {
  const kv = createMemoryKv();
  const payment = createSandboxGold(kv);
  const clock = { time: Date.UTC(2026, 10, 30) };
  const scheduled: string[] = [];
  const options = { kv, generator, payment, now: () => clock.time, schedule: async (key: string) => { scheduled.push(key); } };
  const jobs = createStudioJobs(options);
  const api = createApi({ ...options, studioJobs: jobs, getContext: req => ({
    userId: req.headers.get('user'), username: 'owner', subredditName: 'test', postId: 't3_test',
  }) });
  const submit = (input: Record<string, unknown> = request) => api.request('/assets/jobs', {
    method: 'POST', headers: { user: user.id, 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
  const get = (id = '', player = user.id) => api.request('/assets/jobs' + id, { headers: { user: player } });
  return { kv, clock, payment, jobs, options, api, submit, get, scheduled };
};

describe('durable Studio design jobs', () => {
  it('uses the written or marked dimensions during generation, review, retry and issue even if the provider returns a larger cafe', async () => {
    const generate = vi.fn<AssetGenerator['generate']>().mockRejectedValueOnce(new Error('interrupted')).mockResolvedValue({
      footprint: [5, 3], volumes: [{ shape: 'box', size: [5, 3], roof: { overhang: .4 } }],
    });
    const review = vi.fn<NonNullable<AssetGenerator['review']>>().mockResolvedValue({ matches: true });
    const f = fixture({ ...createMockGenerator(), isMock: false, generate, review });
    const site = { islandId: 't3_test', x0: 8, y0: 9, w: 4, d: 3 };
    const initial = (await (await f.submit({ ...request, prompt: '오션뷰 카페', category: 'building', footprint: [5, 3], site })).json()).job as StudioJobDTO;
    expect(initial.site).toEqual(site);
    const key = f.scheduled[0];
    await f.jobs.run(key);
    await f.jobs.run(key);
    const legacy = JSON.parse((await f.kv.get(key))!);
    expect(legacy.status).toBe('failed');
    // An old receipt can disagree with its site. The retry must use the receipt's site.
    legacy.order.lot = [5, 3];
    await f.kv.set(key, JSON.stringify(legacy));
    await f.submit({ requestId: initial.id, retryOf: initial.id, retryFailedAt: initial.createdAt, footprint: [5, 5] });
    for (let i = 0; i < 3; i++) await f.jobs.run(key);
    expect(generate.mock.calls.map(args => args[2])).toEqual([[4, 3], [4, 3]]);
    expect(review.mock.calls[0][1]).toMatchObject({ footprint: [4, 3], blueprint: { footprint: [4, 3] } });
    const ready = await f.jobs.get(user.id);
    expect(ready).toMatchObject({ site, status: 'ready', result: { charged: designGold('오션뷰 카페', [4, 3]), asset: { footprint: [4, 3] } } });
    // Unmarked object creation must also honor dimensions typed by the player.
    const res = await f.api.request('/assets/create', { method: 'POST', headers: { user: user.id, 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: '４×３ 카페', category: 'building' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ charged: designGold('카페', [4, 3]), asset: { footprint: [4, 3] } });
  });

  it('keeps measurements of features, nearby buildings, three-dimensional boxes and drivetrains out of the lot quote', () => {
    for (const prompt of ['cafe with a 3x2 window', 'cafe near a 4x3 hotel', '4x4 off-road SUV', 'a 4x3x2 block', 'a 4.5x3 block', 'a model X4x3', '4x3 창문을 단 카페']) {
      expect(writtenDesignFootprint(prompt)).toBeUndefined();
    }
    expect(writtenDesignFootprint('cafe with a 4 by 3 tile footprint')).toEqual([4, 3]);
    expect(writtenDesignFootprint('4칸 × 3칸 카페')).toEqual([4, 3]);
  });

  it('fits an older pending candidate before the reviewer sees it and issues the reviewed geometry once', async () => {
    const review = vi.fn<NonNullable<AssetGenerator['review']>>().mockResolvedValue({ matches: true });
    const f = fixture({ ...createMockGenerator(), isMock: false, review });
    await f.submit({ ...request, prompt: '4×3 카페', category: 'building', footprint: [5, 3] });
    const key = f.scheduled[0];
    await f.jobs.run(key);
    await f.jobs.run(key);
    const old = JSON.parse((await f.kv.get(key))!);
    old.order.lot = [5, 3];
    old.candidate.footprint = [5, 3];
    old.candidate.blueprint.footprint = [5, 3];
    old.candidate.blueprint.volumes[0].size = [5, 3];
    await f.kv.set(key, JSON.stringify(old));
    await Promise.all([f.jobs.run(key), f.jobs.run(key)]);
    expect(review).toHaveBeenCalledTimes(1);
    const reviewed = review.mock.calls[0][1];
    expect(reviewed).toMatchObject({ footprint: [4, 3], blueprint: { footprint: [4, 3] } });
    expect(reviewed.blueprint!.volumes[0].size[0]).toBe(4);
    expect((await f.jobs.get(user.id))!.result!.asset).toEqual(reviewed);
  });

  it('retains the private marked site across retries, worker phases and reloads', async () => {
    const f = fixture();
    const site = { islandId: 't3_test', x0: 8, y0: 9, w: 2, d: 2 };
    expect((await f.submit({ ...request, site: { ...site, islandId: 'a_different_post' } })).status).toBe(400);
    expect((await f.submit({ ...request, site: { ...site, x0: 0.5 } })).status).toBe(400);
    expect((await f.submit({ ...request, site: { ...site, y0: 2000 } })).status).toBe(400);
    expect(f.scheduled).toHaveLength(0);
    const order = { ...request, site };
    expect(await (await f.submit(order)).json()).toMatchObject({ job: { site, status: 'queued' } });
    expect((await f.submit(order)).status).toBe(202);
    expect((await f.submit({ ...order, site: { ...site, x0: 7 } })).status).toBe(409);
    const restarted = createStudioJobs(f.options);
    await restarted.run(f.scheduled[0]);
    expect(await restarted.get(user.id)).toMatchObject({ site, status: 'generating' });
    await restarted.run(f.scheduled[0]);
    expect(await (await f.get()).json()).toMatchObject({ job: { site, status: 'ready' } });
    expect((await f.get('/' + request.requestId, 'another-player')).status).toBe(404);
  });

  it('reviews the sanitized model on a separate delivery, rebuilds a rejected subject and issues only its approved replacement', async () => {
    const mock = createMockGenerator();
    const correction = 'Use the broad flat face and two posts of a freestanding sign.';
    const review = vi.fn<NonNullable<AssetGenerator['review']>>()
      .mockResolvedValueOnce({ matches: false, category: 'decor', correction })
      .mockResolvedValueOnce({ matches: true });
    const generate = vi.fn(mock.generate);
    const f = fixture({ ...mock, name: 'vision-fixture', isMock: false, classify: async () => ({ category: 'building' }), generate, review });
    const brief = { ...request, prompt: 'a sign for a cafe' };
    await f.submit(brief);
    const key = f.scheduled[0];
    await f.jobs.run(key);
    await f.jobs.run(key);
    expect(review).not.toHaveBeenCalled();
    expect(await f.jobs.get(user.id)).toMatchObject({ status: 'generating', phase: 'reviewing' });
    expect(await ownedAssetIds(f.kv, user.id)).toEqual([]);
    const recovered = createStudioJobs(f.options);
    await Promise.all([recovered.run(key), recovered.run(key)]);
    expect(review.mock.calls[0][0]).toBe(brief.prompt);
    const first = review.mock.calls[0][1];
    expect(first.blueprint?.volumes?.length).toBeGreaterThan(0);
    expect(await f.kv.get('asset:' + first.id)).toBeUndefined();
    expect(await recovered.get(user.id)).toMatchObject({ phase: 'revising' });
    await recovered.run(key);
    expect(generate).toHaveBeenLastCalledWith(brief.prompt, 'decor', [2, 2], correction, first);
    expect(await f.payment.balance(user.id)).toBe(100);
    await Promise.all([recovered.run(key), recovered.run(key)]);
    const job = await recovered.get(user.id);
    const approved = review.mock.calls[1][1];
    expect(approved.recipe?.parts.length).toBeGreaterThan(0);
    expect(job).toMatchObject({ status: 'ready', result: { asset: { id: approved.id, recipe: approved.recipe, visualReview: { model: 'vision-fixture' } } } });
    expect(await ownedAssetIds(f.kv, user.id)).toEqual([approved.id]);
    expect(await f.payment.balance(user.id)).toBe(100 - job!.result!.charged);
    expect(review).toHaveBeenCalledTimes(2);
    expect(await f.kv.get(key)).not.toContain('"candidate"');
  });

  it('preserves both payment options on repeated visual mismatch or reviewer failure, including the synchronous route', async () => {
    const reject: DesignReview = { matches: false, category: 'decor', correction: 'Model the indicated freestanding board.' };
    const review = vi.fn<NonNullable<AssetGenerator['review']>>().mockResolvedValue(reject);
    const f = fixture({ ...createMockGenerator(), isMock: false, review });
    await f.submit({ ...request, prompt: 'a sign', daily: true });
    const key = f.scheduled[0];
    for (let i = 0; i < 5; i++) await f.jobs.run(key);
    expect(await f.jobs.get(user.id)).toMatchObject({ status: 'failed', canRetry: true, error: {
      code: 'generation_failed', message: expect.stringContaining(reject.correction),
    } });
    expect(review).toHaveBeenCalledTimes(2);
    for (const unavailable of [false, true]) {
      if (unavailable) review.mockRejectedValueOnce(new Error('review unavailable'));
      const result = await f.api.request('/assets/create', { method: 'POST', headers: { user: user.id, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'a sign', category: 'decor' }) });
      expect(result.status).toBe(502);
    }
    expect(await f.kv.get('studio:daily:' + user.id)).toBeUndefined();
    expect(await f.payment.balance(user.id)).toBe(100);
    expect(await ownedAssetIds(f.kv, user.id)).toEqual([]);
  });

  it.each([false, true])('restores the failed private order and charges once after concurrent retries (daily=%s)', async daily => {
    const feedback = 'Give the freestanding sign a wide face and two supports.';
    const reject: DesignReview = { matches: false, category: 'decor', correction: feedback };
    const review = vi.fn<NonNullable<AssetGenerator['review']>>()
      .mockResolvedValueOnce(reject).mockResolvedValueOnce(reject).mockResolvedValue({ matches: true });
    const generate = vi.fn(createMockGenerator().generate);
    const f = fixture({ ...createMockGenerator(), isMock: false, generate, review });
    const site = { islandId: 't3_test', x0: 8, y0: 9, w: 2, d: 2 };
    const input = { ...request, prompt: 'a sign', category: 'decor', name: 'Village notice', site, daily };
    const initial = (await (await f.submit(input)).json()).job as StudioJobDTO;
    const key = f.scheduled[0];
    for (let i = 0; i < 5; i++) await f.jobs.run(key);
    const failed = (await (await f.get()).json()).job as StudioJobDTO;
    expect(failed).toMatchObject({ status: 'failed', createdAt: initial.createdAt, canRetry: true });
    const rejectedModel = review.mock.calls.at(-1)![1];
    expect(failed).not.toHaveProperty('revisionBase');
    const retry = { requestId: failed.id, retryOf: failed.id, retryFailedAt: failed.createdAt,
      prompt: 'a mansion', daily: !daily, price: -50, name: 'Changed', site: {} };
    expect(await f.jobs.enqueue({ id: 't2_guest', name: 'guest' }, retry, site.islandId)).toMatchObject({ code: 'not_found' });
    expect(await f.jobs.enqueue(user, retry, 'another_island')).toMatchObject({ code: 'conflict' });
    expect((await f.submit({ ...retry, retryFailedAt: failed.createdAt + 10 })).status).toBe(409);
    const deliveries = f.scheduled.length;
    const [a, b] = await Promise.all([f.submit(retry), f.submit(retry)]);
    const retried = (await a.json()).job as StudioJobDTO;
    expect((await b.json()).job).toEqual(retried);
    expect(retried).toMatchObject({ id: failed.id, prompt: input.prompt, site, status: 'queued' });
    expect(retried.createdAt).toBeGreaterThan(failed.createdAt);
    expect(f.scheduled).toHaveLength(deliveries + 1);
    for (let i = 0; i < 3; i++) await f.jobs.run(key);
    expect(generate).toHaveBeenLastCalledWith(input.prompt, input.category, request.footprint, feedback, rejectedModel);
    const ready = (await (await f.get()).json()).job as StudioJobDTO;
    // A sign is fitted to its shape: it pays for the ground it takes, never more than the 2 x 2 quote.
    const charged = daily ? 0 : Math.min(designGold(input.prompt, request.footprint), designGold(input.prompt, ready.result!.asset.footprint));
    expect(ready).toMatchObject({ status: 'ready', result: { charged, asset: { name: input.name } } });
    expect((await (await f.submit(retry)).json()).job).toEqual(ready);
    expect(await f.kv.get(key)).not.toContain('"revisionBase"');
    expect(await ownedAssetIds(f.kv, user.id)).toEqual([ready.result!.asset.id]);
    expect(await f.payment.balance(user.id)).toBe(100 - charged);
    expect(!!await f.kv.get('studio:daily:' + user.id)).toBe(daily);
  });

  it('keeps a replayed retry from restarting a second failure', async () => {
    const generate = vi.fn(async () => { throw new Error('generation interrupted'); });
    const f = fixture({ ...createMockGenerator(), generate });
    const initial = (await (await f.submit()).json()).job as StudioJobDTO;
    const key = f.scheduled[0];
    await f.jobs.run(key);
    await f.jobs.run(key);
    const firstRetry = { requestId: initial.id, retryOf: initial.id, retryFailedAt: initial.createdAt };
    const queued = (await (await f.submit(firstRetry)).json()).job as StudioJobDTO;
    await f.jobs.run(key);
    await f.jobs.run(key);
    const count = f.scheduled.length;
    expect((await (await f.submit(firstRetry)).json()).job).toMatchObject({ status: 'failed', canRetry: true, createdAt: queued.createdAt });
    expect(f.scheduled).toHaveLength(count);
    expect(generate).toHaveBeenCalledTimes(2);
    expect((await f.submit({ ...firstRetry, retryFailedAt: queued.createdAt })).status).toBe(202);
    expect(f.scheduled).toHaveLength(count + 1);
  });

  it('keeps a requeued receipt recoverable if the previous attempt is still removing its pending entry', async () => {
    const mock = createMockGenerator();
    const generate = vi.fn(mock.generate).mockRejectedValueOnce(new Error('generation interrupted'));
    const f = fixture({ ...mock, generate });
    const job = (await (await f.submit()).json()).job as StudioJobDTO;
    const key = f.scheduled[0];
    const index = 'studio:jobs:pending';
    const commit = f.kv.compareAndSet;
    let retried = false;
    f.kv.compareAndSet = async (expected, writes, deletes) => {
      if (!retried && writes[index] === '[]') {
        retried = true;
        const response = await f.submit({ requestId: job.id, retryOf: job.id, retryFailedAt: job.createdAt });
        expect((await response.json()).job.status).toBe('queued');
      }
      return commit(expected, writes, deletes);
    };
    await f.jobs.run(key);
    await f.jobs.run(key);
    expect(retried).toBe(true);
    expect(await f.kv.get(index)).toEqual(JSON.stringify([key]));
    f.scheduled.length = 0;
    await f.jobs.recover();
    expect(f.scheduled).toEqual([key]);
    await f.jobs.run(key);
    await f.jobs.run(key);
    expect((await f.jobs.get(user.id))?.status).toBe('ready');
    expect(await f.kv.get(index)).toBe('[]');
  });

  it('requires an available reviewer on the production API and cannot switch a pending real design to templates', async () => {
    const mock = createMockGenerator();
    let active: AssetGenerator = mock;
    const provider = { ...mock, resolve: async () => active };
    const f = fixture(provider);
    const api = createApi({ ...f.options, requireVisualReview: true, getContext: () => ({ userId: user.id, username: user.name, postId: 'test', subredditName: 'test' }) });
    expect(await (await api.request('/market')).json()).toMatchObject({ generator: null });
    const send = (path: string) => api.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
    expect((await send('/assets/jobs')).status).toBe(502);
    expect((await send('/assets/create')).status).toBe(502);
    active = { ...mock, isMock: false, review: async () => ({ matches: true }) };
    await f.submit();
    await f.jobs.run(f.scheduled[0]);
    await f.jobs.run(f.scheduled[0]);
    expect(await f.jobs.get(user.id)).toMatchObject({ phase: 'reviewing' });
    active = mock;
    await f.jobs.run(f.scheduled[0]);
    expect(await f.jobs.get(user.id)).toMatchObject({ status: 'failed' });
    expect(await f.payment.balance(user.id)).toBe(100);
    expect(await ownedAssetIds(f.kv, user.id)).toEqual([]);
  });

  it('remakes an earlier shop-shaped ornament once for its original creator, even with zero Gold and a used daily pass', async () => {
    const provider = createMockGenerator();
    const generate = vi.fn(provider.generate).mockRejectedValueOnce(new Error('temporary interruption'));
    const f = fixture({ ...provider, generate });
    const source = 'gen:legacy';
    const original = { ...getBuiltinAsset('builtin:cafe')!, id: source, creatorId: user.id, name: 'Legacy shop',
      prompt: '목재 글라디우스 장신구', benchmarkVersion: BENCHMARKS.version };
    const stored = JSON.stringify(original);
    await f.kv.set('asset:' + source, stored);
    await f.kv.set('owned:' + user.id, JSON.stringify([source]));
    await f.kv.set('gold:' + user.id, '0');
    const pass = JSON.stringify({ day: Math.floor(f.clock.time / 86_400_000), until: f.clock.time + 60_000 });
    await f.kv.set('studio:daily:' + user.id, pass);
    const correction = { requestId: ornamentRemakeId(source), remakeOrnament: source, prompt: 'different prompt', price: -100 };
    const guest = await f.jobs.enqueue({ id: 't2_guest', name: 'guest' }, correction);
    expect(guest).toMatchObject({ status: 'error', code: 'forbidden' });
    expect((await f.submit({ ...correction, requestId: 'any_other_id' })).status).toBe(400);
    await f.submit(correction);
    const key = f.scheduled[0];
    await f.jobs.run(key);
    await f.jobs.run(key);
    expect((await (await f.get()).json()).job.status).toBe('failed');
    await Promise.all([f.submit(correction), f.submit(correction)]);
    await f.jobs.run(key);
    await f.jobs.run(key);
    const ready = (await (await f.submit(correction)).json()).job as StudioJobDTO;
    expect(ready).toMatchObject({ status: 'ready', prompt: original.prompt, result: { charged: 0,
      asset: { category: 'decor', correctedFrom: source, footprint: [1, 1] } } });
    expect(await ownedAssetIds(f.kv, user.id)).toEqual([source, ready.result!.asset.id]);
    expect(await f.kv.get('asset:' + source)).toBe(stored);
    expect(await f.payment.balance(user.id)).toBe(0);
    expect(await f.kv.get('studio:daily:' + user.id)).toBe(pass);
    expect(generate).toHaveBeenCalledTimes(2);
    await f.kv.set('asset:' + source, JSON.stringify({ ...original, prompt: '장신구를 파는 상점' }));
    expect((await f.submit(correction)).status).toBe(403);
  });

  it('returns a receipt before any model call, resumes from storage, ignores duplicate deliveries, and charges once', async () => {
    const base = createMockGenerator();
    const generate = vi.fn(base.generate), classify = vi.fn(base.classify!);
    const f = fixture({ ...base, generate, classify });
    const receipt = await f.submit();
    expect(receipt.status).toBe(202);
    expect(await receipt.json()).toMatchObject({ job: { id: request.requestId, prompt: request.prompt, status: 'queued' } });
    expect(classify).not.toHaveBeenCalled();
    const dupe = await f.submit();
    expect(dupe.status).toBe(202);
    expect(f.scheduled).toHaveLength(1);
    expect((await f.submit({ ...request, prompt: 'a house' })).status).toBe(409);
    expect((await f.submit({ ...request, requestId: 'other_123456' })).status).toBe(409);
    expect((await f.get('/' + request.requestId, 't2_guest')).status).toBe(404);
    expect((await f.api.request('/assets/jobs')).status).toBe(401);
    const worker = createStudioJobs(f.options);
    const key = f.scheduled[0];
    await Promise.all([worker.run(key), worker.run(key)]);
    expect(classify).toHaveBeenCalledTimes(1);
    expect((await (await f.get()).json()).job.status).toBe('generating');
    await Promise.all([worker.run(key), worker.run(key)]);
    expect(generate).toHaveBeenCalledTimes(1);
    const ready = (await (await f.get()).json()).job as StudioJobDTO;
    expect(ready.status).toBe('ready');
    const quote = designGold(request.prompt, request.footprint);
    expect(ready.result!.charged).toBe(quote);
    expect(await f.payment.balance(user.id)).toBe(100 - quote);
    expect(await ownedAssetIds(f.kv, user.id)).toEqual([ready.result!.asset.id]);
    expect(await (await f.submit()).json()).toEqual({ job: ready });
    await f.kv.set('hidden:' + ready.result!.asset.id, '1');
    expect((await (await f.get()).json()).job.result.asset.hidden).toBe(true);
  });

  it('keeps waiting orders on the server and starts the next one itself when a design is issued, with the game closed', async () => {
    const f = fixture();
    const order = (id: string, prompt: string) => ({ id, prompt, createdAt: 1, price: 10, body: JSON.stringify({ requestId: id, prompt, footprint: [1, 1] }) });
    const line = (orders: unknown[]) => f.api.request('/assets/backlog', { method: 'POST', headers: { user: user.id, 'content-type': 'application/json' }, body: JSON.stringify({ orders }) });
    const read = async () => await (await f.api.request('/assets/backlog', { headers: { user: user.id } })).json();
    const keyOf = (id: string) => 'studio:job:' + encodeURIComponent(user.id) + ':' + id;
    const finish = async (id: string) => { for (let i = 0; i < 4; i++) await f.jobs.run(keyOf(id)); };
    const started = () => [...new Set(f.scheduled)];
    expect((await f.submit({ requestId: 'first_123456', prompt: 'a stone lantern', footprint: [1, 1] })).status).toBe(202);
    // Two more ordered while the first is being made; then the player closes the game.
    expect((await line([order('second_123456', 'a wooden bench'), order('third_1234567', 'a flower box')])).status).toBe(200);
    expect((await read()).orders.map((o: { id: string }) => o.id)).toEqual(['second_123456', 'third_1234567']);
    expect((await f.api.request('/assets/backlog', { headers: { user: 't2_guest' } }).then(r => r.json())).orders).toEqual([]);
    await finish('first_123456');
    // An open game sends the next order itself within seconds, so the server leaves the line alone for a while...
    expect(started()).toEqual([keyOf('first_123456'), studioNextKey(user.id)]);
    f.clock.time += STUDIO_HANDOVER_MS / 2;
    await f.jobs.run(studioNextKey(user.id));
    expect((await f.jobs.get(user.id))?.id).toBe('first_123456');
    // ...and once nothing has come for that long, the game is closed: the server starts the second order itself.
    f.clock.time += STUDIO_HANDOVER_MS / 2;
    await f.jobs.run(studioNextKey(user.id));
    expect(started()).toEqual([keyOf('first_123456'), studioNextKey(user.id), keyOf('second_123456')]);
    expect((await f.jobs.get(user.id))?.id).toBe('second_123456');
    expect((await read()).orders.map((o: { id: string }) => o.id)).toEqual(['third_1234567']);
    await finish('second_123456');
    f.clock.time += STUDIO_HANDOVER_MS;
    await f.jobs.run(studioNextKey(user.id));
    await finish('third_1234567');
    const back = await read();
    expect(back.orders).toEqual([]);
    expect(back.started.map((j: StudioJobDTO) => [j.id, j.status])).toEqual([['second_123456', 'ready'], ['third_1234567', 'ready']]);
    // A game that still holds the old line and sends the second order gets the same finished job: no second charge.
    const balance = await f.payment.balance(user.id);
    const again = await f.submit({ requestId: 'second_123456', prompt: 'a wooden bench', footprint: [1, 1] });
    expect((await again.json()).job).toMatchObject({ id: 'second_123456', status: 'ready' });
    expect(await f.payment.balance(user.id)).toBe(balance);
    expect(await ownedAssetIds(f.kv, user.id)).toHaveLength(3);
    // Once the game has announced them, they are not announced again.
    await f.api.request('/assets/backlog/seen', { method: 'POST', headers: { user: user.id, 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['second_123456', 'third_1234567'] }) });
    expect((await read()).started).toEqual([]);
  });

  it('keeps an order it cannot pay for at the front of the line instead of starting or dropping it', async () => {
    const f = fixture();
    const first = { requestId: 'first_123456', prompt: 'a stone lantern', footprint: [1, 1] };
    await f.submit(first);
    await f.api.request('/assets/backlog', { method: 'POST', headers: { user: user.id, 'content-type': 'application/json' },
      body: JSON.stringify({ orders: [{ id: 'second_123456', prompt: 'a wooden bench', createdAt: 1, body: JSON.stringify({ requestId: 'second_123456', prompt: 'a wooden bench', footprint: [1, 1] }) }] }) });
    // Spend everything but the first design's price elsewhere.
    await f.payment.charge(user.id, (await f.payment.balance(user.id)) - designGold(first.prompt, first.footprint));
    for (let i = 0; i < 4; i++) await f.jobs.run(f.scheduled[0]);
    expect(await f.jobs.get(user.id)).toMatchObject({ id: 'first_123456', status: 'ready' });
    expect(await f.payment.balance(user.id)).toBe(0);
    f.clock.time += STUDIO_HANDOVER_MS;
    await f.jobs.run(studioNextKey(user.id));
    expect(await f.jobs.get(user.id)).toMatchObject({ id: 'first_123456', status: 'ready' });
    const line = await (await f.api.request('/assets/backlog', { headers: { user: user.id } })).json();
    expect(line.orders.map((o: { id: string }) => o.id)).toEqual(['second_123456']);
    expect(line.started).toEqual([]);
  });

  it('holds the waiting line behind a failed design and refuses malformed lines', async () => {
    const generate = vi.fn<AssetGenerator['generate']>().mockRejectedValue(new Error('rejected design'));
    const f = fixture({ ...createMockGenerator(), generate });
    const order = (id: string, prompt: string, footprint = [1, 1]) => ({ id, prompt, createdAt: 1, body: JSON.stringify({ requestId: id, prompt, footprint }) });
    const line = (orders: unknown[]) => f.api.request('/assets/backlog', { method: 'POST', headers: { user: user.id, 'content-type': 'application/json' }, body: JSON.stringify({ orders }) });
    await f.submit({ requestId: 'first_123456', prompt: 'a stone lantern', footprint: [1, 1] });
    await line([order('second_123456', 'a wooden bench')]);
    for (let i = 0; i < 4; i++) await f.jobs.run(f.scheduled[0]);
    expect((await f.jobs.get(user.id))?.status).toBe('failed');
    expect(new Set(f.scheduled).size).toBe(1);
    expect((await (await f.api.request('/assets/backlog', { headers: { user: user.id } })).json()).orders).toHaveLength(1);
    // Invalid lines are refused whole.
    expect((await line([{ id: 'bad', body: '{}' }])).status).toBe(400);
    expect((await line([order('retry_1234567', 'x'), order('retry_1234567', 'x')].map(o => ({ ...o, body: JSON.stringify({ requestId: o.id, prompt: 'x', retryOf: o.id }) })))).status).toBe(400);
    expect((await line(Array.from({ length: 6 }, (_, i) => order('many_12345' + i, 'a bench')))).status).toBe(400);
  });

  it('keeps Gold and the daily pass on failure and makes no generation call if the player already lacks funds', async () => {
    const generate = vi.fn(async () => { throw new Error('rejected design'); });
    const f = fixture({ ...createMockGenerator(), generate });
    for (const daily of [false, true]) {
      await f.submit({ ...request, daily, requestId: 'request_' + daily });
      const key = f.scheduled.at(-1)!;
      await f.jobs.run(key);
      await f.jobs.run(key);
      expect((await (await f.get()).json()).job).toMatchObject({ status: 'failed', error: { code: 'generation_failed' } });
    }
    expect(await f.payment.balance(user.id)).toBe(100);
    expect(await f.kv.get('studio:daily:' + user.id)).toBeUndefined();
    expect(await ownedAssetIds(f.kv, user.id)).toEqual([]);
    await f.kv.set('gold:' + user.id, '0');
    expect((await f.submit()).status).toBe(402);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('retries a busy model under the same receipt, after a pause, and delivers one paid design', async () => {
    const base = createMockGenerator();
    const generate = vi.fn(base.generate).mockRejectedValueOnce(new DesignProviderError(429, true, 'Service busy.'));
    const f = fixture({ ...base, generate });
    await f.submit();
    const key = f.scheduled[0];
    await f.jobs.run(key);
    await f.jobs.run(key);
    expect((await (await f.get()).json()).job).toMatchObject({ id: request.requestId, status: 'generating' });
    expect(await f.payment.balance(user.id)).toBe(100);
    await f.jobs.run(key);
    expect(generate).toHaveBeenCalledTimes(1);
    f.clock.time += 15_000;
    await Promise.all([f.jobs.run(key), f.jobs.run(key)]);
    expect(generate).toHaveBeenCalledTimes(2);
    expect((await (await f.get()).json()).job).toMatchObject({ id: request.requestId, status: 'ready' });
    expect(await ownedAssetIds(f.kv, user.id)).toHaveLength(1);
    expect(await f.payment.balance(user.id)).toBe(100 - designGold(request.prompt, request.footprint));
  });

  it('recovers a worker that disappeared and prevents the late worker from issuing another design', async () => {
    const base = createMockGenerator();
    let acknowledge!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { acknowledge = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const generate = vi.fn(base.generate).mockImplementationOnce(async (...args) => {
      acknowledge(); await held; return base.generate(...args);
    });
    const f = fixture({ ...base, generate });
    await f.submit({ ...request, daily: true });
    const key = f.scheduled[0];
    await f.jobs.run(key);
    const late = f.jobs.run(key);
    await started;
    f.clock.time += 90_001;
    const fresh = createStudioJobs(f.options);
    await fresh.recover();
    expect(f.scheduled).toHaveLength(3);
    await fresh.run(key);
    release();
    await late;
    expect(await fresh.get(user.id)).toMatchObject({ status: 'ready', result: { charged: 0 } });
    expect(await ownedAssetIds(f.kv, user.id)).toHaveLength(1);
    expect((await f.submit({ ...request, requestId: 'second_free', daily: true })).status).toBe(403);
    const recoveredCount = f.scheduled.length;
    await fresh.recover();
    expect(f.scheduled).toHaveLength(recoveredCount);
  });
  it('charges what the issued piece measures when it comes out smaller than the ordered lot, never the bigger quote', async () => {
    const f = fixture();
    const order = { requestId: 'small_piece', prompt: 'a sign', category: 'decor', footprint: [2, 2] };
    expect((await f.submit(order)).status).toBe(202);
    for (let i = 0; i < 4; i++) await f.jobs.run(f.scheduled[0]);
    const job = await f.jobs.get(user.id);
    expect(job?.status).toBe('ready');
    const made = job!.result!.asset.footprint;
    expect(made[0] * made[1]).toBeLessThan(4);
    const charged = designGold(order.prompt, made);
    expect(charged).toBeLessThan(designGold(order.prompt, [2, 2]));
    expect(job!.result!.charged).toBe(charged);
    expect(await f.payment.balance(user.id)).toBe(100 - charged);
    // The synchronous route charges the same way.
    const res = await f.api.request('/assets/create', { method: 'POST', headers: { user: user.id, 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: order.prompt, category: 'decor', footprint: [2, 2] }) });
    const body = await res.json() as { charged: number; asset: { footprint: [number, number] } };
    expect(body.charged).toBe(designGold(order.prompt, body.asset.footprint));
    expect(await f.payment.balance(user.id)).toBe(100 - charged - body.charged);
  });
});
