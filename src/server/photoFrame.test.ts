import { describe, it, expect } from 'vitest';
import { createMemoryKv } from './adapters/memoryKv';
import { harborGamesRoutes } from './routes/harborGames';
import { createIsland, islandKey } from './services/islandService';
import { PHOTO_FRAME } from '../shared/world/postcards';

describe('photo frames', () => {
  it('lets only the owner of a photo frame show a print from their album on this island, and everyone see it', async () => {
    const kv = createMemoryKv(),
      island = createIsland('quay', Date.now());
    const lamp = island.objects.find((o) => o.assetId === 'builtin:lamp')!;
    island.objects.push({ id: 'easel', assetId: PHOTO_FRAME, x: lamp.x, z: lamp.z, rot: 0, scale: 1, owner: 'Birch', ownerName: 'Birch' });
    // A plain decoration is not a frame, even when it is owned.
    island.objects.push({ ...lamp, id: 'my-lamp', owner: 'Birch', ownerName: 'Birch' });
    await kv.set(islandKey('quay'), JSON.stringify(island));
    let player: string | null = 'Birch';
    const app = harborGamesRoutes({ kv, getContext: () => ({ postId: 'quay', userId: player, username: player, subredditName: 'r' }) });
    const hang = (id: string, cardId: string | null) =>
      app.request('/shop-postcard/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cardId }) });
    const card = { id: crypto.randomUUID(), image: 'data:image/jpeg;base64,AA==', name: 'Birch', at: 1, subjects: ['Boat'], stamped: false };

    // The card must be in the owner's album on this island.
    expect((await hang('easel', card.id)).status).toBe(404);
    await kv.set('postcards:quay:Birch:' + card.id, JSON.stringify(card));
    expect((await hang('my-lamp', card.id)).status).toBe(403);
    expect((await hang('easel', card.id)).status).toBe(200);
    expect(await (await app.request('/postcard-walls')).json()).toEqual({ walls: { easel: card.id } });

    // A visitor sees the print but cannot replace or clear it, nor pin a print from their own album.
    player = 'Cedar';
    await kv.set('postcards:quay:Cedar:' + card.id, JSON.stringify({ ...card, name: 'Cedar' }));
    expect((await hang('easel', null)).status).toBe(403);
    expect((await hang('easel', card.id)).status).toBe(403);
    expect(await (await app.request('/shop-postcard/easel')).json()).toMatchObject({ card: { id: card.id, name: 'Birch' } });

    // Signed out, the frame is read-only.
    player = null;
    expect((await hang('easel', null)).status).toBe(403);

    // The owner takes it down; it leaves the island's list of hung prints.
    player = 'Birch';
    expect((await hang('easel', null)).status).toBe(200);
    expect(await (await app.request('/shop-postcard/easel')).json()).toEqual({ card: null });
    expect(await (await app.request('/postcard-walls')).json()).toEqual({ walls: {} });

    // When the frame changes hands, the old owner's print is no longer shown.
    await kv.set('postcards:quay:Birch:' + card.id, JSON.stringify(card));
    expect((await hang('easel', card.id)).status).toBe(200);
    const frame = island.objects.find((o) => o.id === 'easel')!;
    frame.owner = 'Cedar';
    await kv.set(islandKey('quay'), JSON.stringify(island));
    expect(await (await app.request('/shop-postcard/easel')).json()).toEqual({ card: null });
  });
});
