// Draws the images that carry the mark and cannot take their colour from the page: the app icons, the mark the mails use, and the preview a link
// to Spine shows (og.png). They are the same vertebrae as `Logo.tsx` (the paths come from `vertebra.ts`'s rule, written out here because this is
// a plain script), in the pine of the public pages, and the preview's title is set in the serif the pages use, from the bundled font files.
// `node scripts/brand-images.mjs` in web/ writes into public/ (needs Google Chrome; CHROME names another). Run it again when the colours change.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const root = path.resolve(import.meta.dirname, '..');
const modules = path.resolve(root, '../node_modules');
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const PINE = '#1f4a3d';
const MINT = '#8fc9b4';
const MARK_ON_DARK_MAIL = '#8ec07c'; // the dark theme's brand-600 (palette.js), which the mails' dark scheme takes
const STONE = '#f1f2ee';
const NIGHT = '#0f1613';
const INK_ON_NIGHT = '#e9f0ec';

const n = v => +v.toFixed(2);
function vertebra(x, y, w, h) {
  const r = h * 0.19, waist = h * 0.26, x1 = x + w, y1 = y + h, top = y + h * 0.3, bottom = y + h * 0.7;
  return `M${n(x + r)} ${n(y)}H${n(x1 - r)}Q${n(x1)} ${n(y)} ${n(x1)} ${n(y + r)}C${n(x1 - waist)} ${n(top)} ${n(x1 - waist)} ${n(bottom)} ${n(x1)} ${n(y1 - r)}Q${n(x1)} ${n(y1)} ${n(x1 - r)} ${n(y1)}H${n(x + r)}Q${n(x)} ${n(y1)} ${n(x)} ${n(y1 - r)}C${n(x + waist)} ${n(bottom)} ${n(x + waist)} ${n(top)} ${n(x)} ${n(y + r)}Q${n(x)} ${n(y)} ${n(x + r)} ${n(y)}Z`;
}
// The mark in its 32-unit box: four vertebrae and the discs between them. It spans x 7..25, y 1.4..30.6.
const BODIES = [[9.5, 1.4, 13], [8.67, 9.2, 14.66], [7.83, 17, 16.34], [7, 24.8, 18]];
const DISCS = [[9.45, 7.6, 13.1], [8.7, 15.4, 14.6], [7.95, 23.2, 16.1]];
const mark = (color, height) => {
  const k = height / 29.2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="7 1.4 18 29.2" width="${18 * k}" height="${height}"><g fill="${color}">${BODIES.map(([x, y, w]) => `<path d="${vertebra(x, y, w, 5.8)}"/>`).join('')}</g><g fill="${color}" opacity="0.4">${DISCS.map(([x, y, w]) => `<rect x="${x}" y="${y}" width="${w}" height="1.2" rx="0.6"/>`).join('')}</g></svg>`;
};

const font = (family, file, weight) => `@font-face{font-family:'${family}';font-weight:${weight};src:url('${pathToFileURL(path.join(modules, file))}') format('woff2');}`;
const fonts = [
  font('Literata', '@fontsource/literata/files/literata-latin-400-normal.woff2', 400),
  font('Inter', '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', '100 900'),
].join('');

const square = (size, bg, color, share) => `<body style="margin:0;width:${size}px;height:${size}px;background:${bg};display:grid;place-items:center">${mark(color, size * share)}</body>`;
const images = [
  { file: 'icons/icon-512.png', w: 512, h: 512, html: square(512, STONE, PINE, 0.62) },
  { file: 'icons/icon-512-maskable.png', w: 512, h: 512, html: square(512, STONE, PINE, 0.46) },
  { file: 'icons/icon-192.png', w: 192, h: 192, html: square(192, STONE, PINE, 0.62) },
  { file: 'icons/apple-touch-icon.png', w: 180, h: 180, html: square(180, STONE, PINE, 0.62) },
  { file: 'icons/mail-mark.png', w: 96, h: 96, transparent: true, html: `<body style="margin:0;width:96px;height:96px;display:grid;place-items:center">${mark(PINE, 88)}</body>` },
  { file: 'icons/mail-mark-dark.png', w: 96, h: 96, transparent: true, html: `<body style="margin:0;width:96px;height:96px;display:grid;place-items:center">${mark(MARK_ON_DARK_MAIL, 88)}</body>` },
  {
    file: 'og.png', w: 1200, h: 630,
    html: `<body style="margin:0;width:1200px;height:630px;background:${NIGHT};display:flex;align-items:center;gap:96px;padding:0 150px;box-sizing:border-box">
      ${mark(MINT, 300)}
      <div><div style="font:400 104px/1.05 Literata,Georgia,serif;color:${INK_ON_NIGHT};letter-spacing:-0.015em">Spine Vault</div>
      <div style="margin-top:28px;font:400 36px/1.35 Inter,sans-serif;color:rgba(233,240,236,0.66);max-width:640px">All your medical records, in one place only you can open.</div></div></body>`,
  },
];

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-brand-'));
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
try {
  for (const img of images) {
    const page = await browser.newPage();
    await page.setViewport({ width: img.w, height: img.h, deviceScaleFactor: 1 });
    // From a file, not set inline: a page with no address of its own may not read the font files.
    const file = path.join(scratch, `${path.basename(img.file)}.html`);
    fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>${fonts}</style>${img.html}`);
    await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(root, 'public', img.file), omitBackground: !!img.transparent });
    await page.close();
    console.log('wrote', img.file);
  }
} finally { await browser.close(); fs.rmSync(scratch, { recursive: true, force: true }); }
fs.accessSync(path.join(root, 'public/og.png'));
