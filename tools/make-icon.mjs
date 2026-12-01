// Makes the app icon (assets/icon.png, 1024 x 1024, under 500 KB) from the game's own logo artwork.
// Run: node tools/make-icon.mjs
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const logo = readFileSync(resolve(root, 'design/lands-logos-island/10-sunrise-paper.png')).toString('base64');
const out = resolve(root, 'assets/icon.png');
const LIMIT = 500 * 1024;
mkdirSync(dirname(out), { recursive: true });

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
await page.setContent('<!doctype html><html><body style="margin:0"></body></html>');

// Painted art makes a large PNG. Each colour channel is rounded to fewer levels until the file fits the limit:
// the paper grain flattens a little, the picture stays the same.
const draw = (bits) => page.evaluate(async ({ src, bits }) => {
  const img = new Image();
  img.src = `data:image/png;base64,${src}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  const sky = ctx.createLinearGradient(0, 0, 0, 1024);
  sky.addColorStop(0, '#ffd9a8');
  sky.addColorStop(0.34, '#f7b98c');
  sky.addColorStop(0.62, '#8fd0cf');
  sky.addColorStop(1, '#2f8f96');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 1024, 1024);
  const width = 960, height = Math.round((width * img.naturalHeight) / img.naturalWidth);
  ctx.shadowColor = 'rgba(30, 60, 70, 0.35)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 18;
  ctx.drawImage(img, (1024 - width) / 2, (1024 - height) / 2, width, height);
  if (bits < 8) {
    const data = ctx.getImageData(0, 0, 1024, 1024);
    const step = 1 << (8 - bits);
    for (let i = 0; i < data.data.length; i += 4) {
      for (let c = 0; c < 3; c++) data.data[i + c] = Math.min(255, Math.round(data.data[i + c] / step) * step);
      data.data[i + 3] = 255;
    }
    ctx.putImageData(data, 0, 0);
  }
  return canvas.toDataURL('image/png').split(',')[1];
}, { src: logo, bits });

let written = 0;
for (const bits of [8, 6, 5, 4]) {
  const png = Buffer.from(await draw(bits), 'base64');
  written = png.length;
  writeFileSync(out, png);
  console.log(`${bits} bits per channel: ${png.length} bytes`);
  if (png.length <= LIMIT) break;
}
await browser.close();
console.log(out, statSync(out).size, 'bytes', written <= LIMIT ? '(within the 500 KB limit)' : '(STILL OVER THE LIMIT)');
