import { expect, type Page } from '@playwright/test';

export type Stats = { fps: number; drawCalls: number; triangles: number; pixelRatio: number; tufts: number; quality: string };

type EngineHandle = {
  frames: number;
  getStats: () => Stats;
  setMood: (mood: string, seconds?: number) => void;
};

/** Opens the game and waits until the engine has rendered real frames. */
export const openGame = async (page: Page, query = 'adaptive=0&quality=high', path = '/game.html'): Promise<string[]> => {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  // Older tests build anywhere; tests about land opt in to the real rules with land=1.
  // Light is held at midday unless a test asks for the running clock (time=auto).
  const timed = query.includes('time=') ? query.replace('time=auto', 'time=') : `${query}&time=day`;
  const full = timed.includes('land=1') ? timed : `${timed}&openland=1`;
  await page.goto(`${path}?${full}`);
  await page.waitForFunction(() => ((window as unknown as { __engine?: { frames: number } }).__engine?.frames ?? 0) > 20, undefined, {
    timeout: 60_000,
  });
  const skip = page.getByTestId('welcome-skip');
  if (!query.includes('welcome=1') && await skip.isVisible()) await skip.click();
  return errors;
};

/** Opens the feed view: a drawn title screen with the way in. It has no 3D engine to wait for. */
export const openSplash = async (page: Page, query = ''): Promise<string[]> => {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`/splash.html?${query}`);
  await page.getByTestId('enter').waitFor({ timeout: 60_000 });
  return errors;
};

/** Open the finished piece and explicitly add it to the draft on its original lot. */
export const useFinishedLot = async (page: Page): Promise<void> => {
  const pin = page.getByTestId('studio-delivery-inspect');
  await expect(pin).toBeVisible({ timeout: 30_000 });
  await pin.click();
  await page.getByTestId('studio-delivery-place').click();
};

export const engineStats =(page: Page): Promise<Stats> =>
  page.evaluate(() => (window as unknown as { __engine: EngineHandle }).__engine.getStats());

export const waitFrames = async (page: Page, count: number): Promise<void> => {
  const start = await page.evaluate(() => (window as unknown as { __engine: EngineHandle }).__engine.frames);
  await page.waitForFunction(
    (target) => (window as unknown as { __engine: EngineHandle }).__engine.frames >= target,
    start + count,
    { timeout: 60_000 }
  );
};
