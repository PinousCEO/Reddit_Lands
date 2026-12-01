import { test, type Page } from '@playwright/test';
import { openGame, waitFrames } from './helpers';

/**
 * Performance probe under realistic display conditions (large window, HiDPI).
 * Prints numbers; thresholds live in game.spec / editor.spec.
 */

type Probe = { fps: number; pixelRatio: number; lastBuildMs: number; w: number; h: number };

const probe = (page: Page): Promise<Probe> =>
  page.evaluate(() => {
    const e = (window as unknown as { __engine: { getStats: () => { fps: number; pixelRatio: number }; lastBuildMs: number; renderer: { domElement: HTMLCanvasElement } } }).__engine;
    const s = e.getStats();
    return { fps: s.fps, pixelRatio: s.pixelRatio, lastBuildMs: e.lastBuildMs, w: e.renderer.domElement.width, h: e.renderer.domElement.height };
  });

/** Measures real frame pacing over a window of frames, independent of the engine's own counter. */
const measureFps = (page: Page, frames = 90): Promise<{ fps: number; worstMs: number }> =>
  page.evaluate(
    (n) =>
      new Promise<{ fps: number; worstMs: number }>((resolve) => {
        let last = performance.now();
        const start = last;
        let worst = 0;
        let count = 0;
        const tick = (): void => {
          const now = performance.now();
          worst = Math.max(worst, now - last);
          last = now;
          if (++count >= n) resolve({ fps: Math.round((count * 1000) / (now - start)), worstMs: Math.round(worst) });
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    frames
  );

for (const cfg of [
  { name: '1440p @2x (4K-class laptop / retina)', width: 2560, height: 1340, dpr: 2 },
  { name: '1080p @1.25x (typical Windows laptop)', width: 1920, height: 960, dpr: 1.25 },
]) {
  test(`perf: ${cfg.name}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: cfg.width, height: cfg.height }, deviceScaleFactor: cfg.dpr });
    const page = await context.newPage();
    await openGame(page, `post=perf-${Date.now()}`);
    await waitFrames(page, 60);
    const view = await measureFps(page);
    const p1 = await probe(page);
    console.log(`[${cfg.name}] view: ${view.fps} fps (worst frame ${view.worstMs}ms), canvas ${p1.w}x${p1.h}, pixelRatio ${p1.pixelRatio}`);

    // Paint a long stroke and measure pacing while the scene rebuilds.
    await page.getByTestId('tool-build').click();
    await page.getByTestId('terrain-5').click();
    await page.getByTestId('brush-2').click();
    const cx = cfg.width / 2;
    const cy = cfg.height / 2;
    await page.mouse.move(cx - 150, cy);
    await page.mouse.down();
    const stroke = (async () => {
      for (let i = 0; i <= 60; i++) {
        await page.mouse.move(cx - 150 + i * 5, cy + Math.sin(i / 6) * 40);
        await page.waitForTimeout(16);
      }
    })();
    const paint = await measureFps(page, 50);
    await stroke;
    await page.mouse.up();
    const p2 = await probe(page);
    console.log(`[${cfg.name}] painting: ${paint.fps} fps (worst frame ${paint.worstMs}ms), last rebuild ${p2.lastBuildMs}ms`);
    await waitFrames(page, 150);
    const settled = await measureFps(page);
    const p3 = await probe(page);
    console.log(`[${cfg.name}] after adapting: ${settled.fps} fps, canvas ${p3.w}x${p3.h}, pixelRatio ${p3.pixelRatio}`);
    await context.close();
  });
}
