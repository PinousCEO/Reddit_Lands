import { expect, it } from 'vitest';
import { getBuiltinAsset } from '../shared/assets/catalog';
import { createOpenAiGenerator } from './adapters/providers';
import { renderStudioReviewImage } from './adapters/studioReviewImage';

it('uses a fresh multimodal request with the player brief and rendered pixels, without the generator labels or rationale', async () => {
  const asset = { ...getBuiltinAsset('builtin:cafe')!, name: 'Untrusted candidate label', creatorId: 'private-player-id', prompt: 'Untrusted earlier description' };
  const prompt = 'A small wooden pendant';
  const result = { visible: 'Walls, a broad roof and a door.', subjectMatches: false, featuresMatch: false, category: 'decor', correction: 'Make the carved charm with its loop.' };
  const model = createOpenAiGenerator('fixture', 'fixture-vision', async (_url, init) => {
    const body = JSON.parse(init.body);
    expect(body.response_format.json_schema).toMatchObject({ name: 'visual_review', strict: true });
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user']);
    const [brief, view] = body.messages[1].content;
    expect(JSON.parse(brief.text)).toEqual({ requestedObject: prompt });
    expect(view.type).toBe('image_url');
    expect(view.image_url.url).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
    expect(init.body).not.toContain(asset.name);
    expect(init.body).not.toContain(asset.creatorId);
    expect(init.body).not.toContain(asset.prompt);
    return { ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] }) };
  });
  expect(await model.review!(prompt, asset)).toEqual({ matches: false, category: 'decor', correction: result.correction });
});

it('rejects inconclusive, refused or truncated reviewer output and requires both recognition and identifying details', async () => {
  const approved = { visible: 'A freestanding, roofed cafe with a striped awning.', subjectMatches: true, featuresMatch: true, category: 'building', correction: '' };
  let choice = { finish_reason: 'stop', message: { content: JSON.stringify(approved), refusal: '' } };
  const model = createOpenAiGenerator('fixture', 'fixture-vision', async () => ({ ok: true, status: 200, json: async () => ({ choices: [choice] }) }));
  const review = () => model.review!('a cafe', getBuiltinAsset('builtin:cafe')!);
  expect(await review()).toEqual({ matches: true });
  choice.message.content = JSON.stringify({ ...approved, featuresMatch: false, correction: 'Add the requested terrace.' });
  expect((await review()).matches).toBe(false);
  choice.message.content = JSON.stringify({ ...approved, visible: '' });
  await expect(review()).rejects.toThrow();
  choice.message.content = JSON.stringify({ ...approved, featuresMatch: 'yes' });
  await expect(review()).rejects.toThrow();
  choice = { finish_reason: 'stop', message: { content: JSON.stringify(approved), refusal: 'declined' } };
  await expect(review()).rejects.toThrow();
  choice = { finish_reason: 'length', message: { content: JSON.stringify(approved), refusal: '' } };
  await expect(review()).rejects.toThrow();
});

it('shows the revision artist the same rejected geometry the reviewer saw and keeps old text-only receipts usable', async () => {
  const asset = { ...getBuiltinAsset('builtin:cafe')!, name: 'Private previous label', creatorId: 'private-artist-id' };
  const prompt = '우리 가게 앞 작은 간판';
  const correction = '가게 건물 대신 두 기둥에 판을 올려 주세요.';
  const requests: string[] = [];
  const model = createOpenAiGenerator('fixture', 'fixture-vision', async (_url, init) => {
    requests.push(init.body);
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{}' } }] }) };
  });
  await model.generate(prompt, 'decor', [2, 1]);
  await model.generate(prompt, 'decor', [2, 1], correction, asset);
  await model.generate(prompt, 'decor', [2, 1], correction);
  const [first, revision, legacy] = requests.map(body => JSON.parse(body).messages);
  expect(first[0].content).not.toMatch(/miniature building/i);
  expect(first.at(-1).content).toContain(prompt);
  expect(revision.slice(0, -1)).toEqual(first);
  const [directions, previousView] = revision.at(-1).content;
  expect(directions.text).toContain(correction);
  expect(previousView.image_url.url).toBe(renderStudioReviewImage(asset));
  expect(requests[1]).not.toContain(asset.creatorId);
  expect(requests[1]).not.toContain(asset.name);
  expect(legacy.at(-1).content).toContain(correction);
  expect(requests[2]).not.toContain('data:image');
});
