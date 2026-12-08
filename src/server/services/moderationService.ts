import type { BusinessDTO, EconomyDTO, IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset, isBuiltinAsset, type AssetDef } from '../../shared/assets/catalog';
import { ASSET_ID_PATTERN } from '../../shared/assets/custom';
import type { KeyValueStore } from '../ports/kv';
import { loadAssets, moderationDesignId, type ServiceError } from './marketService';

/**
 * Player-made content can be reported. A report hides the design for the
 * reporter at once; when enough different players have reported it, it is
 * hidden for everyone (except its creator, who is told) until a person has
 * looked at it. Hidden means: a neutral covered shape instead of the model,
 * and no player-written names. The rules still see the real design, so
 * nothing about footprints, land or money changes.
 *
 * Storage: report:{assetId}:{userId} (one per player), reports:{assetId}
 * (count), hidden:{assetId}, myhidden:{userId} (JSON array of ids).
 */

export const REPORT_REASONS = ['offensive', 'sexual', 'hate', 'spam', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
/** Different players it takes to hide a design for everyone. */
export const REPORTS_TO_HIDE = 3;
const MAX_PERSONAL = 300;

const fail = (code: ServiceError['code'], message: string): ServiceError => ({ ok: false, code, message });

const personal = (raw: string | undefined): string[] => {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

export type ReportResult = { ok: true; hiddenForAll: boolean } | ServiceError;

export const reportAsset = async (kv: KeyValueStore, userId: string, input: { assetId?: unknown; reason?: unknown }): Promise<ReportResult> => {
  const shownId = input.assetId;
  if (typeof shownId !== 'string' || isBuiltinAsset(shownId) || !ASSET_ID_PATTERN.test(shownId)) return fail('bad_request', 'Only player-made designs can be reported.');
  if (typeof input.reason !== 'string' || !(REPORT_REASONS as readonly string[]).includes(input.reason)) return fail('bad_request', 'Pick a reason.');
  const [asset] = await loadAssets(kv, [shownId]);
  if (!asset) return fail('not_found', 'That design no longer exists.');
  if (asset.creatorId === userId) return fail('forbidden', 'This is your own design.');
  const id = moderationDesignId(shownId);
  const list = `myhidden:${userId}`, vote = `report:${id}:${userId}`, total = `reports:${id}`, hidden = `hidden:${id}`;
  for (let attempt = 0; attempt < 12; attempt++) {
    const [mine, voted, count, flag] = await kv.getMany([list, vote, total, hidden]);
    const ids = personal(mine);
    const nextCount = (Number(count) || 0) + (voted ? 0 : 1);
    const hiddenForAll = Boolean(flag) || nextCount >= REPORTS_TO_HIDE;
    const writes: Record<string, string> = {};
    if (!ids.includes(id)) writes[list] = JSON.stringify([...ids, id].slice(-MAX_PERSONAL));
    if (!voted) {
      writes[vote] = input.reason;
      writes[total] = String(nextCount);
    }
    if (hiddenForAll && !flag) writes[hidden] = '1';
    const expected = { [list]: mine, [vote]: voted, [total]: count, [hidden]: flag };
    if (!Object.keys(writes).length || await kv.compareAndSet(expected, writes)) return { ok: true, hiddenForAll };
  }
  throw new Error('Reports changed during submission');
};

/** Which of these designs this viewer must not see as they were made. */
export const hiddenAmong = async (kv: KeyValueStore, assetIds: readonly string[], viewerId: string | null): Promise<Set<string>> => {
  const out = new Set<string>(viewerId ? personal(await kv.get(`myhidden:${viewerId}`)) : []);
  const ids = [...new Set(assetIds.map(moderationDesignId))].filter(id => !isBuiltinAsset(id) && !out.has(id));
  const hidden = await kv.getMany(ids.map(id => `hidden:${id}`));
  ids.forEach((id, i) => { if (hidden[i]) out.add(id); });
  for (const id of assetIds) if (out.has(moderationDesignId(id))) out.add(id);
  return out;
};

/** The same design with nothing of the player's left to see: a covered crate of the same size. */
export const maskAsset = (def: AssetDef): AssetDef => {
  const [w, d] = def.footprint;
  const { blueprint: _b, marine: _m, prompt: _p, creatorName: _n, visualReview: _v, ...rest } = def;
  return {
    ...rest,
    name: 'Hidden design',
    hidden: true,
    recipe: {
      version: 1,
      footprint: [w, d],
      parts: [
        { shape: 'box', pos: [0, 0.3, 0], size: [Math.max(0.5, w * 0.78), 0.6, Math.max(0.5, d * 0.78)], color: '#b9b2a4' },
        { shape: 'box', pos: [0, 0.63, 0], size: [Math.max(0.56, w * 0.84), 0.06, Math.max(0.56, d * 0.84)], color: '#a39b8c' },
      ],
    },
  };
};

/** Assets as this viewer may see them. The creator keeps seeing their own work, marked as hidden. */
export const maskAssets = (defs: readonly AssetDef[], hidden: ReadonlySet<string>, viewerId: string | null): AssetDef[] =>
  defs.map((def) => (!hidden.has(def.id) ? def : def.creatorId && def.creatorId === viewerId ? { ...def, hidden: true } : maskAsset(def)));

/** Player-written names on hidden places are not shown either. */
export const maskEconomy = (economy: EconomyDTO, island: IslandDTO, hidden: ReadonlySet<string>): EconomyDTO => {
  if (hidden.size === 0) return economy;
  const masked = new Set(island.objects.filter((o) => hidden.has(o.assetId)).map((o) => o.id));
  if (masked.size === 0) return economy;
  let meeting = economy.meeting;
  if (meeting && masked.has(meeting.siteId)) meeting = undefined;
  else if (meeting?.shopId && masked.has(meeting.shopId)) meeting = { ...meeting, shopId: undefined };
  const hiddenNames = new Set(economy.places.filter(p => masked.has(p.objectId)).flatMap(p => [p.name, p.label]));
  for (const object of island.objects) if (masked.has(object.id)) hiddenNames.add(getBuiltinAsset(object.assetId)?.name ?? null);
  return {
    ...economy,
    meeting,
    places: economy.places.map(p => ({
      ...p, boostFrom: p.boostFrom.map(name => hiddenNames.has(name) ? 'Hidden design' : name),
      ...(masked.has(p.objectId) ? { name: 'Hidden design', label: null, firstSale: undefined, recentSales: [], offers: p.offers.map((o, i) => ({ ...o, name: `Item ${i + 1}` })) } : {}),
    })),
    recent: economy.recent.map((v) => (masked.has(v.objectId) && v.offer ? { ...v, offer: 'something' } : v)),
  };
};

export const maskBusiness = (b: BusinessDTO, hidden: ReadonlySet<string>): BusinessDTO =>
  !hidden.has(b.assetId)
    ? b
    : { ...b, description: '', report: { ...b.report, label: 'Hidden design', approved: b.report.approved.map((o, i) => ({ ...o, name: `Item ${i + 1}` })), rejected: [] } };
