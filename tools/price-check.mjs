// Opens three different shops on the running dev server (real OpenAI if .env
// has a key) and reports how each is priced and what it really takes in over
// an island hour. Usage: node tools/price-check.mjs
const base = 'http://127.0.0.1:5173';
const cases = [
  ['builtin:cafe', '콜라와 과자를 파는 매점'],
  ['builtin:cafe', '버섯 판매점'],
  ['builtin:cafe', '껌, 콜라, 버섯, 양초, 꽃다발을 파는 잡화점'],
  ['builtin:cafe', '반려동물 판매점'],
  ['builtin:cafe', '전자제품 판매점. 컴퓨터와 노트북을 판다'],
];
let n = 0;
for (const [assetId, description] of cases) {
  const post = `price-${Date.now()}-${++n}`;
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'x-dev-post': post, 'x-dev-user': `pricer${n}`, 'x-dev-open-land': '1' };
  const call = async (path, body) => (await fetch(base + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers })).json();
  const init = await call('/api/init');
  const shop = init.island.objects.find((o) => o.assetId === assetId);
  const r = await call('/api/business/validate', { objectId: shop.id, description });
  if (!r.business) {
    console.log('ERROR', JSON.stringify(r).slice(0, 200));
    continue;
  }
  const rep = r.business.report;
  console.log(`\n"${description}" -> ${rep.label} (${r.interpreter.name})`);
  for (const o of rep.approved) console.log(`  ${o.name}: ${o.tier} x${o.scale}, price ${o.price} (allowed ${o.priceRange.join('-')}), costs ${o.unitCost} each, up to ${o.dailyLimit}/day`);
  for (const o of rep.rejected) console.log(`  (not possible: ${o.name})`);
  await fetch(`${base}/dev/advance?hours=1`);
  const eco = (await call('/api/economy')).economy;
  const p = eco.places.find((x) => x.objectId === shop.id);
  console.log(`  after one hour: ${p.salesToday} sold, ${p.revenueToday} coins in, ${p.revenueToday - p.netToday} out, net ${p.netToday}`);
}
