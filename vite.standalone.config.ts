import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { getRequestListener } from '@hono/node-server';
import react from '@vitejs/plugin-react';
import { Hono } from 'hono';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { createMemoryKv } from './src/server/adapters/memoryKv';
import { createOpenAiInterpreter } from './src/server/adapters/openAiInterpreter';
import { createOpenAiGenerator } from './src/server/adapters/providers';
import { createApi } from './src/server/app';
import { requestTestPlayer, testIdentity, TEST_PLAYER_SLOTS } from './src/shared/api/testPlayers';
import { PLAYTEST_FUNDS } from './src/server/services/walletService';

/**
 * Standalone browser build / dev server (no Reddit). It serves the same client
 * and mounts the same API as the Devvit server, backed by in-memory storage.
 * Pick an island with ?post=<id>; the default is "dev-island".
 */
type Connect = { middlewares: { use: (fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void } };

type DevWorld = { records: Map<string, string>; clockOffset: number };
const freshWorld = (): DevWorld => ({ records: new Map(), clockOffset: 0 });

// Vite reloads this config and its API modules after a server-side edit. Keep
// the play session in the Node process while allowing the new API code to load.
const localWorld = (root: string, port: number): DevWorld => {
  const runtime = globalThis as typeof globalThis & { islandsDevWorlds?: Map<string, DevWorld> };
  const worlds = runtime.islandsDevWorlds ??= new Map();
  const key = JSON.stringify([root, port, process.env.ISLANDS_MOCK, process.env.ISLANDS_TEST_FUNDS]);
  let world = worlds.get(key);
  if (!world) {
    world = freshWorld();
    worlds.set(key, world);
  }
  return world;
};

const mountApi = (server: Connect, world: DevWorld): void => {
  const kv = createMemoryKv(world.records);
  // The key lives in .env (git-ignored) and stays on the server side: it is never sent to the browser.
  const env = loadEnv('development', process.cwd(), 'OPENAI_');
  const key = process.env.ISLANDS_MOCK === '1' ? '' : (env.OPENAI_API_KEY ?? '');
  const model = env.OPENAI_MODEL || 'gpt-6-luna';
  console.log(key ? `[islands] AI: OpenAI ${model}` : '[islands] AI: mock (no OPENAI_API_KEY in .env, or ISLANDS_MOCK=1)');
  const testFunds = process.env.ISLANDS_TEST_FUNDS === '1' ||
    (process.env.ISLANDS_MOCK !== '1' && process.env.ISLANDS_TEST_FUNDS !== '0');
  if (testFunds) console.log(`[islands] test stipend: +${PLAYTEST_FUNDS.coins} Coins and +${PLAYTEST_FUNDS.gold} Studio Gold once per player (ISLANDS_TEST_FUNDS=0 disables it)`);
  // Dev-only clock offset: GET /dev/advance?hours=6 moves the island's time forward.
  const app = new Hono();
  app.get('/dev/advance', (c) => {
    const hours = Math.min(48, Math.max(0, Number(c.req.query('hours') ?? '1') || 0));
    world.clockOffset += hours * 3_600_000;
    return c.json({ advancedHours: hours, totalOffsetHours: world.clockOffset / 3_600_000 });
  });
  app.route(
    '/api',
    createApi({
      kv,
      now: () => Date.now() + world.clockOffset,
      openBuild: (req) => req.headers.get('x-dev-open-land') === '1',
      ...(key ? { generator: createOpenAiGenerator(key, model, fetch as never), interpreter: createOpenAiInterpreter(key, model, fetch as never) } : {}),
      // Standalone only: ?user=<name> in the page URL picks who you are, so several players can be tried side by side.
      getContext: async (req) => {
        const name = (req.headers.get('x-dev-user') ?? 'dev_builder').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'dev_builder';
        const userId = name === 'dev_builder' ? 't2_dev' : `t2_${name}`;
        const real = { userId, username: name };
        const players = req.headers.get('x-dev-test-players') === '1';
        const slot = players ? requestTestPlayer(req) : null;
        return { postId: req.headers.get('x-dev-post') ?? 'dev-island', ...(slot ? testIdentity(real, slot) : real), subredditName: 'dev', playtestFunds: testFunds,
          ...(players && { testPlayers: { slots: TEST_PLAYER_SLOTS, active: slot } }) };
      },
    })
  );
  const listener = getRequestListener(app.fetch);
  server.middlewares.use((req, res, next) => {
    if (typeof req.url === 'string' && (req.url.startsWith('/api/') || req.url.startsWith('/dev/'))) void listener(req, res);
    else next();
  });
};

const devApi = (): Plugin => ({
  name: 'standalone-dev-api',
  configureServer: server => mountApi(server, localWorld(server.config.root, server.config.server.port)),
  configurePreviewServer: server => mountApi(server, freshWorld()),
});

export default defineConfig({
  root: 'src/client',
  plugins: [react(), devApi()],
  server: { port: 5173, host: '127.0.0.1' },
  preview: { port: 5173, host: '127.0.0.1' },
  build: {
    outDir: '../../dist-standalone',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        game: fileURLToPath(new URL('./src/client/game.html', import.meta.url)),
        splash: fileURLToPath(new URL('./src/client/splash.html', import.meta.url)),
      },
    },
  },
});
