import type { IslandDTO, SaveIslandRequest } from '../../shared/api/contracts';
import type { PlacedObject } from '../../shared/world/islandGenerator';

const samePlacement = (a?: PlacedObject, b?: PlacedObject) =>
  a === b || (!!a && !!b && a.assetId === b.assetId && a.x === b.x && a.z === b.z && a.rot === b.rot && a.scale === b.scale);

/** Reapply only the player's edits. A competing change to the same tile or object needs review. */
export function mergeDraft(base: IslandDTO, draft: SaveIslandRequest, live: IslandDTO): SaveIslandRequest | null {
  if (base.id !== live.id || base.grid.w !== live.grid.w || base.grid.h !== live.grid.h) return null;
  const tiles = [...live.grid.t];
  for (let i = 0; i < tiles.length; i++) {
    if (base.grid.t[i] === draft.grid.t[i]) continue;
    if (tiles[i] !== base.grid.t[i] && tiles[i] !== draft.grid.t[i]) return null;
    tiles[i] = draft.grid.t[i];
  }
  const original = new Map(base.objects.map(o => [o.id, o]));
  const edited = new Map(draft.objects.map(o => [o.id, o]));
  const objects = new Map(live.objects.map(o => [o.id, o]));
  for (const id of new Set([...original.keys(), ...edited.keys()])) {
    const before = original.get(id), after = edited.get(id), current = objects.get(id);
    if (samePlacement(before, after) || samePlacement(current, after)) continue;
    if (!samePlacement(current, before) || current?.owner !== before?.owner || current?.floors !== before?.floors) return null;
    if (after) objects.set(id, after);
    else objects.delete(id);
  }
  return { revision: live.revision, grid: { ...live.grid, t: tiles.join('') }, objects: [...objects.values()] };
}
