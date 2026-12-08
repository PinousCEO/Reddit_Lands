import type { AssetDef } from '../../src/shared/assets/catalog';
import { getBuiltinAsset } from '../../src/shared/assets/catalog';
import { GAME_CONFIG } from '../../src/shared/config/gameConfig';
import { createRng, hashString } from '../../src/shared/core/rng';
import type { IslandDTO } from '../../src/shared/api/contracts';
import { footprintOf, validateEdit, type Rect } from '../../src/shared/world/editor';
import { generateIsland, type PlacedObject } from '../../src/shared/world/islandGenerator';
import type { Claim } from '../../src/shared/world/land';
import { Terrain, encodeGrid, getTile, setTile } from '../../src/shared/world/terrain';

export const HARBOR_POST = 'marigold-harbor';
export const harborGuest = { id: 't2_dev', name: 'dev_builder' };
type Player = typeof harborGuest;

/** Fictional handles used only in the local community preview. */
export function harborPlayers(): Player[] {
  const colors = ['Amber', 'Aqua', 'Azure', 'Blue', 'Cedar', 'Coral', 'Fern', 'Flint', 'Indigo', 'Jade', 'Lilac', 'Lunar', 'Maple', 'Moss', 'Pearl', 'Rose'];
  const motifs = ['Badger', 'Beacon', 'Birch', 'Crab', 'Finch', 'Fox', 'Gull', 'Heron', 'Kite', 'Lark', 'Moth', 'Newt', 'Otter', 'Seal', 'Wren'];
  return motifs.flatMap(motif => colors.map(color => {
    const name = color + motif;
    return { name, id: 't2_' + name };
  }));
}

export function buildHarbor(buildings: AssetDef[], sculptures: AssetDef[], players: Player[], now: number): IslandDTO {
  const seed = hashString(HARBOR_POST);
  const rng = createRng(seed);
  const { grid, objects: wild } = generateIsland({ seed, size: 52, preset: 'pristine' });
  const objects: PlacedObject[] = [];
  const claims: Claim[] = [];
  const used = new Uint8Array(grid.tiles.length);
  const tiles = (r: Rect): number[] => Array.from({ length: r.w * r.d }, (_, n) =>
    r.x0 + n % r.w + (r.y0 + Math.floor(n / r.w)) * grid.width);
  const streetsX = [4, 11, 18, 25, 32, 39, 46];
  const streetsZ = [5, 12, 19, 26, 33, 40, 47];
  for (let z = 2; z < grid.height - 2; z++) for (let x = 2; x < grid.width - 2; x++) {
    if (streetsX.includes(x) || streetsZ.includes(z)) {
      const t = getTile(grid, x, z);
      if (t !== Terrain.Sea && t !== Terrain.Sand) setTile(grid, x, z, Terrain.Road);
    }
  }
  function deed(r: Rect, who: Player) {
    claims.push({ id: 'parcel-' + claims.length, ...r, owner: who.id, ownerName: who.name });
  }
  function place(asset: AssetDef, x: number, z: number, turn = 0, owner?: Player, id?: string, scale = 1) {
    const [w, d] = footprintOf(asset, turn);
    if (x < 2 || z < 2 || x + w > grid.width - 2 || z + d > grid.height - 2) return false;
    const r = { x0: x, y0: z, w, d };
    const cells = tiles(r);
    if (cells.some(i => used[i] || grid.tiles[i] === Terrain.Road)) return false;
    const sea = cells.filter(i => grid.tiles[i] === Terrain.Sea).length;
    if (asset.onWater ? sea < Math.ceil(cells.length / 2) : sea !== 0) return false;
    cells.forEach(i => { used[i] = 1; });
    objects.push({ id: id ?? 'harbor-' + objects.length, assetId: asset.id, x: x + w / 2, z: z + d / 2,
      rot: turn * Math.PI / 2, scale, ...(owner && { owner: owner.id, ownerName: owner.name }) });
    if (owner) deed(r, owner);
    return true;
  }
  const put = (key: string, x: number, z: number, turn = 0) => place(getBuiltinAsset('builtin:' + key)!, x, z, turn);
  const yard = { x0: 26, y0: 27, w: 4, d: 3 };
  deed(yard, harborGuest);
  tiles(yard).forEach(i => { used[i] = 1; });

  // The exchange and four art squares form a walkable circuit around the two main streets.
  if (!place(buildings[0], 20, 20, 0, players[0], 'tide-exchange')) throw new Error('Exchange lot unavailable');
  const corners = [[21, 23], [27, 22], [20, 29], [29, 30]];
  sculptures.forEach((art, i) => {
    const [x, z] = corners[i];
    if (!place(art, x, z, 0, players[buildings.length + i])) throw new Error('Art square unavailable: ' + art.name);
  });
  const commercial = buildings.filter(a => !a.community);
  const homes = buildings.filter(a => a.community);
  if (!place(commercial[1], 29, 20, 0, harborGuest, 'your-workshop')) throw new Error('Workshop lot unavailable');
  let ownerIndex = buildings.length + sculptures.length;
  for (const [asset, x, z, turn] of [
    [commercial[4], 19, 27, 2], [commercial[2], 26, 20, 2],
    [commercial[5], 29, 24, 0], [homes[0], 22, 31, 0],
  ] as const) {
    if (place(asset, x, z, turn, players[ownerIndex])) ownerIndex++;
  }
  const squareProps: [string, number, number][] = [
    ['lamp',19,23], ['bench',20,24], ['tree_blossom',24,24], ['lamp',24,20],
    ['bench',30,23], ['tree_round',27,24], ['table_set',23,28], ['lamp',19,28],
    ['tree_blossom',26,31], ['bench',28,31], ['signpost',31,30],
  ];
  squareProps.forEach(([a,x,z]) => put(a,x,z));
  // Each block has two rows of thresholds facing their nearest street, with gardens on the outskirts.
  let shops = 0, houses = 0;
  for (const x of streetsX.slice(0, -1)) for (const z of streetsZ.slice(0, -1)) {
    if ((x === 18 || x === 25) && (z === 19 || z === 26)) continue;
    for (const front of [true, false]) for (const side of [0, 1]) {
      const col = x + 1 + side * 3;
      const edge = z + (front ? 1 : 6);
      if (getTile(grid, col + 1, front ? z : z + 7) !== Terrain.Road) continue;
      const distance = Math.hypot(col - 25, edge - 26);
      if (distance > 21 || rng.chance(distance > 16 ? .19 : .08)) continue;
      const home = rng.chance(distance < 12 ? .28 : .68);
      // The exchange is unique; repeat smaller shops and housing in different neighborhoods.
      const asset = home ? homes[houses % homes.length] : commercial[1 + shops % (commercial.length - 1)];
      const turn = front ? 2 : 0;
      const [w,d] = footprintOf(asset, turn);
      if (w > 3 || d > 3) continue;
      const posX = col + (side === 0 ? 0 : 3 - w);
      const posZ = front ? edge : edge - d + 1;
      if (!place(asset, posX, posZ, turn, players[ownerIndex])) continue;
      ownerIndex++;
      if (home) houses++; else shops++;
      if (rng.chance(.45)) put(rng.pick(['lamp','bench','tree_blossom','bush']), col + (side ? 0 : 2), edge);
    }
  }
  // A pair of small piers at the southern ends of streets; watercraft sit on navigable sea tiles.
  for (const x of [18, 32]) {
    for (let z = 32; z < grid.height - 5; z++) {
      if (getTile(grid, x, z) === Terrain.Sea || getTile(grid, x, z + 1) !== Terrain.Sea) continue;
      if (put('pier', x, z)) put('boat', x + 2, z + 1);
      break;
    }
  }
  for (const tree of wild) {
    const def = getBuiltinAsset(tree.assetId)!;
    place(def, Math.floor(tree.x), Math.floor(tree.z), rng.int(0,3), undefined, undefined,
      Math.min(def.scaleRange[1], Math.max(def.scaleRange[0], tree.scale)));
  }
  const issues = validateEdit({ grid, objects: [] }, { grid, objects });
  if (issues.length) throw new Error(issues.join(', '));
  return { id: HARBOR_POST, name: 'Marigold Harbor', seed, grid: encodeGrid(grid), objects, claims,
    createdAt: now, revision: 1, rulesVersion: GAME_CONFIG.rulesVersion };
}
