// Checks which OpenAI models this key can use and how they answer a tiny
// structured-output request. Reads the key from .env; never prints it.
import { readFileSync } from 'node:fs';

const env = Object.fromEntries(
  readFileSync(new URL('../.env', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()])
);
const key = env.OPENAI_API_KEY;
if (!key) throw new Error('OPENAI_API_KEY missing in .env');
const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };

const list = await fetch('https://api.openai.com/v1/models', { headers });
if (!list.ok) {
  console.log('models: HTTP', list.status, (await list.text()).slice(0, 300));
  process.exit(1);
}
const ids = (await list.json()).data.map((m) => m.id);
const small = ids.filter((id) => /nano|mini|luna|lite/.test(id) && !/audio|tts|realtime|transcribe|search|image|embedding/.test(id)).sort();
console.log('small text models:', small.join(', ') || '(none)');

const candidates = process.argv.slice(2).length ? process.argv.slice(2) : small.slice(0, 6);
for (const model of candidates) {
  for (const extra of [{}, { reasoning_effort: 'minimal' }, { reasoning_effort: 'low' }]) {
    const t0 = Date.now();
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        ...extra,
        messages: [
          { role: 'system', content: 'Output one JSON object matching the schema.' },
          { role: 'user', content: 'A red box 1 wide.' },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'box', schema: { type: 'object', properties: { color: { type: 'string' }, width: { type: 'number' } }, required: ['color', 'width'] } },
        },
      }),
    });
    const body = await res.json();
    const ms = Date.now() - t0;
    if (!res.ok) {
      console.log(`${model} ${JSON.stringify(extra)} -> HTTP ${res.status}: ${String(body.error?.message).slice(0, 140)}`);
      continue;
    }
    console.log(`${model} ${JSON.stringify(extra)} -> ${ms}ms, ${JSON.stringify(body.usage)}, ${body.choices[0].message.content}`);
    break;
  }
}
