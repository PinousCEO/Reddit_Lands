import type { ApiError, StudioJobDTO, StudioSite } from '../../shared/api/contracts';
import { cleanLot, fitDesignToLot } from '../../shared/assets/custom';
import { pricedDesignFootprint } from '../../shared/economy/benchmarks';
import { EDIT_MARGIN } from '../../shared/world/editor';
import type { AssetDef } from '../../shared/assets/catalog';
import type { Purpose } from '../../shared/assets/purpose';
import { ornamentRemakeId } from '../../shared/assets/ornamentCorrection';
import type { KeyValueStore } from '../ports/kv';
import { DesignProviderError, type AssetGenerator, type DesignReview, type PaymentProvider } from '../ports/providers';
import { canReview, checkDesignFunds, designPurpose, freeDesignAt, generateDesign, issueDesign, loadAssets, quoteDesign, quoteOrnamentCorrection, recoverFittedDesign, reviewDesign, reviewMismatch, reviewUnavailable, revisedPurpose, type Designer, type DesignOrder } from './marketService';
import { hiddenAmong, maskAssets } from './moderationService';
import { getOrCreateIsland } from './islandService';

type Job = {
  id: string; user: Designer; order: DesignOrder; createdAt: number; status: StudioJobDTO['status'];
  purpose?: Purpose; attempt: number; leaseUntil: number; assetId?: string; error?: ApiError;
  requiresReview?: boolean; candidate?: AssetDef; correction?: string;
  /** Only the last visually rejected candidate, available to the next revision of this private order. */
  revisionBase?: AssetDef;
  /** Geometry guidance carried across a player-initiated retry. */
  lastFeedback?: string;
  site?: StudioSite;
};
type Options = {
  kv: KeyValueStore; generator: AssetGenerator; payment: PaymentProvider; now: () => number;
  schedule?: (key: string, delayMs?: number) => Promise<void>;
  /** A check with its own dispatcher must not be picked up by the live scheduler. */
  pendingIndex?: string;
  requireVisualReview?: boolean;
};
const latestKey = (userId: string) => 'studio:latest:' + userId;
const jobKey = (userId: string, id: string) => 'studio:job:' + encodeURIComponent(userId) + ':' + id;
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(id);
const readJob = (raw?: string): Job | undefined => {
  if (!raw) return undefined;
  const job = JSON.parse(raw) as Job;
  // Older receipts may have used the provider's default size. Recover the order
  // from its own description and marker; retry input cannot change it or its price.
  job.order.lot = pricedDesignFootprint(job.order.prompt, cleanLot(job.order.lot), job.site && cleanLot([job.site.w, job.site.d]));
  return job;
};
const readPending = (raw?: string): string[] => raw ? JSON.parse(raw) as string[] : [];
const active = (job: Job) => job.status === 'queued' || job.status === 'generating';
const retryable = (job: Job) => job.status === 'failed' && job.error?.code === 'generation_failed';
const orderInput = (order: DesignOrder) => JSON.stringify([order.prompt, order.category, order.name, order.lot, order.daily, order.correctedFrom]);
const problem = (code: ApiError['code'], message: string): ApiError => ({ status: 'error', code, message });

/** Each job belongs to one player. The durable receipt is also the worker's fencing token. */
export const createStudioJobs = ({ kv, generator, payment, now, schedule, pendingIndex = 'studio:jobs:pending', requireVisualReview = false }: Options) => {
  const present = async (job: Job): Promise<StudioJobDTO> => {
    const visible: StudioJobDTO = { id: job.id, createdAt: job.createdAt, status: job.status, prompt: job.order.prompt, error: job.error, site: job.site };
    if (retryable(job) && await kv.get(latestKey(job.user.id)) === jobKey(job.user.id, job.id)) visible.canRetry = true;
    if (job.status === 'generating') visible.phase = job.candidate ? 'reviewing' : job.correction ? 'revising' : undefined;
    if (job.status === 'ready' && job.assetId) {
      const [designs, hidden, balance, freeAt] = await Promise.all([
        loadAssets(kv, [job.assetId]), hiddenAmong(kv, [job.assetId], job.user.id),
        payment.balance(job.user.id), freeDesignAt(kv, job.user.id, now()),
      ]);
      const [original] = designs;
      if (!original) throw new Error('Stored Studio design missing');
      const edition = await recoverFittedDesign(kv, job.user.id, original, job.order.lot);
      if (edition.id !== original.id) {
        const key = jobKey(job.user.id, job.id);
        const raw = await kv.get(key);
        const current = readJob(raw);
        if (current?.status === 'ready' && current.assetId === original.id) {
          await kv.compareAndSet({ [key]: raw }, { [key]: JSON.stringify({ ...current, assetId: edition.id }) });
        }
        if (hidden.has(original.id)) hidden.add(edition.id);
      }
      const [asset] = maskAssets([edition], hidden, job.user.id);
      visible.result = { asset, charged: job.order.price, gold: { balance, sandbox: payment.sandbox, freeDesignAt: freeAt, ...(payment.packs && { packs: payment.packs }) } };
    }
    return visible;
  };

  const dispatch = async (key: string, delayMs = 0): Promise<void> => {
    if (schedule) {
      try {
        await schedule(key, delayMs);
      } catch (error) {
        // The pending index was already committed. The timer on Reddit redelivers it.
        console.error('Could not schedule Studio job', error);
      }
    } else {
      // Standalone runs in a long-lived Node process, independently of the initiating browser.
      setTimeout(() => { void run(key).catch(error => console.error('Local Studio worker failed', error)); }, delayMs);
    }
  };

  const forget = async (key: string): Promise<void> => {
    for (let attempt = 0; attempt < 12; attempt++) {
      const [pending, receipt] = await kv.getMany([pendingIndex, key]);
      const keys = readPending(pending);
      const job = readJob(receipt);
      if (!keys.includes(key) || (job && active(job))) return;
      // A player may requeue this same receipt while the previous worker is cleaning up.
      if (await kv.compareAndSet({ [pendingIndex]: pending, [key]: receipt }, { [pendingIndex]: JSON.stringify(keys.filter(k => k !== key)) })) return;
    }
    // A later sweep removes a terminal job whose index entry was busy.
  };

  const get = async (userId: string, id?: string): Promise<StudioJobDTO | null> => {
    const key = id === undefined ? await kv.get(latestKey(userId)) : validId(id) ? jobKey(userId, id) : undefined;
    const job = key && readJob(await kv.get(key));
    return job && job.user.id === userId ? present(job) : null;
  };

  const enqueue = async (user: Designer, input: Record<string, unknown>, postId?: string | null): Promise<StudioJobDTO | ApiError> => {
    const id = input.requestId;
    if (!validId(id)) return problem('bad_request', 'Supply a unique design request ID.');
    const key = jobKey(user.id, id), latest = latestKey(user.id);
    let retry: Job | undefined;
    if (input.retryOf !== undefined) {
      const token = input.retryFailedAt;
      if (input.retryOf !== id || typeof token !== 'number' || !Number.isSafeInteger(token) || token < 0) {
        return problem('bad_request', 'Use the receipt for the failed design.');
      }
      retry = readJob(await kv.get(key));
      if (!retry || retry.user.id !== user.id) return problem('not_found', 'Design receipt not found.');
      if (retry.site && retry.site.islandId !== postId) return problem('conflict', 'Open the island where you started this design.');
      if (retry.createdAt > token) return present(retry);
      if (retry.createdAt !== token || !retryable(retry)) return problem('conflict', 'Only a failed design can be retried.');
    }
    // On retry all creation and billing fields come from the private receipt, including an old quoted price.
    const source = retry ? retry.order.correctedFrom : input.remakeOrnament;
    if (source !== undefined && (typeof source !== 'string' || !/^gen:[a-z0-9]{1,22}$/.test(source) || id !== ornamentRemakeId(source))) {
      return problem('bad_request', 'Invalid design correction.');
    }
    if (source === undefined && id.startsWith('ornament_')) return problem('bad_request', 'Reserved design correction ID.');
    let site: StudioSite | undefined = retry?.site;
    if (!retry && input.site !== undefined) {
      const mark = input.site as Partial<StudioSite> | null;
      const size = mark?.w === undefined && mark?.d === undefined ? cleanLot(input.footprint) : cleanLot([mark?.w, mark?.d]);
      if (!postId || !mark || mark.islandId !== postId || !size || source !== undefined ||
          typeof mark.x0 !== 'number' || typeof mark.y0 !== 'number' || !Number.isSafeInteger(mark.x0) || !Number.isSafeInteger(mark.y0)) {
        return problem('bad_request', 'Choose a lot on this island.');
      }
      const [w, d] = size;
      const { grid } = await getOrCreateIsland(kv, postId, now());
      if (mark.x0 < EDIT_MARGIN || mark.y0 < EDIT_MARGIN || mark.x0 + w > grid.w - EDIT_MARGIN || mark.y0 + d > grid.h - EDIT_MARGIN) {
        return problem('bad_request', 'Choose a lot inside this island.');
      }
      // A private construction marker grants no land rights. Placement is checked against the current island on save.
      site = { islandId: postId, x0: mark.x0, y0: mark.y0, w, d };
    }
    const order = typeof source === 'string' ? await quoteOrnamentCorrection(kv, user.id, source) :
      retry?.order ?? await quoteDesign(kv, input, site && [site.w, site.d]);
    if ('ok' in order) return problem(order.code, order.message);
    for (let attempt = 0; attempt < 12; attempt++) {
      const [raw, previousKey, pending] = await kv.getMany([key, latest, pendingIndex]);
      const existing = readJob(raw);
      if (retry) {
        if (!existing || previousKey !== key) return problem('conflict', 'Open your latest design to continue.');
        if (!retryable(existing) || existing.createdAt !== retry.createdAt) return present(existing);
      } else if (existing) {
        if (orderInput(existing.order) !== orderInput(order) || JSON.stringify(existing.site) !== JSON.stringify(site)) return problem('conflict', 'This request ID was used for a different design.');
        if (!order.correctedFrom || existing.status !== 'failed') return present(existing);
      }
      const previous = previousKey && readJob(await kv.get(previousKey));
      if (previous && active(previous)) return problem('conflict', 'A design is already in progress.');
      const createdAt = existing ? Math.max(now(), existing.createdAt + 1) : now();
      const unavailable = await checkDesignFunds(kv, payment, user.id, order, createdAt);
      if (unavailable) return problem(unavailable.code, unavailable.message);
      if (requireVisualReview) {
        const configured = generator.resolve ? await generator.resolve().catch(() => null) : generator;
        if (!configured || !canReview(configured)) return problem('generation_failed', reviewUnavailable);
      }
      const job: Job = {
        id, user, order, site, status: 'queued', createdAt, attempt: 0, leaseUntil: 0,
        requiresReview: existing?.requiresReview, lastFeedback: existing?.lastFeedback,
        ...(existing?.revisionBase && { purpose: existing.purpose, revisionBase: existing.revisionBase }),
      };
      if (!await kv.compareAndSet({ [key]: raw, [latest]: previousKey, [pendingIndex]: pending },
        { [key]: JSON.stringify(job), [latest]: key, [pendingIndex]: JSON.stringify([...new Set([...readPending(pending), key])]) })) continue;
      await dispatch(key);
      return present(job);
    }
    return problem('conflict', 'The Studio is busy. Try submitting again.');
  };

  const run = async (key: string): Promise<void> => {
    const raw = await kv.get(key);
    const job = readJob(raw);
    if (!job || !active(job)) { await forget(key); return; }
    const started = now();
    if (job.leaseUntil > started) return;
    if (job.candidate) job.candidate = fitDesignToLot(job.candidate, job.order.lot);
    if (job.revisionBase) job.revisionBase = fitDesignToLot(job.revisionBase, job.order.lot);
    const fail = async (expected: string, code: ApiError['code'], message: string, rejection?: Extract<DesignReview, { matches: false }>) => {
      const failed: Job = {
        ...job, candidate: undefined, correction: undefined, revisionBase: rejection ? job.candidate : undefined,
        lastFeedback: rejection?.correction ?? job.correction ?? job.lastFeedback,
        purpose: rejection && job.purpose ? revisedPurpose(job.order, job.purpose, rejection.category) : job.purpose,
        status: 'failed', leaseUntil: 0, error: problem(code, message),
      };
      if (await kv.compareAndSet({ [key]: expected }, { [key]: JSON.stringify(failed) })) await forget(key);
    };
    if (job.attempt >= 2) {
      await fail(raw!, 'generation_failed', 'The design service timed out. Your Gold and daily design are still available.');
      return;
    }
    const leased = { ...job, status: 'generating' as const, leaseUntil: started + 90_000, attempt: job.attempt + 1 };
    const running = JSON.stringify(leased);
    if (!await kv.compareAndSet({ [key]: raw }, { [key]: running })) return;
    const advance = async (fields: Partial<Job>) => {
      const next: Job = { ...leased, ...fields, leaseUntil: 0, attempt: 0 };
      if (await kv.compareAndSet({ [key]: running }, { [key]: JSON.stringify(next) })) await dispatch(key);
    };
    if (!schedule) {
      // Local Node workers have no Devvit cron. Recover a stalled invocation even with the tab closed.
      const watchdog = setTimeout(() => { void run(key).catch(error => console.error('Local Studio recovery failed', error)); }, 90_100);
      watchdog.unref();
    }
    try {
      const model = generator.resolve ? await generator.resolve() : generator;
      const needsReview = requireVisualReview || job.requiresReview || !!job.candidate || !model.isMock;
      if (needsReview && !canReview(model)) throw new DesignProviderError(503, false, reviewUnavailable);
      if (!job.purpose) {
        const purpose = await designPurpose(model, job.order);
        await advance({ purpose, requiresReview: needsReview });
        return;
      }
      let asset = job.candidate;
      if (asset) {
        const verdict = await reviewDesign(model, job.order, asset);
        if (!verdict.matches) {
          if (job.correction) await fail(running, 'generation_failed', reviewMismatch(verdict.correction), verdict);
          else await advance({
            purpose: revisedPurpose(job.order, job.purpose, verdict.category),
            correction: verdict.correction, candidate: undefined, revisionBase: asset,
          });
          return;
        }
      } else {
        asset = await generateDesign(kv, model, job.user, job.order, job.purpose, job.correction ?? job.lastFeedback, job.revisionBase);
        if (needsReview) {
          // Persist the unissued geometry so each model call gets a full scheduler invocation.
          await advance({ candidate: asset, revisionBase: undefined, requiresReview: true });
          return;
        }
      }
      if (job.order.correctedFrom) asset.correctedFrom = job.order.correctedFrom;
      const ready: Job = {
        ...leased, candidate: undefined, revisionBase: undefined, correction: undefined, lastFeedback: undefined,
        status: 'ready', assetId: asset.id, leaseUntil: 0,
      };
      const result = await issueDesign(kv, payment, job.user.id, job.order, asset, now(), { key, running, completed: JSON.stringify(ready) });
      if (!result.ok) await fail(running, result.code, result.message);
      else await forget(key);
    } catch (error) {
      console.error('Studio design worker failed', error);
      if (error instanceof DesignProviderError && error.retryable && leased.attempt < 2) {
        const delayMs = 10_000;
        const pending = JSON.stringify({ ...leased, leaseUntil: now() + delayMs });
        if (await kv.compareAndSet({ [key]: running }, { [key]: pending })) await dispatch(key, delayMs);
        return;
      }
      await fail(running, 'generation_failed', error instanceof DesignProviderError
        ? error.playerMessage : 'The Studio could not finish that model. No Gold or daily design was spent. You can retry.');
    }
  };

  const recover = async (): Promise<void> => {
    const keys = readPending(await kv.get(pendingIndex));
    const jobs = await kv.getMany(keys);
    let dispatched = 0;
    for (const [i, key] of keys.entries()) {
      const job = readJob(jobs[i]);
      if (!job || !active(job)) await forget(key);
      else if (job.leaseUntil <= now() && dispatched < 12) {
        await dispatch(key);
        dispatched++;
      }
    }
  };
  return { enqueue, get, run, recover };
};
export type StudioJobs = ReturnType<typeof createStudioJobs>;
