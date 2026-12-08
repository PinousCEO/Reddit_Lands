import { expect, it } from 'vitest';
import { createIsland } from '../../server/services/islandService';
import { golfMooring, postcardSite } from './harborSites';
import { chooseFishingCourt } from '../../shared/world/fishingCourt';

it('keeps the full floating golf deck offshore and away from the southern angling harbor', () => {
  for (const w of [24, 32, 48, 52, 64]) {
    const { x, z } = golfMooring(w);
    const court = chooseFishingCourt({ grid: { w, h: w, t: '' } });
    expect(x + 4.73).toBeLessThan(-w / 2);
    expect(z + 8.2).toBeLessThan(court.y0 - w / 2);
  }
});

it('uses an existing public lamp and yields its site when the plot becomes private', () => {
  const island = createIsland('lamp-square', 0);
  const lamp = island.objects.find(o => o.assetId === 'builtin:lamp')!;
  island.objects = [lamp];
  const site = postcardSite(island);
  expect(site).toEqual({ x: lamp.x - island.grid.w / 2, z: lamp.z - island.grid.h / 2 + .19, terrace: false });
  island.claims = [{ id: 'plot', owner: 'neighbor', ownerName: 'Neighbor', x0: Math.floor(lamp.x), y0: Math.floor(lamp.z), w: 1, d: 1 }];
  const terrace = postcardSite(island);
  expect(terrace.terrace).toBe(true);
  expect(terrace.x).toBeLessThan(-island.grid.w / 2);
  island.claims = [];
  lamp.owner = 'neighbor';
  expect(postcardSite(island)).toEqual(terrace);
  island.objects = [];
  expect(postcardSite(island)).toEqual(terrace);
});
