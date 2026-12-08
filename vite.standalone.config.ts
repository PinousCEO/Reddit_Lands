import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { getRequestListener } from '@hono/node-server';
import react from '@vitejs/plugin-react';
import { Hono } from 'hono';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { createMemoryKv } from './src/server/adapters/memoryKv';
import { createOpenAiInterpreter } from './src/server/adapters/openAiInterpreter';
import { createOpenAiGenerator } from './src/server/adapters/providers';
import { createApi } from './src/server/app';
import { earn, PLAYTEST_FUNDS } from './src/server/services/walletService';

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
const localWorld = (root: string, port: number, mode: string): DevWorld => {
  const runtime = globalThis as typeof globalThis & { islandsDevWorlds?: Map<string, DevWorld> };
  const worlds = runtime.islandsDevWorlds ??= new Map();
  const key = JSON.stringify([root, port, mode, process.env.ISLANDS_MOCK, process.env.ISLANDS_TEST_FUNDS]);
  let world = worlds.get(key);
  if (!world) {
    world = freshWorld();
    worlds.set(key, world);
  }
  return world;
};

const mountApi = async (server: Connect, world: DevWorld, mode: string): Promise<void> => {
  let defaultPost = 'dev-island';
  if (mode === 'harbor') {
    const { HARBOR_POST } = await import('./tools/harborPreview/town');
    defaultPost = HARBOR_POST;
    if (!world.records.size) {
      const staged = new Map<string, string>();
      const { seedHarbor } = await import('./tools/harborPreview/seed');
      await seedHarbor(createMemoryKv(staged), Date.now());
      world.records = staged;
    }
    const { seedTidewater } = await import('./tools/harborPreview/tidewater');
    const staged = new Map(world.records);
    await seedTidewater(createMemoryKv(staged), Date.now() + world.clockOffset);
    const { seedTwinwater } = await import('./tools/harborPreview/twinwater');
    await seedTwinwater(createMemoryKv(staged), Date.now() + world.clockOffset);
    const { seedRegulars } = await import('./tools/harborPreview/regulars');
    await seedRegulars(createMemoryKv(staged), Date.now() + world.clockOffset);
    world.records = staged;
  }
  const kv = createMemoryKv(world.records);
  // The key lives in .env (git-ignored) and stays on the server side: it is never sent to the browser.
  const env = loadEnv('development', process.cwd(), 'OPENAI_');
  const key = mode === 'harbor' || process.env.ISLANDS_MOCK === '1' ? '' : (env.OPENAI_API_KEY ?? '');
  const model = env.OPENAI_MODEL || 'gpt-6-luna';
  console.log(mode === 'harbor' ? '[harbor preview] Built-in AI designs loaded. New Studio orders use the local test generator.'
    : key ? `[islands] AI: OpenAI ${model}` : '[islands] AI: mock (no OPENAI_API_KEY in .env, or ISLANDS_MOCK=1)');
  const testFunds = process.env.ISLANDS_TEST_FUNDS === '1' ||
    (process.env.ISLANDS_MOCK !== '1' && process.env.ISLANDS_TEST_FUNDS !== '0');
  if (testFunds) console.log(`[islands] test stipend: +${PLAYTEST_FUNDS.coins} Coins and +${PLAYTEST_FUNDS.gold} Studio Gold once per player (ISLANDS_TEST_FUNDS=0 disables it)`);
  // Dev-only clock offset: GET /dev/advance?hours=6 moves the island's time forward.
  const app = new Hono();
  // Standalone only: ?user=<name> in the page URL picks who you are, so several players can be tried side by side.
  const devUserId = (req: Request): string => {
    const name = (req.headers.get('x-dev-user') ?? 'dev_builder').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'dev_builder';
    return name === 'dev_builder' ? 't2_dev' : `t2_${name}`;
  };
  // Dev-only: GET /dev/coins?amount=2600 credits the x-dev-user's wallet. Test fixtures that take over a village
  // building by rebuilding it pay its full price since rebuilds no longer get a credit; this puts it back.
  app.get('/dev/coins', async (c) => {
    const amount = Math.min(1_000_000, Math.max(0, Math.round(Number(c.req.query('amount') ?? '0') || 0)));
    return c.json(await earn(kv, devUserId(c.req.raw), amount));
  });
  app.get('/dev/advance', (c) => {
    const hours = Math.min(48, Math.max(0, Number(c.req.query('hours') ?? '1') || 0));
    world.clockOffset += hours * 3_600_000;
    return c.json({ advancedHours: hours, totalOffsetHours: world.clockOffset / 3_600_000 });
  });
  if (mode === 'harbor') {
    const { mountRentals } = await import('./tools/harborPreview/rental');
    const communityPage = new URL('./tools/harborPreview/community.html',import.meta.url);
    app.get('/dev/community', async c => c.html(await readFile(communityPage,'utf8')));
    mountRentals(app,kv,() => Date.now() + world.clockOffset,defaultPost);
  }
  app.route(
    '/api',
    createApi({
      kv,
      now: () => Date.now() + world.clockOffset,
      openBuild: (req) => req.headers.get('x-dev-open-land') === '1',
      ...(key ? { generator: createOpenAiGenerator(key, model, fetch as never), interpreter: createOpenAiInterpreter(key, model, fetch as never) } : {}),
      getContext: async (req) => {
        const userId = devUserId(req);
        const name = userId === 't2_dev' ? 'dev_builder' : userId.slice(3);
        return { postId: req.headers.get('x-dev-post') ?? defaultPost, userId, username: name, subredditName: 'dev', playtestFunds: testFunds };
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
  configureServer: server => mountApi(server, localWorld(server.config.root, server.config.server.port, server.config.mode), server.config.mode),
  configurePreviewServer: server => mountApi(server, freshWorld(), server.config.mode),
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
