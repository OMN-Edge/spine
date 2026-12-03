// Screenshots of the Sort automatically line (web/src/components/AutoRegroup.tsx; its suggestion is check:sort's), the spinner over an erase and the upgrade dialog, in each state they have, with invented answers in place of the core's:
// no vault, no account, no model. `npm run screens:grouping -- <outdir>` in web/ (needs Google Chrome). The default <outdir> is .workspace/ux/<today>/grouping.
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import puppeteer from 'puppeteer-core';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(process.argv[2] ?? path.join(root, '.workspace', 'ux', new Date().toISOString().slice(0, 10), 'grouping'));
fs.mkdirSync(out, { recursive: true });
const stub = path.join(import.meta.dirname, 'grouping-card/stub-client.ts');
const server = await createServer({
  root: path.join(root, 'web'), logLevel: 'warn', server: { port: 5900 + Math.floor(Math.random() * 90), host: '127.0.0.1' },
  plugins: [{ name: 'harness-client', enforce: 'pre', resolveId(id, importer) { if (id === '../core/client' && importer?.endsWith('DeviceImg.tsx')) return stub; return null; } }],
});
await server.listen();
const base = server.resolvedUrls.local[0].replace(/\/$/, '');
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: (process.env.CHROME_FLAGS ?? '').split(/\s+/).filter(Boolean), defaultViewport: null });
const wait = ms => new Promise(r => setTimeout(r, ms));
const errors = [];
try {
  const shots = [
    ['idle', 'mode=idle', null], ['locked', 'mode=locked', null], ['running', 'mode=running', 'Sort automatically'], ['empty', 'mode=empty', 'Sort automatically'], ['failed', 'mode=failed', 'Sort automatically'], ['erasing', 'mode=working', null], ['erasing-ro', 'mode=working&lang=ro', null], ['upgrade', 'mode=upgrade', null], ['upgrade-ro', 'mode=upgrade&lang=ro', null], ['upgrade-free', 'mode=upgrade-free', null], ['upgrade-member', 'mode=upgrade-member', null],
  ];
  for (const vp of [{ tag: 'd', width: 900, height: 700, deviceScaleFactor: 1 }, { tag: 'm', width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }]) {
    for (const [name, query, button, extra] of shots) {
      const p = await browser.newPage();
      await p.setViewport(vp);
      p.on('pageerror', e => errors.push(`${name}: ${e.message}`));
      p.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push(`${name}: ${m.text().slice(0, 200)}`); });
      await p.goto(`${base}/browser-check/grouping-card/index.html?${query}`, { waitUntil: 'networkidle0' });
      if (name.startsWith('upgrade')) await wait(1500);
      if (button) {
        await p.evaluate(l => [...document.querySelectorAll('button')].find(b => b.innerText.trim().startsWith(l))?.click(), button);
        await wait(3500);
      }
      if (extra === 'leave') { await p.evaluate(() => document.querySelector('button[aria-label^="Leave this page"]')?.click()); await wait(300); }
      const file = `grouping-${vp.tag}-${name}.png`;
      await p.screenshot({ path: path.join(out, file), fullPage: true });
      console.log('shot', file);
      await p.close();
    }
  }
} finally {
  console.log(`errors: ${errors.length}`, errors.slice(0, 5));
  await browser.close(); await server.close(); process.exit(0);
}
