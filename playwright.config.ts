import { defineConfig } from '@playwright/test';

const PORT = 5199;

/** End-to-end tests run against the standalone dev server (same client + API as Reddit). */
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // Use an installed browser so no download is needed; real GPU for WebGL.
    channel: process.env.PW_CHANNEL ?? 'chrome',
    headless: true,
    launchOptions: {
      args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl'],
    },
  },
  webServer: {
    command: `npx vite --config vite.standalone.config.ts --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}/game.html`,
    reuseExistingServer: true,
    env: { ISLANDS_MOCK: '1' },
    timeout: 60_000,
  },
});
