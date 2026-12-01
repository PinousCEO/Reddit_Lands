import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { makeCustomAsset, type CustomCategory } from '../../shared/assets/custom';
import { createOpenAiGenerator } from '../adapters/providers';

/**
 * LIVE test: calls the real OpenAI API with the key in .env and writes the
 * resulting assets to e2e/shots/live/ for visual review (e2e/live-gallery).
 * Not part of `npm test`. Run with: npx vitest run --config vitest.live.config.ts
 */

const env = Object.fromEntries(
  readFileSync('.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()])
);
const KEY = env.OPENAI_API_KEY ?? '';
const MODELS = (process.env.LIVE_MODELS ?? 'gpt-5-nano,gpt-5.4-nano,gpt-6-luna,gpt-5.4-mini').split(',');

const PROMPTS: [CustomCategory, string, ([number, number] | undefined)?][] = [
  ['building', '대장간. 모루와 화로가 있고 굴뚝에서 연기가 난다'],
  ['building', 'a cozy bakery with bread on display'],
  ['building', 'a fish market by the harbor'],
  ['building', "a wizard's tower with glowing crystals", [2, 2]],
  ['building', 'a big farm barn with hay bales', [4, 3]],
  ['decor', 'a market cart full of pumpkins', [2, 1]],
];

// LIVE_PROMPTS="building|a museum|3,3;decor|a cart" replaces the default list.
if (process.env.LIVE_PROMPTS) {
  PROMPTS.length = 0;
  for (const item of process.env.LIVE_PROMPTS.split(';')) {
    const [category, prompt, size] = item.split('|');
    const fp = size ? (size.split(',').map(Number) as [number, number]) : undefined;
    PROMPTS.push([category as CustomCategory, prompt, fp]);
  }
}

describe.skipIf(!KEY)('OpenAI generator (live)', () => {
  for (const model of MODELS) {
    it(`${model} produces usable assets`, { timeout: 240_000 }, async () => {
      const gen = createOpenAiGenerator(KEY, model, fetch as never, (process.env.LIVE_EFFORT as 'low' | 'medium' | 'high' | undefined) ?? 'low');
      const results = await Promise.all(
        PROMPTS.map(async ([category, prompt, footprint], i) => {
          const t0 = Date.now();
          try {
            const raw = await gen.generate(prompt, category, footprint);
            const asset = makeCustomAsset(`live:${model.replace(/[^a-z0-9]/g, '')}${i}`, category, raw, { prompt, creatorId: 't2_live', creatorName: 'live', footprint });
            return { model, category, prompt, ms: Date.now() - t0, asset, error: null as string | null };
          } catch (e) {
            return { model, category, prompt, ms: Date.now() - t0, asset: null, error: String(e).slice(0, 200) };
          }
        })
      );
      mkdirSync('e2e/shots/live', { recursive: true });
      writeFileSync(`e2e/shots/live/${model}.json`, JSON.stringify(results, null, 1));
      for (const r of results) {
        const parts = r.asset?.recipe?.parts.length ?? (r.asset?.blueprint ? r.asset.blueprint.volumes.length + (r.asset.blueprint.details?.length ?? 0) : 0);
        console.log(`${model} | ${r.category} | ${r.prompt} | ${r.ms}ms | ${r.error ?? `${parts} parts, footprint ${r.asset?.footprint}, cost ${r.asset?.cost}`}`);
      }
      expect(results.filter((r) => r.asset).length).toBeGreaterThanOrEqual(PROMPTS.length - 1);
    });
  }
});
