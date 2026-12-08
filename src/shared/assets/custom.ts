import { measureBlueprint, sanitizeBlueprint } from './blueprint';
import { mockBlueprintFromText } from './blueprintPrompt';
import type { AssetDef } from './catalog';
import { measureRecipe, mockRecipeFromText, sanitizeRecipe, fitFootprint, fillFootprint, type Prim } from './recipe';
import type { CommunityKind } from './purpose';
import { cleanAmenity, guessAmenity } from '../economy/amenity';
import { BENCHMARKS, isStandaloneVending } from '../economy/benchmarks';
import { marineSubject, mockMarine, readMarine, vesselFootprint } from './marine';
import { isWearableOrnament, mockOrnamentRecipe } from './ornament';

/**
 * Player-made assets. A custom asset is a sanitized Blueprint (buildings) or
 * ShapeRecipe (everything else) plus facts derived from it by fixed rules.
 * Nothing here depends on who made it or what they paid: two identical designs
 * always get the same footprint and build cost.
 */

export type CustomCategory = 'building' | 'nature' | 'decor' | 'landmark';
export const CUSTOM_CATEGORIES: readonly CustomCategory[] = ['building', 'nature', 'decor', 'landmark'];

export const ASSET_ID_PATTERN = /^[a-z0-9:_-]{1,32}$/;

/** Old originals without an authoritative order size can be fitted by their creator. */
export function canFitLegacyDesign(asset: AssetDef, viewerId?: string | null): boolean {
  return !!viewerId && asset.creatorId === viewerId && /^gen:[a-z0-9]{1,22}$/.test(asset.id) &&
    asset.requestedFootprint === undefined && !asset.fitModelToFootprint && !asset.fittedFrom &&
    (asset.footprint[0] > 1 || asset.footprint[1] > 1) && !!(asset.blueprint || asset.recipe || asset.marine) &&
    !asset.vending && !isStandaloneVending(asset.prompt ?? '') && !isWearableOrnament(asset.prompt ?? '');
}


export const MARKET_RULES = {
  minPrice: 1,
  maxPrice: 50000,
  /** Share of every sale that leaves the economy (Coin sink), in percent. */
  feePercent: 5,
  maxNameLength: 28,
  maxPromptLength: 400,
} as const;

/** Tidy a player-chosen name for display; falls back to a neutral one. */
export const cleanAssetName = (raw: unknown, fallback: string): string => {
  const text = typeof raw === 'string' ? raw : '';
  const clean = text
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MARKET_RULES.maxNameLength);
  return clean.length >= 2 ? clean : fallback;
};

const STOPWORDS = new Set(['an', 'the', 'with', 'and', 'of', 'on', 'in', 'at', 'by', 'to', 'for', 'its', 'that', 'into', 'from', 'little', 'some',
  // Size words describe the lot, not the thing: "a 4×3 tile flower shop" is a "Flower Shop".
  'tile', 'tiles', 'lot', 'sized', 'size', 'square', 'squares', 'x']);
/** "4x3", "4 × 3", "12x12" and bare numbers say how big, not what. */
const SIZE_WORDS = /\b\d+\s*[x×*]\s*\d+\b|\b\d+\b/giu;

const titleFromPrompt = (prompt: string, category: CustomCategory): string => {
  // The name is the thing itself, not what comes with it: "A high school with a clock over the door" is "High School".
  const head = prompt.split(/\s+(?:with|featuring|that|which|where|next to|beside|near|full of|made of|by the|in the|on the|over the|under the)\s+|[,.;:(]/iu)[0];
  const subject = head.replace(/[^\p{L}\p{N}]/gu, '').length >= 2 ? head : prompt;
  const words = subject
    .replace(SIZE_WORDS, ' ')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .split(/\s+/)
    // Skip little words so "a stone well with a red roof" becomes "Stone Well Red", not "Stone Well With".
    .filter((w) => w.length > 1 && !STOPWORDS.has(w.toLowerCase()))
    .slice(0, 3)
    .map((w) => w[0].toUpperCase() + w.slice(1));
  const fallback = { building: 'Building', nature: 'Plant', decor: 'Decoration', landmark: 'Landmark' }[category];
  return cleanAssetName(words.join(' '), fallback);
};

/**
 * Builds the asset definition from raw generator output. The raw data is
 * sanitized here, so callers may pass LLM output directly.
 */
export const makeCustomAsset = (
  id: string,
  category: CustomCategory,
  raw: unknown,
  meta: { prompt: string; creatorId: string; creatorName: string; name?: unknown; footprint?: [number, number]; community?: CommunityKind },
  catalog = BENCHMARKS,
  requireGeometry = false,
): AssetDef => {
  // The size the player asked for wins over whatever the generator returned.
  if (meta.footprint && raw && typeof raw === 'object') raw = { ...(raw as object), footprint: meta.footprint };
  const modelName = typeof meta.name === 'string' ? meta.name.replace(/\b\d+\s*[x×*]\s*\d+\b\s*(tiles?\s*)?/giu, '').trim() : meta.name;
  const name = cleanAssetName(modelName, titleFromPrompt(meta.prompt, category));
  const prompt = meta.prompt.replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, 300);
  const base = { id, name, category, walkable: false, creatorId: meta.creatorId, creatorName: meta.creatorName,
    ...(meta.footprint && { fitModelToFootprint: true as const }), ...(prompt ? { prompt } : {}) };
  const marineKind = marineSubject(meta.prompt);
  if (marineKind) {
    const marine = readMarine(raw, marineKind);
    const names = /[가-힣]/u.test(prompt) ? { pier: '승선 부두', liner: '유람선', ferry: '여객선', rowboat: '나룻배', sailboat: '돛단배' }
      : { pier: 'Boarding Pier', liner: 'Cruise Liner', ferry: 'Passenger Ferry', rowboat: 'Rowboat', sailboat: 'Sailboat' };
    const marineName = cleanAssetName(meta.name, marineSubject(name) === marineKind ? name : names[marine.kind]);
    // Only the water under the hull is taken: the rest of a large berth stays free.
    const footprint = vesselFootprint(marine, meta.footprint ?? (marineKind === 'boat' ? [3, 1] : [4, 2]));
    const area = footprint[0] * footprint[1];
    // A vessel judged to be a place of business (a resort ship, a floating restaurant) is a building that happens to float.
    return { ...base, name: marineName, category: category === 'building' ? 'building' : marineKind === 'boat' ? 'decor' : 'landmark', footprint, marine, onWater: true, scaleRange: [.85, 1.12],
      cost: marineKind === 'boat' ? 80 + 100 * area : 450 + 320 * area };
  }
  if (category === 'building') {
    const vending = isStandaloneVending(prompt);
    let blueprint = sanitizeBlueprint(raw, requireGeometry);
    if (vending) {
      // A failed generation may return a cottage. Use the known cabinet mesh in
      // that case. Larger legacy sites may contain benches outside a single tile.
      const compact = blueprint.footprint[0] === 1 && blueprint.footprint[1] === 1;
      if (!compact || !blueprint.site || blueprint.volumes.length || !blueprint.details?.length) {
        blueprint = sanitizeBlueprint(mockBlueprintFromText('vending machine'));
      }
    }
    const m = measureBlueprint(blueprint);
    const rates = catalog.construction;
    return {
      ...base,
      footprint: blueprint.footprint,
      cost: vending ? catalog.vending.buildCoins : Math.round(rates.base + rates.tile * m.footprintArea + rates.floor * m.floorArea + rates.window * m.windowCount + rates.detail * m.detailCount),
      benchmarkVersion: catalog.version,
      ...(vending ? { vending: true } : {}),
      ...(meta.community && !vending ? { community: meta.community } : {}),
      scaleRange: [0.9, 1.15],
      blueprint,
    };
  }
  // The model decides how much ground it takes: never more than was asked for, often less.
  // (Landmarks keep the lot they were asked for: their size is part of what they are and of what fits on them.)
  // A lot the player marked is meant to be used: a model that came out far smaller is grown to span it first.
  const wearable = isWearableOrnament(meta.prompt);
  const sanitized = sanitizeRecipe(raw, requireGeometry || wearable);
  const made = meta.footprint && !wearable ? fillFootprint(sanitized) : sanitized;
  const recipe = category === 'landmark' ? made : fitFootprint(made);
  const m = measureRecipe(recipe);
  // What it is for (a seat, a sign, a lamp...): the generator's word if it is one of the known uses, else a keyword guess.
  const amenity = wearable ? 'art' : cleanAmenity((raw as { use?: unknown } | null)?.use) ?? guessAmenity(meta.prompt, category);
  const cost =
    category === 'landmark'
      ? // Kept within reach of a new player's starting Coins for a 2x2 piece.
        Math.round(400 + 300 * m.footprintArea + 200 * m.height + 30 * m.partCount)
      : category === 'decor'
        ? Math.round(50 + 100 * m.footprintArea + 60 * m.height)
        : Math.round(30 * m.footprintArea);
  return {
    ...base,
    footprint: recipe.footprint,
    cost,
    scaleRange: category === 'nature' ? [0.7, 1.5] : [0.85, 1.25],
    walkable: false,
    recipe,
    amenity,
  };
};

/** Fit a previously generated candidate to its receipt without regenerating its design. */
export function fitDesignToLot(asset: AssetDef, lot?: [number, number]): AssetDef {
  if (!lot || (asset.footprint[0] <= lot[0] && asset.footprint[1] <= lot[1])) return asset;
  const footprint: [number, number] = [Math.min(lot[0], asset.footprint[0]), Math.min(lot[1], asset.footprint[1])];
  const k = Math.min(footprint[0] / asset.footprint[0], footprint[1] / asset.footprint[1]);
  const pair = ([x, z]: [number, number]): [number, number] => [x * k, z * k];
  const triple = ([x, y, z]: [number, number, number]): [number, number, number] => [x * k, y * k, z * k];
  const part = (p: Prim): Prim => ({
    ...p, pos: triple(p.pos), size: triple(p.size),
    ...(p.points && { points: p.points.map(point => point.map(n => n * k)) }),
    ...(p.radius !== undefined && { radius: p.radius * k }),
  });
  const fitted: AssetDef = { ...asset, footprint, fitModelToFootprint: true };
  const bp = asset.blueprint;
  if (bp) {
    fitted.blueprint = { ...bp, footprint, volumes: bp.volumes.map(v => ({
      ...v, pos: pair(v.pos), size: pair(v.size), height: v.height * k,
      ...(v.elevation !== undefined && { elevation: v.elevation * k }),
      roof: { ...v.roof, height: v.roof.height * k, overhang: v.roof.overhang * k },
    })), ...(bp.details && { details: bp.details.map(part) }), ...(bp.props && { props: bp.props.map(p => ({ ...p, pos: pair(p.pos) })) }) };
  }
  const recipe = asset.recipe;
  if (recipe) {
    fitted.recipe = { ...recipe, footprint, parts: recipe.parts.map(part),
      ...(recipe.figures && { figures: recipe.figures.map(f => ({ ...f, pos: triple(f.pos), height: f.height * k })) }),
      ...(recipe.creatures && { creatures: recipe.creatures.map(c => ({ ...c, pos: triple(c.pos), size: c.size * k })) }),
      ...(recipe.setpieces && { setpieces: recipe.setpieces.map(p => ({ ...p, pos: triple(p.pos), size: p.size * k })) }),
    };
  }
  return fitted;
}

/**
 * The longest side of anything a player can have made, whatever it turns out to be: a building, a landmark,
 * a statue or a grove. It is the side of the largest piece of land that can be bought at once, so the ground
 * a player owns is what limits a design, never its kind. The server needs one bound on what it accepts.
 */
export const MAX_DESIGN_SIDE = BENCHMARKS.land.maxClaimSide;

/** Validates a marked lot; undefined means "let the generator decide". */
export const cleanLot = (raw: unknown): [number, number] | undefined => {
  if (!Array.isArray(raw) || raw.length !== 2) return undefined;
  const [w, d] = raw as unknown[];
  if (typeof w !== 'number' || typeof d !== 'number' || !Number.isInteger(w) || !Number.isInteger(d)) return undefined;
  if (w < 1 || d < 1 || w > MAX_DESIGN_SIDE || d > MAX_DESIGN_SIDE) return undefined;
  return [w, d];
};

/** The keyword-based Mock generator for any category (raw output, to be sanitized). */
export const mockGenerate = (prompt: string, category: CustomCategory, footprint?: readonly number[]): unknown => {
  if (isWearableOrnament(prompt)) return mockOrnamentRecipe(prompt);
  const marine = marineSubject(prompt);
  if (marine) return mockMarine(marine, prompt);
  return category === 'building' ? mockBlueprintFromText(prompt, footprint) : mockRecipeFromText(prompt, category);
};
