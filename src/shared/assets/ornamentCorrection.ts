import type { AssetDef } from './catalog';
import { isWearableOrnament } from './ornament';

/** A prior Studio release sometimes issued a building for an ornament order. */
export function canRemakeOrnament(asset: AssetDef, playerId?: string | null): boolean {
  return !!playerId && asset.creatorId === playerId && asset.category === 'building' && !asset.hidden &&
    !!asset.prompt && isWearableOrnament(asset.prompt);
}

export const ornamentRemakeId = (assetId: string): string => 'ornament_' + assetId.slice('gen:'.length);
