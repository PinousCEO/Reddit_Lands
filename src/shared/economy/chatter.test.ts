import { describe, expect, it } from 'vitest';
import { crownLine, chatterLine, neighborExchange, purchaseLine, tidyLine, visitLine, type ChatPlace } from './chatter';

const shop = (over: Partial<ChatPlace> = {}, offer: Partial<ChatPlace['offers'][number]> = {}): ChatPlace => ({
  label: 'Flower Shop',
  licensed: true,
  isNew: false,
  quality: 0.55,
  attraction: 20,
  offers: [{ name: 'Flowers', price: 10, dear: 0.5, soldOut: false, free: false, ...offer }],
  ...over,
});
const all = (place: ChatPlace | null, mode: 'idle' | 'walk' | 'queue' | 'watch' = 'idle', hour = 12): string[] => Array.from({ length: 60 }, (_, i) => chatterLine({ place, mode, hour }, i * 7 + 1));

describe('what residents say', () => {
  it('keeps a sellout consistent, varies receipts, and lets the next person in line answer', () => {
    const sold = all(shop({}, { soldOut: true, dear: 0.1 }), 'queue');
    expect(sold.every(line => line.includes('flowers') && !/take two/.test(line))).toBe(true);
    const receipts = new Set([1, 2, 3].map(n => visitLine('value', 'Coffee Shop', 'Coffee', 7, undefined, n)));
    expect(receipts.size).toBeGreaterThan(1);
    for (const line of receipts) expect(line).toMatch(/7.*coffee/);
    expect(neighborExchange({ place: shop(), mode: 'queue', hour: 12 }, 1)).toEqual([
      "Were you ahead of me?", "No, go on. I'm still deciding.",
    ]);
  });
  it('a pricey shop is told so, with the real price and item', () => {
    const lines = all(shop({}, { price: 17, dear: 0.95 }));
    expect(lines.some((l) => /pricey|Ouch|wallet says no|Maybe next time/.test(l))).toBe(true);
    expect(lines.some((l) => l.includes('17'))).toBe(true);
    expect(lines.some((l) => l.includes('flowers'))).toBe(true);
    expect(lines.every((l) => !/steal|Cheap/.test(l))).toBe(true);
  });

  it('a cheap shop is praised for it, never called expensive', () => {
    const lines = all(shop({}, { price: 5, dear: 0.05 }));
    expect(lines.some((l) => /steal|Cheap|take two/.test(l))).toBe(true);
    expect(lines.every((l) => !/pricey|Ouch/.test(l))).toBe(true);
  });

  it('new, sold out, queueing, free, shabby and excellent places each get their own remarks', () => {
    expect(all(shop({ isNew: true })).some((l) => /just opened|new/.test(l))).toBe(true);
    expect(all(shop({}, { soldOut: true })).some((l) => /Sold out|No more/.test(l))).toBe(true);
    expect(all(shop(), 'queue').some((l) => /line|waiting|Everyone wants/.test(l))).toBe(true);
    expect(all(shop({ label: 'Skywalk' }, { name: 'Skywalk Entry', price: 0, dear: 0, free: true })).some((l) => /free/i.test(l))).toBe(true);
    expect(all(shop({ quality: 0.3 })).some((l) => /more love|bare|fine, I guess/.test(l))).toBe(true);
    expect(all(shop({ quality: 0.85 })).some((l) => /take my time|bring my sister|afternoon free/.test(l))).toBe(true);
  });

  it('sights are admired, closed buildings are wished open, and open ground follows the time of day', () => {
    const sight = all({ label: 'Lighthouse', licensed: false, isNew: false, quality: 0.4, attraction: 60, offers: [] });
    expect(sight.every((l) => l.includes('Lighthouse'))).toBe(true);
    const closed = all({ label: 'Cottage', licensed: false, isNew: false, quality: 0.4, attraction: 15, offers: [] });
    expect(closed.some((l) => /sold something|closed|open a shop/.test(l))).toBe(true);
    expect(all(null, 'walk', 12).some((l) => /day|breeze|sea/.test(l))).toBe(true);
    expect(all(null, 'walk', 23).every((l) => /night|quiet|home|waves/.test(l))).toBe(true);
  });

  it('is deterministic and always says something', () => {
    expect(chatterLine({ place: shop(), mode: 'idle', hour: 9 }, 42)).toBe(chatterLine({ place: shop(), mode: 'idle', hour: 9 }, 42));
    for (const l of all(shop())) expect(l.length).toBeGreaterThan(5);
  });

  it('distinguishes a different errand from choosing a rival and relays repeated refusals by shop', () => {
    expect(visitLine('otherNeed', 'Bookshop', null, 0, undefined)).toContain('something else');
    expect(visitLine('substitute', 'Bookshop', null, 0, undefined)).toContain('same thing nearby');
    const report = shop({ feedback: [{ reason: 'budget', count: 3 }] });
    const line = chatterLine({ place: report, mode: 'walk', hour: 12 }, 6);
    expect(line).toContain("couldn't afford");
    expect(line).toContain(report.label);
  });
});

describe('what a buyer says', () => {
  const after = (place: ChatPlace, price: number, drawnBy: string | null = null): string[] => Array.from({ length: 50 }, (_, i) => purchaseLine(place, { name: 'Flowers', price }, drawnBy, i * 3 + 1));

  it('a dear purchase is grumbled about with the real price; a cheap one is celebrated', () => {
    const dear = after(shop({}, { price: 12, dear: 1 }), 12);
    expect(dear.some((l) => /stings|a lot for|Barely/.test(l))).toBe(true);
    expect(dear.some((l) => l.includes('12'))).toBe(true);
    const cheap = after(shop({}, { price: 4, dear: 0 }), 4);
    expect(cheap.some((l) => /Bargain|So cheap|paid more/.test(l))).toBe(true);
    expect(cheap.every((l) => !/stings|a lot for/.test(l))).toBe(true);
  });

  it('gives the landmark next door its due, and speaks of quality', () => {
    const near = after(shop({}, { price: 8, dear: 0.5 }), 8, 'Founder Statue');
    expect(near.some((l) => l.includes('Founder Statue'))).toBe(true);
    expect(after(shop({ quality: 0.9 }), 8).some((l) => /Lovely|knows what/.test(l))).toBe(true);
    expect(after(shop({ quality: 0.3 }), 8).some((l) => /could be nicer|bare/.test(l))).toBe(true);
    expect(after(shop(), 8).every((l) => !l.includes('null'))).toBe(true);
    // Flowers are not food: nobody calls them delicious.
    expect(after(shop({ quality: 0.9 }), 8).every((l) => !/delicious/i.test(l))).toBe(true);
  });
});

it('never doubles an article when a name brings its own', () => {
  expect(tidyLine('I always slow down when I pass the The Last Fluke.')).toBe('I always slow down when I pass The Last Fluke.');
  expect(tidyLine('Wait till you see the Tide Clock from this side.')).toBe('Wait till you see the Tide Clock from this side.');
  expect(tidyLine('the Theatre is open')).toBe('the Theatre is open');
});

describe("a champion's place", () => {
  it('passers-by and buyers say the owner holds an island crown', () => {
    const place = { label: 'Tide Cafe', licensed: true, isNew: false, quality: 0.6, attraction: 30,
      offers: [{ name: 'Coffee', price: 9, dear: 0.3, soldOut: false, free: false }],
      crown: [{ game: 'fishing' as const, detail: 'Sea bass · 68 cm' }] };
    const said = Array.from({ length: 60 }, (_, seed) => chatterLine({ place, mode: 'walk', hour: 12 }, seed));
    const about = said.filter(line => /fishing|68 cm sea bass/.test(line));
    // Often enough to be noticed, not every line.
    expect(about.length).toBeGreaterThan(8);
    expect(about.length).toBeLessThan(40);
    expect(said.some(line => line.includes('a 68 cm sea bass'))).toBe(true);
    expect(chatterLine({ place: { ...place, crown: undefined }, mode: 'walk', hour: 12 }, 1)).not.toMatch(/champion|record/);
    expect(crownLine({ game: 'golf', detail: 'Level 7' }, 'Tide Cafe', 0, true)).toMatch(/golf/i);
  });
});
