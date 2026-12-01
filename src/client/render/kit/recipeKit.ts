import * as THREE from 'three';
import type { Prim, ShapeRecipe } from '../../../shared/assets/recipe';
import { GeoBuilder, blob, rbox, xf, type VertexBudget } from './builder';
import type { KitModel } from './buildingKit';
import { addCreature } from './creatureKit';
import { addSetPiece } from './setpieceKit';
import { addFigure } from './figureKit';

/**
 * ShapeRecipe -> geometry. Every primitive is softened (rounded boxes, lumpy
 * blobs, gentle vertical shading) so free-form player creations keep the same
 * hand-made look as the authored props.
 */

const D = Math.PI / 180;

const geometryFor = (p: Prim, index: number): THREE.BufferGeometry => {
  switch (p.shape) {
    case 'mesh': {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p.vertices!.flat(), 3));
      g.setIndex(p.faces!.flat());
      // Bake each triangle's normal so modelled ridges and folds catch the light.
      const faceted = g.toNonIndexed();
      g.dispose();
      faceted.scale(...p.size);
      faceted.computeVertexNormals();
      return faceted;
    }
    case 'box': {
      const r = Math.min(0.08, Math.min(p.size[0], p.size[1], p.size[2]) * 0.22);
      return rbox(p.size[0], p.size[1], p.size[2], r);
    }
    case 'cylinder':
      return new THREE.CylinderGeometry(0.5, 0.5, 1, 18).scale(p.size[0], p.size[1], p.size[2]);
    case 'cone': {
      // A slightly rounded cone: reads as hand-turned rather than a sharp spike.
      const g = new THREE.ConeGeometry(0.5, 1, 14, 3);
      return g.scale(p.size[0], p.size[1], p.size[2]);
    }
    case 'sphere':
      return new THREE.IcosahedronGeometry(0.5, 2).scale(p.size[0], p.size[1], p.size[2]);
    case 'torus': {
      const tube = Math.max(0.04, Math.min(0.3, p.size[1] / Math.max(p.size[0], 0.01)));
      return new THREE.TorusGeometry(0.5 - tube * 0.5, tube * 0.5, 8, 22).scale(p.size[0], p.size[2], p.size[0]);
    }
    case 'blob':
      return blob(0.5, 2, 0.16, index * 1.7 + 0.3).scale(p.size[0], p.size[1], p.size[2]);
    case 'lathe': {
      // The profile is rounded off between the given points, then spun. Closed at the bottom and the top.
      const given = (p.points ?? []).map((q) => new THREE.Vector2(Math.max(0.001, q[0]), q[1]));
      const curve = new THREE.SplineCurve(given);
      const profile = given.length > 2 ? curve.getPoints(given.length * 5) : given;
      const first = profile[0];
      const last = profile[profile.length - 1];
      const closed = [new THREE.Vector2(0.0005, first.y), ...profile.map((v) => new THREE.Vector2(Math.max(0.0005, v.x), v.y)), new THREE.Vector2(0.0005, last.y)];
      return new THREE.LatheGeometry(closed, 24);
    }
    case 'extrude': {
      // The outline stands in the x-y plane; it gets its depth along z, with softened edges.
      const outline = (p.points ?? []).map((q) => new THREE.Vector2(q[0], q[1]));
      const shape = new THREE.Shape(outline);
      const depth = Math.max(0.02, p.size[2]);
      const bevel = Math.min(0.03, depth * 0.25);
      const g = new THREE.ExtrudeGeometry(shape, { depth: depth - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 8 });
      g.translate(0, 0, -(depth - bevel * 2) / 2);
      return g;
    }
    case 'tube': {
      const path = (p.points ?? []).map((q) => new THREE.Vector3(q[0], q[1], q[2]));
      const curve = new THREE.CatmullRomCurve3(path, false, 'catmullrom', 0.5);
      return new THREE.TubeGeometry(curve, Math.max(8, path.length * 8), p.radius ?? 0.04, 8, false);
    }
  }
};

/** Adds soft primitives to existing builders (recipes, and the detail props of buildings). Returns the top height. */
export const addParts = (body: GeoBuilder, glow: GeoBuilder, parts: readonly Prim[]): number => {
  let height = 0.2;
  let swayTop = 0.5;
  for (const p of parts) if (p.sway) swayTop = Math.max(swayTop, p.pos[1] + p.size[1] / 2);
  parts.forEach((p, i) => {
    const rot = p.rot ?? [0, 0, 0];
    const m = xf(p.pos[0], p.pos[1], p.pos[2], rot[0] * D, rot[1] * D, rot[2] * D);
    const target = p.glow ? glow : body;
    const center = new THREE.Vector3(p.pos[0], p.pos[1] - p.size[1] * 0.2, p.pos[2]);
    target.add(geometryFor(p, i), p.color, m, {
      shade: p.glow ? [1, 1] : [0.78, 1.1],
      sway: p.sway ? (y) => Math.min(1, Math.max(0, (y - 0.15) / Math.max(0.2, swayTop - 0.15))) : 0,
      puff: p.shape === 'blob' || p.shape === 'sphere' ? { center, amount: 0.6 } : undefined,
    });
    // Curve-drawn parts are measured from their base point; solids from their center.
    height = Math.max(height, p.points ? p.pos[1] + p.size[1] / 2 : p.pos[1] + p.size[1] / 2);
    // Round off the open ends of a rod.
    if (p.shape === 'tube' && p.points && p.points.length > 1) {
      for (const q of [p.points[0], p.points[p.points.length - 1]]) target.add(new THREE.IcosahedronGeometry(p.radius ?? 0.04, 1), p.color, m.clone().multiply(xf(q[0], q[1], q[2])), { shade: p.glow ? [1, 1] : [0.78, 1.1] });
    }
  });
  return height;
};

export const buildRecipeModel = (recipe: ShapeRecipe, budget?: VertexBudget): KitModel => {
  const body = new GeoBuilder(budget);
  const glow = new GeoBuilder(budget);
  let height = addParts(body, glow, recipe.parts);
  body.wobble(0.008, 2.3, recipe.parts.length);
  // People are modelled by hand; added after the wobble so their faces and hands stay crisp.
  for (const f of recipe.figures ?? []) height = Math.max(height, addFigure(body, f));
  for (const c of recipe.creatures ?? []) height = Math.max(height, addCreature(body, c));
  for (const p of recipe.setpieces ?? []) height = Math.max(height, addSetPiece(body, glow, p));
  // Glow parts live in the second mesh; an all-glow recipe still needs a body.
  if (body.vertexCount === 0) body.add(rbox(0.1, 0.02, 0.1, 0.005), '#bdb6aa', xf(0, 0.01, 0));
  return { body: body.build(), glow: glow.vertexCount > 0 ? glow.build() : null, height };
};
