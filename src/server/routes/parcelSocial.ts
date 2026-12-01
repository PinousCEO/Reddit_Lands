import { Hono, type Context } from 'hono';
import type { AppDeps } from '../app';
import type { RequestContext } from '../ports/kv';
import { guestbook, inbox, mailThread, sendMail, SocialError, writeBook } from '../services/parcelSocialService';

const player = (ctx: RequestContext) => {
  if (!ctx.userId) throw new SocialError('unauthorized', 'Log in to use your mailbox or write a note.');
  return { id: ctx.userId, name: ctx.username ?? ctx.userId };
};
const body = async (c: Context): Promise<Record<string, unknown>> => {
  const value: unknown = await c.req.json().catch(() => null);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SocialError('bad_request', 'Invalid request.');
  return value as Record<string, unknown>;
};
const before = (c: Context) => {
  const v = c.req.query('before');
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 1) throw new SocialError('bad_request', 'Invalid page.');
  return n;
};

export const parcelSocialRoutes = (deps: AppDeps) => {
  const api = new Hono();
  const handle = (run: (c: Context, post: string, ctx: RequestContext) => Promise<unknown>) => async (c: Context) => {
    try {
      const ctx = await deps.getContext(c.req.raw);
      if (!ctx.postId) throw new SocialError('no_post', 'Open the island from its post.');
      return c.json(await run(c, ctx.postId, ctx));
    } catch (error) {
      if (error instanceof SocialError) return c.json({ status: 'error', code: error.code, message: error.message }, error.status);
      console.error('Parcel correspondence failed', error);
      return c.json({ status: 'error', code: 'internal', message: 'Could not load or save this message.' }, 500);
    }
  };
  const now = deps.now ?? Date.now;
  api.get('/mail', handle((_c, _post, ctx) => inbox(deps.kv, player(ctx).id)));
  api.get('/mail/:threadId', handle((c, _post, ctx) => mailThread(deps.kv, player(ctx).id, c.req.param('threadId')!, before(c))));
  api.post('/mail/send', handle(async (c, post, ctx) => sendMail(deps.kv, post, player(ctx), await body(c), now())));
  for (const type of ['land', 'business'] as const) {
    api.get('/' + type + '/guestbook/:id', handle((c, post) => guestbook(deps.kv, post, type, c.req.param('id')!, before(c))));
    for (const action of ['intro', 'sign'] as const) {
      api.post('/' + type + '/guestbook/' + action, handle(async (c, post, ctx) => writeBook(deps.kv, post, player(ctx), type, action, await body(c), now())));
    }
  }
  return api;
};
