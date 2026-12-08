import type { AssetDef } from '../../../shared/assets/catalog';
import type { VertexBudget } from './builder';
import { buildBlueprintModel, type KitModel } from './buildingKit';
import { buildMarineModel } from './marineKit';
import { buildPropModel } from './propKit';
import { buildRecipeModel } from './recipeKit';

function buildModel(def: AssetDef, budget?: VertexBudget): KitModel | null {
  if (def.marine) return buildMarineModel(def.marine, def.footprint, budget);
  if (def.blueprint) return buildBlueprintModel(def.blueprint, def.id.length, budget);
  if (def.prop) return buildPropModel(def.prop);
  if (def.recipe) return buildRecipeModel(def.recipe, budget);
  return null;
}

/** The island, Studio visual review and market all see the same physical fit. */
export function buildAssetModel(def: AssetDef, budget?: VertexBudget): KitModel | null {
  const model = buildModel(def, budget);
  if (!model || !def.fitModelToFootprint) return model;
  // Decorations, rotations and awnings can extend beyond the sanitized ground plan.
  // Bounds are already available on both geometries when the kit finishes.
  let scale = 1;
  for (const geometry of [model.body, model.glow]) {
    const box = geometry?.boundingBox;
    if (!box || box.isEmpty()) continue;
    const width = 2 * Math.max(-box.min.x, box.max.x);
    const depth = 2 * Math.max(-box.min.z, box.max.z);
    scale = Math.min(scale, def.footprint[0] / width, def.footprint[1] / depth);
  }
  if (scale < 1) {
    model.body.scale(scale, scale, scale);
    model.glow?.scale(scale, scale, scale);
    model.height *= scale;
    model.fitScale = scale;
    for (const source of model.smoke ?? []) source.multiplyScalar(scale);
    for (const source of model.spray ?? []) source.multiplyScalar(scale);
  }
  return model;
}
