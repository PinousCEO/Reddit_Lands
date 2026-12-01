import { expect, it } from 'vitest';
import { buildRecipeModel } from '../client/render/kit/recipeKit';
import { makeCustomAsset } from '../shared/assets/custom';
import { MESH_LIMITS } from '../shared/assets/mesh';
import { sanitizeRecipe } from '../shared/assets/recipe';
import { createOpenAiGenerator } from './adapters/providers';

// An asymmetric ridge with a triangular end. Which side is tall can only come from the vertices.
const wedge = {
  shape: 'mesh', pos: [0, 0.5, 0], size: [2, 1, 1], color: '#f6d597',
  vertices: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0, -0.5, 0.5], [-0.4, 0.5, 0.1]],
  faces: [[0, 1, 2], [0, 3, 1], [1, 3, 2], [2, 3, 0]],
};
const podium = { shape: 'box', pos: [0, 0.1, 0], size: [1, 0.2, 1], color: '#e5e2d2' };

it('takes model-authored vertices from the structured provider response through storage and draws their original triangles', async () => {
  const prompt = 'an asymmetric folded stone canopy';
  const generator = createOpenAiGenerator('fixture', 'stub', async (_url, init) => {
    const { response_format, messages } = JSON.parse(init.body);
    expect(messages.at(-1).content).toContain(prompt);
    expect(response_format.json_schema).toMatchObject({ name: 'shape_recipe', strict: true });
    const shapes = response_format.json_schema.schema.properties.parts.items.anyOf;
    expect(shapes.find((s: { properties: { shape: { enum: string[] } } }) => s.properties.shape.enum.includes('mesh')))
      .toMatchObject({ required: expect.arrayContaining(['vertices', 'faces']), additionalProperties: false });
    const raw = { footprint: [2, 1], parts: [{ ...wedge, rot: null, glow: false, sway: false }],
      figures: [], creatures: [], setpieces: [], use: 'art' };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(raw) } }] }) };
  });
  const raw = await generator.generate(prompt, 'decor', [2, 1]);
  const asset = makeCustomAsset('custom:wedge', 'decor', raw, { prompt, creatorId: 'u', creatorName: 'U' }, undefined, true);
  const recipe = JSON.parse(JSON.stringify(asset.recipe));
  expect(recipe.parts[0]).toMatchObject({ shape: 'mesh', vertices: wedge.vertices, faces: wedge.faces });
  const model = buildRecipeModel(recipe);
  const pos = model.body.getAttribute('position'), normals = model.body.getAttribute('normal');
  expect(pos.count).toBe(wedge.faces.length * 3);
  for (const [i, index] of wedge.faces.flat().entries()) {
    const [x, y, z] = wedge.vertices[index];
    expect(Math.abs(pos.getX(i) - x * 2)).toBeLessThan(0.01);
    expect(Math.abs(pos.getY(i) - (y + 0.5))).toBeLessThan(0.01);
    expect(Math.abs(pos.getZ(i) - z)).toBeLessThan(0.01);
    expect(Math.hypot(normals.getX(i), normals.getY(i), normals.getZ(i))).toBeCloseTo(1);
  }
  model.body.dispose();
});

it('rejects invalid or excessive meshes even when a valid accessory could be returned on its own', () => {
  for (const invalid of [
    { vertices: [[0, Number.NaN, 0], ...wedge.vertices.slice(1)] },
    { vertices: [[1, 0, 0], ...wedge.vertices.slice(1)] },
    { vertices: Array.from({ length: MESH_LIMITS.vertices + 1 }, () => [0, 0, 0]) },
    { faces: Array.from({ length: MESH_LIMITS.faces + 1 }, () => [0, 1, 2]) },
    { faces: [[0, 1, 4]] }, { faces: [[0, 0.5, 2]] }, { faces: [[0, 0, 2]] },
    { faces: [[0, 1, 2], [2, 1, 0]] },
    { vertices: [[-0.5, 0, 0], [0, 0, 0], [0.5, 0, 0]], faces: [[0, 1, 2]] },
  ]) {
    expect(() => sanitizeRecipe({ parts: [podium, { ...wedge, ...invalid }] }, true)).toThrow(/mesh/);
  }
  expect(() => sanitizeRecipe({ parts: Array.from({ length: MESH_LIMITS.parts + 1 }, () => wedge) }, true)).toThrow(/mesh/);
});
