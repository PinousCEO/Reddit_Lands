// Opens a shop on the running dev server at the lowest and at the highest
// price and reports what really sells as island time passes.
// Usage: node tools/sales-check.mjs
const base = 'http://127.0.0.1:5173';
const run = async (label, pick) => {
  const post = `sales-${label}-${Date.now()}`;
  const headers = { 'Content-Type': 'application/json', 'x-dev-post': post, 'x-dev-user': `seller${label}`, 'x-dev-open-land': '1' };
  const call = async (path, body) => (await fetch(base + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers })).json();
  const init = await call('/api/init');
  const shop = init.island.objects.find((o) => o.assetId === 'builtin:bakery');
  const opened = await call('/api/business/validate', { objectId: shop.id, description: 'Flower Shop. We sell flowers.' });
  const offer = opened.business.report.approved[0];
  const price = pick(offer.priceRange);
  await call('/api/business/price', { objectId: shop.id, offerId: offer.id, price });
  const rows = [];
  for (const minutes of [2, 5, 10, 30]) {
    await fetch(`${base}/dev/advance?hours=${(minutes - (rows.at(-1)?.minutes ?? 0)) / 60}`);
    const eco = (await call('/api/economy')).economy;
    const p = eco.places.find((x) => x.objectId === shop.id);
    rows.push({ minutes, sales: p.salesToday, visitors: p.visitorsToday, revenue: p.revenueToday, islandVisits: eco.places.reduce((n, x) => n + x.visitorsToday, 0), residents: eco.population });
  }
  console.log(`\n${label}: "${offer.name}" at ${price} (allowed ${offer.priceRange.join('-')}), limit ${offer.dailyLimit}/day`);
  for (const r of rows) console.log(`  after ${String(r.minutes).padStart(2)} min: ${r.sales} sold, ${r.revenue} coins in, ${r.islandVisits} visits on the whole island (${r.residents} residents)`);
};
await run('cheap', (range) => range[0]);
await run('dear', (range) => range[1]);
