import * as T from 'three';
import type { IslandDTO } from '../../shared/api/contracts';
import { getBuiltinAsset } from '../../shared/assets/catalog';
import { postcardWidth, postcardHeight, type Subject } from '../../shared/world/postcards';
import type { Engine } from './Engine';

/** Use exactly the viewfinder's rectangle, in CSS pixels, for both spotting subjects and printing the shot. */
export function postcardSubjects(engine: Engine, island: IslandDTO, frame: DOMRect): Subject[] {
  const found = new Set<Subject>(),
    canvas = engine.renderer.domElement.getBoundingClientRect();
  const inside = (p: { x: number; y: number } | null) =>
    p && p.x > frame.left + 5 && p.x < frame.right - 5 && p.y > frame.top + 5 && p.y < frame.bottom - 5;
  for (const o of island.objects) {
    const def = getBuiltinAsset(o.assetId);
    const kind =
      def?.category === 'nature' && /tree|pine|palm|willow|oak|birch/i.test(def.name + ' ' + def.prop)
        ? 'Tree'
        : def?.category === 'building' && !def.community
        ? 'Storefront'
        : null;
    if (!kind || found.has(kind)) continue;
    const p = engine.screenPositionOf(o.id);
    if (p && inside(p) && engine.pickAt(p.x, p.y)?.id === o.id) found.add(kind);
  }
  for (const r of engine.residentsSnapshot()) {
    if (!r.visible) continue;
    const p = engine.screenAtTile(r.x, r.z, 0.34 + (r.lift ?? 0));
    if (p && inside(p) && engine.pickResidentAt(p.x, p.y, false)) {
      found.add('Resident');
      break;
    }
  }
  for (const name of ['village-angler', 'fishing-launch', 'passenger-ferry', 'harbor-launch']) {
    const boat = engine.scene.getObjectByName(name);
    if (!boat || !boat.visible) continue;
    const p = boat.getWorldPosition(new T.Vector3());
    p.y += 0.45;
    if (!engine.visiblePastBuildings(p)) continue;
    p.project(engine.rig.camera);
    if (
      Math.abs(p.z) <= 1 &&
      inside({ x: canvas.left + (0.5 + p.x / 2) * canvas.width, y: canvas.top + (0.5 - p.y / 2) * canvas.height })
    ) {
      found.add(name === 'village-angler' ? 'Resident' : 'Boat');
      if (found.has('Boat')) break;
    }
  }
  return [...found];
}
export function printPostcard(engine: Engine, frame: DOMRect): string {
  const source = engine.renderer.domElement,
    view = source.getBoundingClientRect();
  const result = document.createElement('canvas');
  result.width = postcardWidth;
  result.height = postcardHeight;
  const xScale = source.width / view.width,
    yScale = source.height / view.height;
  result
    .getContext('2d')!
    .drawImage(
      source,
      (frame.left - view.left) * xScale,
      (frame.top - view.top) * yScale,
      frame.width * xScale,
      frame.height * yScale,
      0,
      0,
      result.width,
      result.height
    );
  for (const quality of [0.86, 0.73, 0.59, 0.43]) {
    const image = result.toDataURL('image/jpeg', quality);
    if (image.length < 145000) return image;
  }
  throw Error('This print is too detailed. Zoom in and try again.');
}
