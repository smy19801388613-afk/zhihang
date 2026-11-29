/** Render the single vector master to web, Chromium extension, and Windows assets.
 * Run: npx tsx scripts/build-branding.ts (requires Playwright Chromium).
 */
import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const svg = await readFile(resolve(root, 'assets/branding/zhihang.svg'), 'utf8');
async function save(name: string, bytes: string | Buffer) {
  const target = resolve(root, name);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
}
const browser = await chromium.launch({ headless: true });
const images = new Map<number, Buffer>();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const size of [16, 24, 32, 48, 64, 128, 180, 256, 512]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>html,body{margin:0;width:100%;height:100%;background:transparent}svg{display:block;width:100%;height:100%}</style>${svg}`);
    images.set(size, await page.screenshot({ omitBackground: true }));
  }
} finally { await browser.close(); }

// Vista and later support PNG-compressed ICO frames. Keep every common shell size.
const sizes = [16, 24, 32, 48, 64, 128, 256];
const header = Buffer.alloc(6 + sizes.length * 16);
header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
for (const [index, size] of sizes.entries()) {
  const frame = images.get(size)!; const pos = 6 + index * 16;
  header[pos] = size === 256 ? 0 : size; header[pos + 1] = header[pos];
  header.writeUInt16LE(1, pos + 4); header.writeUInt16LE(32, pos + 6);
  header.writeUInt32LE(frame.length, pos + 8); header.writeUInt32LE(offset, pos + 12);
  offset += frame.length;
}
const ico = Buffer.concat([header, ...sizes.map(size => images.get(size)!)]);
await save('assets/branding/zhihang.ico', ico);
await save('assets/branding/zhihang-256.png', images.get(256)!);
await save('assets/branding/zhihang-512.png', images.get(512)!);
await save('public/branding/zhihang.svg', svg);
await save('public/branding/favicon.ico', ico);
await save('public/branding/favicon-32.png', images.get(32)!);
await save('public/branding/apple-touch-icon.png', images.get(180)!);
for (const size of [16, 32, 48, 128]) await save(`extensions/zhihang-capture/icons/${size}.png`, images.get(size)!);
console.log('Brand assets generated from assets/branding/zhihang.svg.');
