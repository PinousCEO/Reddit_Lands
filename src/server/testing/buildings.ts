import type { KeyValueStore } from '../ports/kv';
import { loadIsland, storeIsland } from '../services/islandService';

/** Prepare an owned shop at an existing fixture location so economy tests keep the same layout. */
export const setFixtureBuildingOwner = async (kv: KeyValueStore, islandId: string, objectId: string, owner: string): Promise<void> => {
  const island = await loadIsland(kv, islandId);
  const object = island?.objects.find(o => o.id === objectId);
  if (!island || !object) throw new Error('Missing building in the test island: ' + objectId);
  object.owner = owner;
  await storeIsland(kv, island);
};
