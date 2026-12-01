import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { openGame } from './helpers';

/**
 * Renders the assets produced by the live OpenAI test (src/server/live) with
 * the real engine and lays them out as a contact sheet for visual review.
 * Skipped when no live results exist.
 */

const DIR = 'e2e/shots/live';

type Result = { model: string; category: string; prompt: string; ms: number; asset: { id: string } | null; error: string | null };

test('live generation gallery', async ({ page, browser }) => {
  test.skip(!existsSync(DIR), 'no live results; run the live vitest config first');
  const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));
  test.skip(files.length === 0, 'no live results');
  const all: Result[] = files.flatMap((f) => JSON.parse(readFileSync(`${DIR}/${f}`, 'utf8')) as Result[]);

  await page.setViewportSize({ width: 900, height: 600 });
  await openGame(page, 'adaptive=0&quality=low');
  const urls = await page.evaluate((items) => {
    const e = (window as unknown as { __engine: { previewAsset: (def: unknown, px: number) => string | null } }).__engine;
    return items.map((r) => (r.asset ? e.previewAsset(r.asset, 220) : null));
  }, all);

  const models = [...new Set(all.map((r) => r.model))];
  const prompts = [...new Set(all.map((r) => r.prompt))];
  const cell = (m: string, p: string): string => {
    const i = all.findIndex((r) => r.model === m && r.prompt === p);
    const r = all[i];
    if (!r) return '<td></td>';
    const img = urls[i] ? `<img src="${urls[i]}">` : `<div class="err">${r.error ?? 'no image'}</div>`;
    return `<td>${img}<small>${(r.ms / 1000).toFixed(1)}s</small></td>`;
  };
  const html = `<style>
    body{margin:0;padding:16px;background:#f4ead4;font:600 13px system-ui;color:#4b3a2e}
    table{border-collapse:separate;border-spacing:8px}
    td,th{background:#fbf4e4;border-radius:12px;padding:6px;text-align:center;vertical-align:middle}
    th{background:none;max-width:150px}
    img{width:200px;height:200px;display:block}
    small{opacity:.6} .err{width:200px;height:200px;display:grid;place-items:center;color:#c2412d;font-size:11px}
  </style><table><tr><th></th>${models.map((m) => `<th>${m}</th>`).join('')}</tr>
  ${prompts.map((p) => `<tr><th>${p}</th>${models.map((m) => cell(m, p)).join('')}</tr>`).join('')}</table>`;

  const sheet = await browser.newPage({ viewport: { width: 190 + models.length * 228, height: 60 + prompts.length * 246 } });
  await sheet.setContent(html);
  await sheet.waitForTimeout(300);
  await sheet.screenshot({ path: 'e2e/shots/20-live-gallery.png', fullPage: true });
  await sheet.close();
});

/** Every hand-modelled animal, standing and sitting, rendered by the real engine (no AI involved). */
test('creature sheet', async ({ page, browser }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openGame(page, 'adaptive=0&quality=low');
  const kinds = ['cat', 'dog', 'horse', 'cow', 'sheep', 'pig', 'elephant', 'bear', 'rabbit', 'bird', 'fish', 'dragon'];
  const colors: Record<string, string> = { cat: '#e0a868', dog: '#c9a27a', horse: '#b08a5a', cow: '#f1e9da', sheep: '#f6f1e6', pig: '#f2b8b8', elephant: '#a9a7ad', bear: '#9a7558', rabbit: '#efe6da', bird: '#8fb4d9', fish: '#8fc7d9', dragon: '#86bf6e' };
  const sizes: Record<string, number> = { cat: 0.5, dog: 0.6, horse: 1.0, cow: 0.9, sheep: 0.7, pig: 0.7, elephant: 1.2, bear: 0.9, rabbit: 0.5, bird: 0.6, fish: 0.8, dragon: 0.8 };
  const urls = await page.evaluate(
    ([list, cols, szs]) => {
      const e = (window as unknown as { __engine: { previewAsset: (def: unknown, px: number) => string | null } }).__engine;
      const out: (string | null)[] = [];
      for (const pose of ['stand', 'sit'])
        for (const kind of list as string[]) {
          const quad = !['bird', 'fish', 'dragon'].includes(kind);
          if (pose === 'sit' && !quad) continue;
          out.push(
            e.previewAsset(
              { id: `sheet:${kind}:${pose}`, name: kind, category: 'landmark', footprint: [2, 2], cost: 1, scaleRange: [1, 1], walkable: false, recipe: { version: 1, footprint: [2, 2], parts: [{ shape: 'box', pos: [0, 0.06, 0], size: [1.6, 0.12, 1.8], color: '#c2baad' }], creatures: [{ kind, pos: [0, 0.12, 0], size: (szs as Record<string, number>)[kind], facing: -65, pose, color: (cols as Record<string, string>)[kind] }] } },
              260
            )
          );
        }
      return out;
    },
    [kinds, colors, sizes] as const
  );
  const html = `<style>body{margin:0;padding:14px;background:#f4ead4;display:grid;grid-template-columns:repeat(6,1fr);gap:8px}img{width:100%;background:#fbf4e4;border-radius:12px}</style>${urls.map((u) => (u ? `<img src="${u}">` : '<div></div>')).join('')}`;
  const sheet = await browser.newPage({ viewport: { width: 1320, height: 940 } });
  await sheet.setContent(html);
  await sheet.waitForTimeout(300);
  await sheet.screenshot({ path: 'e2e/shots/62-creatures.png', fullPage: true });
  await sheet.close();
});

test('set piece sheet', async ({ page, browser }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openGame(page, 'adaptive=0&quality=low');
  const pieces: [string, [number, number], number, string, string][] = [
    ['ferris_wheel', [3, 2], 3.2, '#f4efe6', '#e58f7e'],
    ['lighthouse', [2, 2], 4, '#f7f2ea', '#d9685a'],
    ['windmill', [2, 2], 3, '#f4efe6', '#c98a5a'],
    ['carousel', [2, 2], 1.9, '#e58f7e', '#f3d38a'],
  ];
  const urls = await page.evaluate((list) => {
    const e = (window as unknown as { __engine: { previewAsset: (def: unknown, px: number) => string | null } }).__engine;
    return list.map(([kind, fp, size, color, accent]) =>
      e.previewAsset({ id: `sheet:${kind}`, name: kind, category: 'landmark', footprint: fp, cost: 1, scaleRange: [1, 1], walkable: false, recipe: { version: 1, footprint: fp, parts: [], setpieces: [{ kind, pos: [0, 0, 0], size, facing: 0, color, accent }] } }, 520)
    );
  }, pieces);
  expect(urls.every((u) => typeof u === 'string' && u.length > 1000)).toBe(true);
  const html = `<style>body{margin:0;padding:14px;background:#f4ead4;display:grid;grid-template-columns:repeat(4,1fr);gap:8px}img{width:100%;background:#fbf4e4;border-radius:12px}</style>${urls.map((u) => `<img src="${u}">`).join('')}`;
  const sheet = await browser.newPage({ viewport: { width: 1400, height: 400 } });
  await sheet.setContent(html);
  await sheet.waitForTimeout(300);
  await sheet.screenshot({ path: 'e2e/shots/69-setpieces.png', fullPage: true });
  await sheet.close();
});
