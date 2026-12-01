// Measures a real day of the economy on the running dev server: opens the island's
// buildings one after another (each by a different player) and reports what every
// shop takes in over 24 hours. Usage: node tools/balance-check.mjs
const base = 'http://127.0.0.1:5173';
const texts = ['coffee and cake', 'a souvenir shop', 'a noodle restaurant', 'a flower shop', 'a bakery', 'a toy store', 'a tea house', 'a bookshop'];
const post = `balance-${Date.now()}`;
const hdr = (user) => ({ 'Content-Type': 'application/json; charset=utf-8', 'x-dev-post': post, 'x-dev-user': user, 'x-dev-open-land': '1' });
const call = async (user, path, body) => (await fetch(base + path, body ? { method: 'POST', headers: hdr(user), body: JSON.stringify(body) } : { headers: hdr(user) })).json();

const init = await call('u0', '/api/init');
const buildings = init.island.objects.filter((o) => /^builtin:/.test(o.assetId) && !/tree|bush|rock|well|bench|lamp|fountain|lighthouse|flower|fence|crate|barrel|sign|statue|stall/.test(o.assetId));
console.log('island buildings:', buildings.map((b) => b.assetId.replace('builtin:', '')).join(', '));
console.log('start coins', init.wallet.balance);
let opened = 0;
for (const steps of [1, 2, 4, 8]) {
  while (opened < Math.min(steps, buildings.length)) {
    const b = buildings[opened];
    const r = await call(`u${opened}`, '/api/business/validate', { objectId: b.id, description: texts[opened % texts.length] });
    if (!r.business) console.log('  could not open', b.assetId, JSON.stringify(r).slice(0, 120));
    opened++;
  }
  // Start from a fresh day so the numbers are one whole day.
  // At most one day is caught up per look, so look once a day: after the second look "yesterday" is one whole day.
  await fetch(`${base}/dev/advance?hours=24`);
  await call('u0', '/api/economy');
  await fetch(`${base}/dev/advance?hours=24`);
  const eco = (await call('u0', '/api/economy')).economy;
  const shops = eco.places.filter((p) => p.licensed);
  console.log(`\n${shops.length} shops open, population ${eco.population}`);
  for (const p of shops) console.log(`  ${(p.label ?? p.name).padEnd(22)} whole day yesterday: net ${String(p.netYesterday).padStart(6)}  | sells ${p.offers.map((o) => `${o.name} ${o.price}`).join(', ')}`);
}
