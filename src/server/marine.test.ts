import { expect, it } from 'vitest';
import { createOpenAiGenerator } from './adapters/providers';
import { makeCustomAsset } from '../shared/assets/custom';
import { marineSubject, mockMarine } from '../shared/assets/marine';
import { buildMarineModel } from '../client/render/kit/marineKit';
import { maskAsset } from './services/moderationService';

it('interprets a ship and the terminal alongside it as two distinct subjects', () => {
  for (const p of ['유람선 탑승장', '유람선의 선착장', 'cruise terminal', 'boarding pier beside a cruise ship'])
    expect(marineSubject(p), p).toBe('pier');
  for (const p of ['유람선 탑승장 옆에 배를 만들어줘', '배를 만들어줘, 유람선 탑승장 옆에', 'boat alongside a cruise terminal'])
    expect(marineSubject(p), p).toBe('boat');
  for (const p of ['유람선 탑승장 옆에 커다란 유람선', 'a cruise ship moored at the boarding pier', 'a cruise ship with a cafe', '카페가 있는 유람선'])
    expect(marineSubject(p), p).toBe('liner');
  for (const p of ['선착장 광고판', '유람선 모양 카페', '배경이 초록색인 시계탑', 'a sign for the ferry terminal'])
    expect(marineSubject(p), p).toBe(null);
});

it('sends a hull design to the configured AI, validates the same subject and produces bounded geometry', async () => {
  const prompt = '유람선', kind = marineSubject(prompt)!;
  const detail = { pos: [0, 1.33, 0], size: [.4,.55,.3], color: '#ffd26f',
    vertices: [[-.5,-.5,-.5], [.5,-.5,-.5], [0,.5,0], [0,-.5,.5]], faces: [[0,2,1],[0,1,3],[1,2,3],[2,0,3]] };
  const raw = { ...mockMarine(kind, prompt), paint: '#eac89d', decks: 4, funnels: 1, details: [detail] };
  const gen = createOpenAiGenerator('test', 'stub', async (_url, init) => {
    const request = JSON.parse(init.body);
    expect(request.messages.at(-1).content).toContain(prompt);
    expect(request.response_format.json_schema).toMatchObject({ name: 'marine_design', strict: true });
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(raw) } }] }) };
  });
  const result = await gen.generate(prompt, 'landmark', [2, 5]);
  const meta = { prompt, creatorId: 'u', creatorName: 'U', footprint: [2, 5] as [number, number] };
  const asset = makeCustomAsset('gen:liner', 'landmark', result, meta, undefined, true);
  expect(asset).toMatchObject({ onWater: true, footprint: [2, 5], marine: raw });
  expect(maskAsset(asset).marine).toBeUndefined();
  expect(() => makeCustomAsset('gen:no', 'landmark', { volumes: [] }, meta, undefined, true)).toThrow(/marine/);
  expect(() => makeCustomAsset('gen:no', 'landmark', { ...raw, sections: [1,1,.2,.8,1] }, meta, undefined, true)).toThrow(/marine/);
  expect(() => makeCustomAsset('gen:no', 'landmark', { ...raw, details: [{ ...detail, faces: [[0,1,20]] }] }, meta, undefined, true)).toThrow(/marine/);
  const model = buildMarineModel(asset.marine!, asset.footprint);
  const bb = model.body.boundingBox!;
  expect(bb.max.z - bb.min.z).toBeGreaterThan(4.5);
  expect(Math.max(Math.abs(bb.min.x), bb.max.x)).toBeLessThan(1);
  expect(bb.min.y).toBeLessThan(0);
  expect(model.height).toBeGreaterThan(1);
  expect(model.glow!.boundingBox!.max.z).toBeLessThanOrEqual(2.5);
  model.body.dispose();
  model.glow!.dispose();
});
