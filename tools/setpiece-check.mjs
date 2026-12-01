// Asks the running dev server (real OpenAI if .env has a key) for a few big landmarks and
// reports whether the generator used the hand-modelled set pieces. Usage: node tools/setpiece-check.mjs
const base = 'http://127.0.0.1:5173';
const prompts = [
  ['대관람차', [3, 2]],
  ['빨간 줄무늬 등대', [2, 2]],
  ['a windmill on a hill', [2, 2]],
  ['회전목마', [2, 2]],
  ['고양이 동상', [2, 2]],
];
let n = 0;
for (const [prompt, footprint] of prompts) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'x-dev-post': `sp-${Date.now()}`, 'x-dev-user': `sp${Date.now() % 100000}${n++}` };
  const t0 = Date.now();
  const r = await (await fetch(`${base}/api/assets/create`, { method: 'POST', headers, body: JSON.stringify({ prompt, category: 'landmark', footprint }) })).json();
  const recipe = r.asset?.recipe;
  if (!recipe) {
    console.log(`"${prompt}": ERROR ${JSON.stringify(r).slice(0, 160)}`);
    continue;
  }
  const pieces = (recipe.setpieces ?? []).map((p) => `${p.kind} ${p.size} tall`).join(', ') || 'none';
  const animals = (recipe.creatures ?? []).map((c) => `${c.kind} ${c.size}`).join(', ') || 'none';
  console.log(`"${prompt}" -> "${r.asset.name}" in ${Date.now() - t0} ms: set pieces [${pieces}], animals [${animals}], ${recipe.parts.length} other parts, cost ${r.asset.cost}`);
}
