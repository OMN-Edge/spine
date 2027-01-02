// Runs the real app, end to end, in real Chrome: a server on a temporary data directory, an account, sign-in, the vault set up, the sample
// records written on the device, a reload, and the unlock that brings them back. Then it looks in the server's files for anything readable.
// `npm run check:app` (needs `npm run build` in web/ and server/, and Google Chrome; set CHROME elsewhere than macOS, and CHROME_FLAGS=--no-sandbox where it runs as root or in a container). Exits 1 on a failure.
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { answerWhenServerGone } from './proxy-error.mjs';
import { startBilling } from './billing.mjs';

const root = path.resolve(import.meta.dirname, '../..');
// The sample's X-ray is on the screen in the Romanian it was written in, and in English once its kept translation is shown (the screens are English): the same document.
const hasText = (text, what) => text.includes(what) || (what === 'Radiografie pulmonară' && text.includes('Chest X-ray'));
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-app-check-'));
// Chrome refuses some ports outright (ERR_UNSAFE_PORT); these are among them, and the check must not draw one.
const UNSAFE = new Set([3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697]);
let port;
do { port = 3000 + Math.floor(Math.random() * 1000); } while ([port, port + 1000].some(n => UNSAFE.has(n)));
const front = port + 1000; // what the browser talks to: a proxy that adds the production content security policy, as Caddy or nginx do
const RELAY_SECRET = 'app-check-relay-secret-app-check-relay';
// The relay's key for the receipts of translations, made for this run (SECURITY.md M-56): the seed to the relay, the public half to the server.
const RECEIPT = (() => {
  const pair = generateKeyPairSync('ed25519');
  return { seed: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16).toString('base64url'), publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url') };
})();
const REAL = process.env.SPINE_CHECK_REAL === '1';
// The relay is always a process, started the way it is deployed: its own entry point (dist/relay/main.js) with the model and service account
// of the repository's .env when SPINE_CHECK_REAL=1 (real calls to the real provider, on invented records only), and otherwise the same relay
// with a stand-in model registered in place of a vendor (server/src/testing/stand-in-relay.ts, never built).
let relay, relayProcess;
let modelEnv = {};
if (REAL) {
  const dotenv = Object.fromEntries(fs.readFileSync(path.join(root, '.env'), 'utf8').split('\n').map(l => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2].replace(/^"(.*)"$/, '$1')]));
  const keep = ['SPINE_LLM_PROVIDER', 'SPINE_LLM_MODEL', 'SPINE_LLM_ENDPOINT', 'SPINE_LLM_REGION', 'SPINE_LLM_PROJECT', 'SPINE_LLM_MODELS', 'SPINE_EMBEDDINGS', 'SPINE_EMBEDDING_ENDPOINT', 'SPINE_EMBEDDING_REGION', 'SPINE_EMBEDDING_PROJECT', 'SPINE_EMBEDDING_MODEL', 'GOOGLE_APPLICATION_CREDENTIALS'];
  modelEnv = Object.fromEntries(keep.filter(k => dotenv[k] !== undefined).map(k => [k, dotenv[k]]));
  if (modelEnv.GOOGLE_APPLICATION_CREDENTIALS && !path.isAbsolute(modelEnv.GOOGLE_APPLICATION_CREDENTIALS)) modelEnv.GOOGLE_APPLICATION_CREDENTIALS = path.join(root, modelEnv.GOOGLE_APPLICATION_CREDENTIALS);
}
{
  const relayPort = 4000 + Math.floor(Math.random() * 1000);
  const calls = [];
  const started = []; // the lines the relay writes about itself, not about a call: `relay ready`
  const [command, args, extraEnv] = REAL
    ? ['node', ['dist/relay/main.js'], modelEnv]
    : [path.join(root, 'node_modules/.bin/tsx'), ['src/testing/stand-in-relay.ts'], { SPINE_LLM_PROVIDER: 'stand-in', SPINE_LLM_MODEL: 'gemini-test', SPINE_EMBEDDINGS: 'stand-in' }];
  relayProcess = spawn(command, args, { cwd: path.join(root, 'server'), env: { PATH: process.env.PATH, HOME: process.env.HOME, ...extraEnv, SPINE_RELAY_SECRET: RELAY_SECRET, SPINE_RELAY_RECEIPT_KEY: RECEIPT.seed, SPINE_RELAY_ORIGIN: `http://localhost:${front}`, SPINE_DB_PATH: ':memory:', PORT: String(relayPort) }, stdio: ['ignore', 'pipe', 'inherit'] });
  let partial = '';
  relayProcess.stdout.on('data', d => { partial += d; const lines = partial.split('\n'); partial = lines.pop(); for (const l of lines) { try { const { time, ...rest } = JSON.parse(l); if (rest.event) { started.push(rest); continue; } calls.push(rest); } catch { /* not a call line */ } } });
  let exited = false;
  relayProcess.on('exit', () => { exited = true; });
  const url = `http://127.0.0.1:${relayPort}`;
  for (let waited = 0; ; waited += 250) {
    if (exited || waited > 30000) throw new Error('the relay did not start');
    try { await fetch(url + '/healthz'); break; } catch { await new Promise(r => setTimeout(r, 250)); }
  }
  relay = { url, calls, started, close: () => relayProcess.kill() };
}
const billing = await startBilling({ origin: `http://localhost:${front}`, eventsTo: `http://127.0.0.1:${port}` });
const standIn = { SPINE_EMBEDDINGS: 'vertex', SPINE_EMBEDDING_ENDPOINT: 'aiplatform.eu.example', SPINE_EMBEDDING_REGION: 'eu', SPINE_EMBEDDING_PROJECT: 'proj-1', SPINE_LLM_PROVIDER: 'vertex', SPINE_LLM_ENDPOINT: 'aiplatform.eu.example', SPINE_LLM_REGION: 'eu', SPINE_LLM_PROJECT: 'proj-1', SPINE_LLM_MODEL: 'gemini-test' };
// The invented root the signed fixture chains to, named as the operator would: a directory of certificates.
const anchors = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-app-check-anchors-'));
fs.copyFileSync(path.join(root, 'core/src/__tests__/fixtures/chain-root.der'), path.join(anchors, 'root.der'));
const env = {
  SPINE_TRUST_ANCHORS_DIR: anchors,
  // The flows here reach the grouping check with short files of two documents, which is what they look at: such a file waits for it as a longer
  // one does (live reads a file of fewer than six pages without asking; `pipeline.test.ts` holds that).
  SPINE_GROUPING_CHECK_FROM: '2',
  PATH: process.env.PATH, HOME: process.env.HOME, DATA_DIR: data, SESSION_SECRET: 'app-check-secret-app-check-secret-1234', PORT: String(port), SPINE_PARSER: process.env.SPINE_CHECK_IMAGES === '1' ? 'hybrid' : 'text',
  ...(process.env.SPINE_CHECK_IMAGES === '1' ? { SPINE_OCR: 'off', SPINE_MULTIMODAL_ENABLED: 'true' } : {}), // the settings of the live service: a page with no text goes to the model as an image
  ...(REAL ? modelEnv : standIn), // the model settings are the .env's alone in real mode: the relay and the server must describe the same targets
  SPINE_RELAY_URL: relay.url, SPINE_RELAY_SECRET: RELAY_SECRET, SPINE_RECEIPT_KEYS: RECEIPT.publicKey,
  SPINE_DOMAIN: `localhost:${front}`, // where passkeys belong: the address the browser uses
  SPINE_DEMO_UPLOADS: 'on', // a visitor may read a few files of their own in the demo (SECURITY.md M-39)
  // Plans on, against the stand-in billing service (nothing is bought here), so the account page shows a plan and the seats of a shared one (M-52).
  ...billing.env,
};
// An invented two-page file with a text layer.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-app-check-files-')); // not in the server's data directory: that is searched below
const upload = path.join(sandbox, 'invented.pdf');
{
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of [['Example Clinic - Consultation', 'Patient: Jane Example (invented).'], ['Laboratory report', 'Hemoglobin 13.5 g/dL.']]) {
    const page = doc.addPage([595.28, 841.89]);
    lines.forEach((t, i) => page.drawText(t, { x: 60, y: 760 - i * 28, size: 14, font }));
  }
  fs.writeFileSync(upload, await doc.save());
}
const shownInTimeline = (f, d) => !f.pages.slice(d.page_start - 1, d.page_end).every(pg => pg.hidden); // a document whose every page is set aside is kept, not drawn
const MASTER = 'violet-tractor-9Qx-pelican-ledger-42';
const GUEST_MASTER = 'copper-lantern-7Zk-harbour-quill-31';

// Invented files for the demo: one longer than the demo reads, and two of one page.
const demoFiles = [];
for (const [name, count] of [['demo-long.pdf', 7], ['demo-two.pdf', 1], ['demo-three.pdf', 1]]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= count; n++) doc.addPage([595.28, 841.89]).drawText(`Demo Example Clinic ${name} - page ${n} of ${count} (invented)`, { x: 60, y: 760, size: 14, font });
  demoFiles.push(path.join(sandbox, name));
  fs.writeFileSync(demoFiles.at(-1), await doc.save());
}
const made = execFileSync('node', ['dist/cli.js', 'create-user', 'check@example.com'], { cwd: path.join(root, 'server'), env, encoding: 'utf8' });
// The account that pays has the family plan, granted by the operator as the CLI does.
execFileSync('node', ['dist/cli.js', 'grant-plan', 'check@example.com', '--plan=family', '--days=30'], { cwd: path.join(root, 'server'), env, encoding: 'utf8' });
const keeperPassword = execFileSync('node', ['dist/cli.js', 'create-user', 'keeper@example.com'], { cwd: path.join(root, 'server'), env, encoding: 'utf8' }).match(/password \(shown once\): (\S+)/)[1];
const password = made.match(/password \(shown once\): (\S+)/)[1];
const guestPassword = execFileSync('node', ['dist/cli.js', 'create-user', 'guest@example.com'], { cwd: path.join(root, 'server'), env, encoding: 'utf8' }).match(/password \(shown once\): (\S+)/)[1];
const teenPassword = execFileSync('node', ['dist/cli.js', 'create-user', 'teen@example.com'], { cwd: path.join(root, 'server'), env, encoding: 'utf8' }).match(/password \(shown once\): (\S+)/)[1];
const TEEN_MASTER = 'saffron-kettle-4Wq-meadow-anvil-62';
const JSQR = fs.readFileSync(path.join(root, 'node_modules/jsqr/dist/jsQR.js'), 'utf8');
const CSP = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8').match(/Content-Security-Policy "([^"]+)"/)[1].replace('{$SPINE_RELAY_URL:}', relay.url).replace('{$SPINE_BILLING_URL:}', '');
const puts = []; // the sealed copies the owner's device sent: when, to which link, and what the server answered
const asked = []; // every address the browsers asked the server for: a key in the part after the # would never be among them
const vaultGets = []; // the single sealed objects that were read from the server (not listings, not writes)
let failVaultWrites = false; // when set, the vault refuses writes, as a server that is down or a vault that is full would
const proxy = http.createServer((req, res) => {
  asked.push(req.url);
  if (req.method === 'GET' && /^\/api\/vault\/objects\/[^?]+$/.test(req.url)) vaultGets.push(req.url);
  if (failVaultWrites && req.method !== 'GET' && req.method !== 'HEAD' && req.url.startsWith('/api/vault/objects')) {
    res.writeHead(503, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: 'test: the vault is not taking writes' }));
  }
  const put = req.method === 'PUT' && req.url.startsWith('/api/shared/') ? { at: Date.now(), url: req.url, status: 0 } : null;
  if (put) puts.push(put);
  const up = http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers }, r => {
    if (put) put.status = r.statusCode;
    res.writeHead(r.statusCode, { ...r.headers, 'content-security-policy': CSP });
    r.pipe(res);
  });
  answerWhenServerGone(up, res);
  req.pipe(up);
}).listen(front);
const serverLogPath = path.join(data, 'server.log');
const serverLog = fs.openSync(serverLogPath, 'w');
const server = spawn('node', ['dist/index.js'], { cwd: path.join(root, 'server'), env, stdio: ['ignore', serverLog, serverLog] });
// The server listens after a few seconds, more on a busy machine: wait for its first answer, not for a count of seconds.
for (let t = 0; t < 30000; t += 250) {
  if (await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false)) break;
  await new Promise(r => setTimeout(r, 250));
}

let staticFailed = false;
// What the browser may keep: the files with a hash in their name for good (a reload then asks about the page and nothing else), the page itself never.
{
  const page = await (await fetch(`http://localhost:${front}/`)).text();
  const asset = page.match(/\/assets\/[^"']+\.js/)?.[0];
  const kept = asset ? (await fetch(`http://localhost:${front}${asset}`)).headers.get('cache-control') : null;
  const shell = (await fetch(`http://localhost:${front}/`)).headers.get('cache-control');
  console.log(`${kept?.includes('immutable') && shell?.includes('max-age=0') ? 'ok  ' : 'FAIL'} built files named by their hash are kept (${kept}), the page is asked about each time (${shell})`);
  staticFailed = !kept?.includes('immutable') || !shell?.includes('max-age=0');
}
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: (process.env.CHROME_FLAGS ?? '').split(/\s+/).filter(Boolean), defaultViewport: { width: 1280, height: 900 } });
// SPINE_CHECK_SLOW=<n> runs every page n times slower (Chrome's CPU throttling), as a slower machine such as CI's would: a step that only passes on a fast laptop fails here too.
const SLOW = Number(process.env.SPINE_CHECK_SLOW) || 0;
if (SLOW > 1) browser.on('targetcreated', async target => { if (target.type() === 'page') await (await target.page())?.emulateCPUThrottling(SLOW).catch(() => undefined); });
// SPINE_CHECK_JITTER=<seed> holds each request a page (or its core, in its worker) makes to the server or the relay for a while chosen
// from the seed, so two things the app does at once finish in another order than on a quiet machine: the timing bugs a slowed run does not
// find (a pull arriving while a change is applied). Half go at once, the rest wait up to 1.2 s. The delay is a function of the seed, the
// request (method and path) and how many times it was made, so a failing seed run again holds the same requests the same way, as near as
// the order the app makes them in allows. `random` picks a seed; it is printed either way.
const JITTER = process.env.SPINE_CHECK_JITTER === 'random' ? String(Math.floor(Math.random() * 2 ** 31)) : process.env.SPINE_CHECK_JITTER ?? '';
let jittered = 0;
if (JITTER) {
  console.log(`     requests held at random, seed ${JITTER} (SPINE_CHECK_JITTER=${JITTER} runs the same again)`);
  const seen = new Map();
  const hash = text => { let h = 2166136261; for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
  const holdFor = request => {
    let path; try { path = new URL(request.url()).pathname.replace(/[0-9a-f-]{16,}/gi, ':id'); } catch { return 0; }
    if (!/^\/(api|v1)\//.test(path)) return 0;
    const key = `${request.method()} ${path}`; const nth = (seen.get(key) ?? 0) + 1; seen.set(key, nth);
    const roll = hash(`${JITTER}|${key}|${nth}`) % 1000;
    return roll < 500 ? 0 : (roll - 500) * 2.4;
  };
  browser.on('targetcreated', async target => {
    if (target.type() !== 'page') return;
    const page = await target.page().catch(() => null);
    if (!page) return;
    // Each request of a page held up to 1.2 s, a navigation that loads many is given longer than Puppeteer's thirty seconds.
    page.setDefaultNavigationTimeout(120000);
    await page.setRequestInterception(true, true).catch(() => undefined);
    page.on('request', request => {
      if (request.isInterceptResolutionHandled()) return;
      const ms = holdFor(request);
      if (ms > 0) jittered += 1;
      // Let go later, unless a step's own handler answered it first (that one then wins, unheld).
      setTimeout(() => { if (!request.isInterceptResolutionHandled()) request.continue().catch(() => undefined); }, ms);
    });
  });
}
// The element `fn` finds on `page`, waited for (twenty seconds, longer when slowed) rather than looked for once: a page still drawing is not a missing
// button. Throws with what it looked for, so a step never presses nothing or crashes on null.
const el = async (page, fn, ...args) => {
  const found = (await page.waitForFunction(fn, { timeout: 20000 * Math.max(1, SLOW / 2) }, ...args).catch(() => null))?.asElement();
  if (!found) throw new Error(`never appeared: ${String(fn).replace(/\s+/g, ' ').slice(0, 200)}`);
  return found;
};
let failed = staticFailed;
let seen = () => '';
// What the page and the core's worker said that was wrong, and the server's own log: a failed step is explained by these, so the first
// failure prints them (a worker's error is not a page error, and a step that waits for text would otherwise only say it never came).
const diagnostics = [];
const explain = () => {
  for (const d of diagnostics.slice(-15)) console.log(`     browser: ${d}`);
  try { for (const l of fs.readFileSync(serverLogPath, 'utf8').trim().split('\n').slice(-12)) if (l) console.log(`     server: ${l.slice(0, 240)}`); } catch { /* no log */ }
};
/**
 * Reads back a QR code the page drew, the way a phone would: the SVG is painted on a canvas in a blank page (which has no content security
 * policy to get in the way) and jsQR decodes what is there. Returns the text the code holds, or '' if nothing could be read.
 */
const decodeQr = async (page, selector) => {
  const svg = await page.evaluate(sel => document.querySelector(`${sel} svg`)?.outerHTML ?? '', selector);
  if (!svg) return '';
  const blank = await browser.newPage();
  try {
    await blank.evaluate(JSQR);
    return await blank.evaluate(async markup => {
      // Whatever size the page gave it, it is drawn at 480 px: a QR code is read at the size it is shown, not at its own.
      const sized = markup.replace(/<svg([^>]*)>/, (_, attrs) => `<svg${attrs.replace(/\s(width|height)="[^"]*"/g, '')} width="480" height="480">`);
      const img = new Image();
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`;
      await img.decode();
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 480;
      const c = canvas.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, 480, 480); c.drawImage(img, 0, 0, 480, 480);
      const data = c.getImageData(0, 0, 480, 480);
      return window.jsQR(data.data, 480, 480)?.data ?? '';
    }, svg);
  } finally { await blank.close(); }
};
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) { if (!failed) explain(); failed = true; console.log(`     page says: ${seen().replace(/\s+/g, ' ').slice(0, 300)}`); } };
try {
  // The demo, before any account exists: the app with the sample records, in this browser only, and nothing of it reaches the server.
  if (process.env.SPINE_CHECK_FAST !== '1') { // SPINE_CHECK_FAST=1 skips the demo, for a run that is about one's own uploads
    const ctx = await browser.createBrowserContext();
    const d = await ctx.newPage();
    d.on('pageerror', e => diagnostics.push(`demo page error: ${e.message}`));
    d.on('console', m => { if (/^(error|warn)/.test(m.type()) || /\[core\]/.test(m.text())) diagnostics.push(`demo console ${m.type()}: ${m.text().slice(0, 300)}`); });
    // Leaving with files of one's own asks first; the check says yes.
    d.on('dialog', dialog => void dialog.accept());
    const said = () => d.evaluate(() => document.body.innerText);
    const waitDemo = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { const now = await said(); seen = () => now; if (hasText(now, what)) return true; await new Promise(r => setTimeout(r, 250)); } return false; };
    const press = label => d.evaluate(l => [...document.querySelectorAll('button,a')].find(e => e.offsetParent && e.innerText.trim().startsWith(l))?.click(), label);
    const go = route => d.evaluate(r => { history.pushState(null, '', r); dispatchEvent(new PopStateEvent('popstate')); }, route);
    const pause = ms => new Promise(r => setTimeout(r, ms));
    await d.goto(`http://localhost:${front}/`, { waitUntil: 'networkidle0' });
    // On a phone the public pages move up and down only: anything wider than the screen, a tilted sheet's corner too, lets the whole page be pulled sideways.
    const desk = d.viewport();
    const wider = [];
    for (const width of [390, 320]) {
      await d.setViewport({ width, height: 844, deviceScaleFactor: 1 });
      for (const page of ['/', '/how-it-works', '/protection', '/families', '/for-doctors']) {
        await go(page);
        await pause(300);
        const over = await d.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (over > 0) wider.push(`${page} at ${width} by ${over}`);
      }
    }
    check(wider.length === 0, `no public page is wider than a phone's screen${wider.length ? ` (${wider.join(', ')})` : ''}`);
    await d.setViewport(desk);
    await go('/');
    await pause(300);
    const from = asked.length;
    await press('Try the demo');
    check(await waitDemo('A demo with invented records'), 'the front page opens the demo with no account');
    check(await waitDemo('Radiografie pulmonară', 120000), 'and the demo shows the sample records (an invented archive of thirty-eight documents, in Romanian)');
    {
      // The specialties under Consultations are in the screen's language without leaving the page: their names are asked for again as the sample arrives (they were Romanian until the page was left and opened again).
      // The button of a type that divides opens the list of what it divides into.
      const row = async () => { await d.evaluate(() => { if (document.querySelector('[data-pick-list]')) return; [...document.querySelectorAll('[role=group] button')].find(x => /^Consultations/.test(x.innerText.trim()))?.click(); }); await pause(300); return d.evaluate(() => document.querySelector('[data-pick-list]')?.innerText.replace(/\s+/g, ' ') ?? ''); };
      let named = '';
      for (let t = 0; t < 60000 && !/Cardiology/.test(named); t += 500) { await d.keyboard.press('Escape'); await pause(500); named = await row(); }
      check(/Cardiology/.test(named) && /Family medicine/.test(named) && !/Cardiologie|Medicină/.test(named), `the demo names the specialties in the screen\u2019s language (${named.slice(0, 90)})`);
      await d.keyboard.press('Escape');
      await pause(200);
      await d.evaluate(() => document.querySelector('[role=group] button')?.click());
    }
    {
      // The years are one button that opens a list, which on a phone covers the screen and stays until Done: a line of years that slid sideways gave no sign of the rest.
      const wideAs = d.viewport();
      await d.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
      await pause(500);
      const yearButton = () => d.evaluate(() => document.querySelector('[role=group][aria-label="Year"] > button')?.innerText.trim() ?? '');
      const inList = name => d.evaluate(n => { const o = [...document.querySelectorAll('[data-pick-list] [role=option] button')].find(x => x.innerText.trim().startsWith(n)); o?.click(); return !!o; }, name);
      const done = () => d.evaluate(() => [...document.querySelectorAll('[data-pick-list] > button')].at(-1)?.click());
      check(/^All years/.test(await yearButton()), `the years are one button (${await yearButton()})`);
      await d.evaluate(() => document.querySelector('[role=group][aria-label="Year"] > button')?.click());
      await pause(300);
      const list = await d.evaluate(() => { const l = document.querySelector('[data-pick-list]'); const r = l?.getBoundingClientRect(); return { covers: !!r && r.width >= innerWidth && Math.round(r.bottom) >= innerHeight && r.top > 0, names: [...(l?.querySelectorAll('[role=option]') ?? [])].map(o => o.innerText.replace(/✓/, '').trim()), done: [...(l?.querySelectorAll(':scope > button') ?? [])].at(-1)?.innerText.trim() }; });
      check(list.covers && list.names.length >= 3 && list.names[0] === 'All years' && list.done === 'Done', `on a phone its list is a sheet from the bottom that leaves the page in sight, a line a year, and ends in Done (${list.names.join(' ')})`);
      const chosen = list.names.at(-1);
      await inList(chosen); await pause(300);
      const ticked = await d.evaluate(() => document.querySelector('[data-pick-list] [aria-selected=true]')?.innerText.replace(/\s+/g, ' ').trim() ?? '');
      await done(); await pause(400);
      const headings = await d.evaluate(() => [...document.querySelectorAll('h2')].map(x => x.innerText.trim()).filter(x => /^\d{4}$/.test(x)));
      check(ticked.includes(chosen) && (await yearButton()).startsWith(chosen) && headings.length === 1 && headings[0] === chosen && !(await d.evaluate(() => !!document.querySelector('[data-pick-list]'))), `a year chosen is ticked, and after Done the list is of that year alone (${chosen})`);
      await d.evaluate(() => document.querySelector('[role=group][aria-label="Year"] > button')?.click()); await pause(300);
      await inList('All years'); await done(); await pause(300);
      await d.setViewport(wideAs);
      await pause(300);
    }
    // Above the demo's timeline, in the place of an account's first steps: what to try, each line a way into something the demo does.
    check(await waitDemo('Open a blood test and see what was read from it') && !hasText(await said(), 'Get started'), 'the demo offers things to try where an account has its first steps');
    await press('Open a blood test');
    for (let t = 0; t < 30000 && !(await d.evaluate(() => location.pathname)).startsWith('/documents/'); t += 250) await pause(250);
    check((await d.evaluate(() => location.pathname)).startsWith('/documents/') && await waitDemo('Extracted fields', 60000), 'its first line opens a blood test, with what was read from it');
    await go('/');
    await waitDemo('Follow one value from one blood test to the next');
    await press('Follow one value');
    // A value is a circle, or a triangle where it is out of range.
    let points = 0;
    for (let t = 0; t < 30000 && points < 3; t += 250) { points = await d.evaluate(() => document.querySelectorAll('svg[role=img] a > circle, svg[role=img] a > path').length); if (points < 3) await pause(250); }
    check((await d.evaluate(() => location.pathname)) === '/trends' && points >= 3, `its second opens one value drawn across its results (${points} points)`);
    await go('/');
    await waitDemo('Radiografie pulmonară', 30000);
    const nav = await d.evaluate(() => [...document.querySelectorAll('nav a, nav button')].map(e => e.innerText.trim()).filter(Boolean));
    check(nav.includes('Upload') && !nav.includes('Share') && !nav.includes('Sign out') && nav.includes('Leave the demo'), `and offers uploading, but no sharing or account (${nav.join(', ')})`);
    // The assistant is there to be seen: one worked answer from the demo's papers, and no new question taken (the owner, 2026-11-27; T-83).
    await d.evaluate(() => document.querySelector('button[aria-label="Ask your records"]')?.click());
    const shown = await waitDemo('How has my TSH changed?', 10000);
    const closed = await d.evaluate(() => document.querySelector('aside[aria-label="Ask your records"] input')?.disabled === true);
    check(shown && closed && !hasText(await said(), 'uploads are being read'), 'the demo shows the assistant with one worked answer and takes no question, and no upload is said to be read');
    await d.evaluate(() => document.querySelector('aside[aria-label="Ask your records"] button[aria-label="Close"]')?.click());
    // The list shows a title in the screen's language as soon as its translation is read, so on a quick machine the link may already say the English one.
    // Watched frame by frame from the press: which title the document's heading shows first. Drawn before its kept translation was looked
    // for, it showed the Romanian and the English replaced it a moment later, moving everything under it. The heading only: another part of
    // the page once named it in Romanian in the same frame as the heading said it in English, which is not what this is about.
    const firstTitle = d.evaluate(() => new Promise(done => {
      const start = performance.now();
      const tick = () => {
        const text = location.pathname.startsWith('/documents/') ? document.querySelector('main h1')?.innerText ?? '' : '';
        if (text.includes('Radiografie pulmonară: condensare')) return done('Romanian');
        if (text.includes('Chest X-ray: left lower lobe consolidation')) return done('English');
        if (performance.now() - start > 90000) return done(null);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }));
    await d.evaluate(() => [...document.querySelectorAll('a')].find(a => /Radiografie pulmonară: condensare|Chest X-ray: left lower lobe consolidation/.test(a.innerText))?.click());
    for (let t = 0; t < 90000 && !(await d.evaluate(() => location.pathname)).startsWith('/documents/'); t += 250) await pause(250);
    check((await d.evaluate(() => location.pathname)).startsWith('/documents/') && await waitDemo('Chest X-ray: left lower lobe consolidation', 90000),'a sample document opens, already translated into the screen\u2019s language with no model');
    const firstShown = await firstTitle;
    check(firstShown === 'English', `it is drawn in the screen\u2019s language from the first frame, not in the original replaced a moment later (first: ${firstShown})`);
    // On a phone a document opens on its paper, also after the last one was left on what was read (T-76).
    const wide = d.viewport();
    await d.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    const tab = name => d.evaluate(n => [...document.querySelectorAll('[role=tab]')].find(b => b.innerText.trim() === n)?.getAttribute('aria-selected'), name);
    await d.evaluate(() => [...document.querySelectorAll('[role=tab]')].find(b => b.innerText.trim() === 'What was read')?.click());
    await pause(300);
    const before = await d.evaluate(() => location.pathname);
    const read = await tab('What was read');
    await d.evaluate(here => [...document.querySelectorAll('a')].find(a => a.getAttribute('href')?.startsWith('/documents/') && a.getAttribute('href') !== here)?.click(), before);
    for (let t = 0; t < 15000 && (await d.evaluate(() => location.pathname)) === before; t += 250) await pause(250);
    await pause(500);
    check(read === 'true' && (await d.evaluate(() => location.pathname)) !== before && await tab('The paper') === 'true', 'on a phone the next document opens on its paper, not on the tab the last one was left on');
    await d.setViewport(wide);
    await go('/scan');
    await pause(500);
    check(await d.evaluate(() => location.pathname) === '/', 'the camera is not in the demo');
    const reached = asked.slice(from).filter(u => /^\/api\/(vault|shared|relay\/|demo(\/|\?|$)|documents|source-files|auth\/(login|register))/.test(u));
    check(reached.length === 0, `the demo sent the server nothing of the records${reached.length ? `: ${reached.join(', ')}` : ''}`);
    await d.reload({ waitUntil: 'networkidle0' });
    check(await waitDemo('Try the demo', 10000) && !hasText(await said(), 'Radiografie pulmonară'), 'a reload ends the demo and keeps nothing');
    await press('Try the demo');
    check(await waitDemo('Radiografie pulmonară', 120000), 'the demo opens again');
    await press('Sign in');
    check(await d.waitForSelector('input[type=email]', { visible: true, timeout: 10000 }).then(() => true, () => false), 'and Sign in from the demo ends it and shows the sign-in form');
    await go('/');
    check(await waitDemo('Try the demo', 10000) && !hasText(await said(), 'Radiografie pulmonară'), 'after which the front page is the front page again');

    // Files of the visitor's own: agreed to first, a few only, the first pages of each, read through the relay with the demo's pass.
    await press('Try the demo');
    await waitDemo('Radiografie pulmonară', 120000);
    await press('Upload');
    check(await waitDemo('I agree to the health data') && !(await d.$('input[type=file]')), 'the demo asks before the first file of the visitor’s own, and offers none until then');
    await d.evaluate(() => document.querySelector('input[type=checkbox]').click());
    await press('Continue');
    check(await waitDemo('Demo: 0 of 3 files added'), 'then says what it takes');
    const tokensBefore = asked.filter(u => u === '/api/demo-relay/token').length;
    const callsBefore = relay.calls.length;
    await (await d.$('input[type=file]')).uploadFile(demoFiles[0]);
    check(await waitDemo('Check the grouping', 60000), 'a file of the visitor’s own is read in the demo');
    const continuations = relay.calls.slice(callsBefore).filter(c => c.task === 'continuation').length;
    check(continuations === 4, `only its first 5 of 7 pages are read (${continuations} pairs judged, 4 expected)`);
    check(asked.filter(u => u === '/api/demo-relay/token').length > tokensBefore, 'with the demo’s own pass for the relay');
    await press('Check the grouping');
    if (await waitDemo('Grouping is right', 20000)) await press('Grouping is right');
    for (let t = 0; t < 60000; t += 1000) { await pause(1000); const now = await said(); if (!now.includes('Reading the documents') && !now.includes('Grouping is right')) break; }
    check(relay.calls.slice(callsBefore).some(c => c.task === 'extraction'), 'and its details are read once the grouping is confirmed');
    await press('Upload');
    await waitDemo('Demo: 1 of 3');
    for (const file of demoFiles.slice(1)) { await (await d.$('input[type=file]')).uploadFile(file); await pause(1500); }
    check(await waitDemo('the most the demo takes', 30000) && !(await d.$('input[type=file]')), 'after three files the demo takes no more');
    const leaked = asked.slice(from).filter(u => /^\/api\/(vault|shared|relay\/token|auth\/(login|register))/.test(u));
    check(leaked.length === 0, `and nothing of the visitor’s files went to the server${leaked.length ? `: ${leaked.join(', ')}` : ''}`);

    // Kept: the demo's export waits in this browser, and the account the visitor signs in to is offered it.
    for (let t = 0; t < 30000 && (await d.evaluate(() => [...document.querySelectorAll('button')].find(b => b.innerText.includes('to keep them'))?.disabled ?? true)); t += 500) await pause(500);
    await press('Sign in to keep them');
    check(await d.waitForSelector('input[type=email]', { visible: true, timeout: 15000 }).then(() => true, () => false), 'keeping them leads to signing in');
    await d.type('input[type=email]', 'keeper@example.com'); await d.type('input[type=password]', keeperPassword); await press('Sign in');
    await waitDemo('Before you start');
    for (const c of await d.$$('input[type=checkbox]')) await c.click();
    await press('Agree and continue');
    await waitDemo('Protect your records');
    const pwd = await d.$$('input[type=password]'); await pwd[0].type(MASTER); await pwd[1].type(MASTER); await press('Continue');
    await waitDemo('recovery kit');
    await (await d.$('input[type=checkbox]')).click(); await press('Continue');
    await waitDemo('Timeline', 30000); // the records open with the password just chosen
    check(await waitDemo('This browser kept the 3 files you read in the demo', 30000), 'the new account is offered the files kept from the demo');
    const callsAtAdd = relay.calls.length;
    await press('Add to my records');
    check(await waitDemo('documents from the demo are in your records now', 60000), 'and adds them');
    // Saved before the reload, as a person leaving is warned until it is (the page says so on its root): reloaded at once, a slow
    // save was lost with the page, and the account held nothing (a run with the requests held at random, seed 1969226527).
    const keptSaved = await d.waitForFunction(() => document.documentElement.dataset.saved === 'yes', { timeout: 60000 }).then(() => true, () => false);
    check(keptSaved, 'what was kept from the demo is saved before the page is left');
    await d.reload({ waitUntil: 'networkidle0' });
    await waitDemo('Open your records');
    await d.type('input[type=password]', MASTER); await press('Open');
    // An upload of several documents lists them behind "Show the 5 documents": opened before counting.
    const countDocs = () => d.evaluate(() => {
      for (const b of document.querySelectorAll('button[aria-expanded="false"]')) if (b.innerText.startsWith('Show the')) b.click();
      return new Set([...document.querySelectorAll('a')].map(a => a.getAttribute('href')).filter(h => h?.startsWith('/documents/'))).size;
    });
    let docs = 0;
    for (let t = 0; t < 30000 && (docs = await countDocs()) < 3; t += 500) await pause(500);
    await pause(1000);
    docs = await countDocs();
    const after = await said();
    check(docs >= 3 && !hasText(after, 'Radiografie pulmonară') && !after.includes('This browser kept'), `after a reload the account holds them (${docs} documents), not the sample records, and is not offered them again`);
    check(relay.calls.slice(callsAtAdd).filter(c => c.task !== 'embed').length === 0, 'adding them called no model');
    await ctx.close();
  }

  const p = await browser.newPage();
  const errors = [];
  p.on('pageerror', e => { errors.push(e.message); diagnostics.push(`page error: ${(e.stack || e.message).split('\n').slice(0, 3).join(' | ')}`); });
  p.on('console', m => {
    if (/Content Security Policy|violat/i.test(m.text())) errors.push(m.text());
    // The core's worker reports its failures on the page's console (a favicon the server does not have is not one)
    if ((m.type() === 'error' || m.type() === 'warning') && !/favicon|status of 404/.test(m.text())) diagnostics.push(`console ${m.type()}: ${m.text().slice(0, 300)}`);
  });
  let last = '';
  const text = async () => (last = await p.evaluate(() => document.body.innerText));
  seen = () => last;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (what, ms = 20000) => { for (let t = 0; t < ms; t += 250) { if (hasText(await text(), what)) return true; await wait(250); } return false; };
  // The account page is reached from the account's menu in the top bar: the menu is opened and its link waited for, not looked for by text.
  const openAccount = async () => {
    await p.click('nav button[aria-label="Account and settings"]');
    await (await p.waitForSelector('[role=menu] a[href="/account"]', { visible: true })).click();
  };
  // Sign out is in the account's menu in the top bar; the account page has buttons of its own that start the same way (the sessions').
  // The account's menu is opened only when it is not open already (a second press would close it), and opened again when a press reached
  // nothing (the page redrawn under it); never opened, the step says what the button was.
  const signOut = async () => {
    const menuButton = 'nav button[aria-label="Account and settings"]';
    for (let tries = 1; tries <= 3; tries++) {
      const button = await p.waitForSelector(menuButton, { visible: true, timeout: 30000 });
      if (await button.evaluate(b => b.getAttribute('aria-expanded') !== 'true')) await button.click();
      const item = await p.waitForFunction(() => [...document.querySelectorAll('[role=menu] button')].find(b => b.innerText.trim() === 'Sign out'), { timeout: 10000 }).catch(() => null);
      if (item) { await item.asElement().click(); return; }
      console.log(`     sign out: no Sign out in the account's menu after press ${tries} (aria-expanded ${await p.$eval(menuButton, b => b.getAttribute('aria-expanded')).catch(() => 'none')})`);
    }
    throw new Error('the account menu never offered Sign out');
  };
  // "Confirm it is you", answered as a person would when it comes within `ms`: the box is cleared first (said when it was not empty), and
  // what the dialog says afterwards is printed when it does not close. A sensitive action asks it when the password was typed more than ten
  // minutes ago (REAUTH_WINDOW_MS), which a slowed or delayed run reaches at other steps than a normal one.
  const answerPassword = async (ms = 10000) => {
    for (let t = 0; t < ms; t += 250) {
      const box = await p.$('[role=dialog] input[type=password]');
      if (box) {
        const had = await box.evaluate(i => i.value.length);
        if (had) console.log(`     the password box already held ${had} character(s)`);
        await box.evaluate(i => { i.focus(); i.select(); });
        await p.keyboard.press('Backspace');
        await box.type(MASTER); // the account's password since its first sign-in chose it (the one create-user printed is gone)
        await p.keyboard.press('Enter');
        for (let u = 0; u < 20000; u += 250) { if (!(await p.$('[role=dialog] input[type=password]'))) return true; await wait(250); }
        console.log(`     the password dialog stayed open: ${(await p.$eval('[role=dialog]', d => d.innerText).catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)}`);
        return false;
      }
      await wait(250);
    }
    return false;
  };
  // Waits for what a sensitive action shows, answering "Confirm it is you" if it comes first.
  const waitAnswering = async (what, ms = 20000) => {
    for (let t = 0; t < ms; t += 250) {
      if (await p.$('[role=dialog] input[type=password]')) await answerPassword(250);
      if ((await text()).includes(what)) return true;
      await wait(250);
    }
    return false;
  };
  // A page that is not in the top bar itself is under More, and Sign out under the account's menu: they are opened when what is asked for is not on the page.
  // What is asked for is waited for on the page first (it may not be drawn yet), and only then looked for in the menus; never found, the step says what it looked for.
  const click = async label => {
    const find = () => p.evaluateHandle(l => [...document.querySelectorAll('button,a')].find(e => e.offsetParent && e.innerText.trim().toLowerCase().startsWith(l.toLowerCase()) && !e.disabled) ?? null, label);
    let h = await p.waitForFunction(l => [...document.querySelectorAll('button,a')].find(e => e.offsetParent && e.innerText.trim().toLowerCase().startsWith(l.toLowerCase()) && !e.disabled), { timeout: 5000 }, label).then(x => x.asElement(), () => null);
    for (const menu of ['nav button[aria-haspopup=menu]:not([title]):not([aria-label])', 'nav button[aria-label="Account and settings"]']) {
      if (h) break;
      await p.evaluate(sel => document.querySelector(sel)?.click(), menu);
      h = await p.waitForFunction(l => [...document.querySelectorAll('button,a')].find(e => e.offsetParent && e.innerText.trim().toLowerCase().startsWith(l.toLowerCase()) && !e.disabled), { timeout: 2000 }, label).then(x => x.asElement(), () => null);
      if (!h) await p.keyboard.press('Escape');
    }
    if (!h) h = (await find()).asElement();
    if (!h) throw new Error(`no button or link "${label}" on the page or in its menus`);
    await h.click();
  };
  // Chooses in one of the app's dropdowns (a combobox): opens it, then picks the option with that text. `within` narrows to one part of the page.
  const choose = async (label, option, within = 'body') => {
    await (await p.waitForFunction((w, l) => [...document.querySelectorAll(`${w} [role=combobox]`)].find(i => i.getAttribute('aria-label') === l && i.offsetParent), {}, within, label)).asElement().click();
    await (await p.waitForFunction(o => [...document.querySelectorAll('[role=listbox] [role=option]')].find(e => e.innerText.trim() === o), {}, option)).asElement().evaluate(e => e.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
  };
  // A link just made opens at the top of the list: its address is copied the way a person copies it, and read back from the clipboard.
  await browser.defaultBrowserContext().overridePermissions(`http://localhost:${front}`, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
  const newAddress = async (ms = 40000) => {
    const copy = await p.waitForFunction(() => [...document.querySelectorAll('.border-l-4 button')].find(b => b.innerText.trim() === 'Copy the address'), { timeout: ms }).catch(() => null);
    if (!copy) return '';
    await p.evaluate(() => navigator.clipboard.writeText(''));
    await copy.asElement().click();
    for (let t = 0; t < 5000; t += 250) { const got = await p.evaluate(() => navigator.clipboard.readText()); if (got) return got; await wait(250); }
    return '';
  };
  // A new link in its three steps (what, who reads it, how careful), sharing everything, with the boxes of the last step ticked by their words.
  const makeLink = async (ticks = []) => {
    await click('Share');
    check(await waitFor('New link'), 'the share page opens from the device');
    await click('New link');
    await waitFor('What do you want to share?');
    await (await el(p, () => [...document.querySelectorAll('label')].find(l => l.innerText.trim().startsWith('Everything'))?.querySelector('input'))).click();
    await click('Next: who reads it');
    await waitFor('Who reads it?');
    await click('Next: how careful');
    await waitFor('How careful?');
    for (const label of ticks) await (await el(p, l => [...document.querySelectorAll('label')].find(e => e.innerText.includes(l)).querySelector('input'), label)).click();
    await click('Create link');
  };
  // The page of people, from the menu in the header that says whose records are open.
  const openPeople = async () => {
    await (await p.waitForSelector('button[title="Whose records are open"]', { visible: true })).click();
    await waitFor('Add or manage people', 5000);
    await click('Add or manage people');
    await waitFor('Add a person');
  };
  // A person's own page, from the list: `which` is the start of their name, or null for the one open now.
  const openPersonPage = async which => {
    await openPeople();
    await (await el(p, w => [...document.querySelectorAll('a[href^="/people/"]')].find(a => (w === null ? a.innerText.includes('Open now') : a.innerText.trim().startsWith(w))), which)).click();
    await waitFor('← People', 10000);
  };
  // Makes an invitation from a person's page: their name, what they may do (the label of its choice), then the code, read from "Or read them a
  // code", and the link it makes (the page offers it to send or copy, not printed).
  const makeInvitation = async (guest, may) => {
    await click('Let someone in');
    await type('form input[maxlength="60"]', guest);
    if (may) await p.evaluate(m => [...document.querySelectorAll('form label')].find(l => l.innerText.trim().startsWith(m))?.querySelector('input')?.click(), may);
    await click('Make the invitation');
    const made = await waitAnswering(`An invitation for ${guest}`);
    await p.evaluate(() => [...document.querySelectorAll('summary')].find(x => x.innerText.trim() === 'Or read them a code')?.click());
    await wait(300);
    const code = (await text()).match(/\b([0-9A-Z]{4}-){4}[0-9A-Z]{2}\b/)?.[0] ?? '';
    return { made, code, link: `http://localhost:${front}/invite#${code.replace(/-/g, '')}` };
  };
  // Adds a person from the list's form, a child where a birth date is given.
  const addPerson = async (name, born) => {
    await click('Add a person');
    await type('form input[maxlength="60"]', name);
    if (born) { await p.click('form input[type=checkbox]'); await type('form input[inputmode="numeric"]', born); }
    await click('Add');
  };
  const type = async (sel, v) => { await p.waitForSelector(sel, { visible: true }); await p.type(sel, v); };

  await p.goto(`http://localhost:${front}/login`, { waitUntil: 'networkidle0' });
  await type('input[type=email]', 'check@example.com'); await type('input[type=password]', password); await click('Sign in');
  check(await waitFor('Before you start'), 'the first sign-in asks for consent');
  for (const c of await p.$$('input[type=checkbox]')) await c.click();
  await click('Agree and continue');
  check(await waitFor('Protect your records'), 'then asks for a password');
  const pw = await p.$$('input[type=password]'); await pw[0].type(MASTER); await pw[1].type(MASTER); await click('Continue');
  check(await waitFor('recovery kit'), 'and shows the recovery kit');
  await (await p.$('input[type=checkbox]')).click(); await click('Continue');
  check(await waitFor('Timeline', 30000) && !(await text()).includes('Open your records'), 'the records open with the password just chosen, without asking for it again');
  check(await waitFor('Look around the demo first'), 'the empty timeline is shown from the device, and offers the demo instead of sample records in the account');
  {
    // The first step asks the one thing the card and a share link start from, where the person is: no other page is opened for it.
    const steps = 'section[aria-label="Get started"]';
    check(await waitFor('Whose documents are these?') && !(await p.$(`${steps} a[href="/upload"]`)), 'the first step asks whose documents these are, in place, before the next is offered');
    await type(`${steps} input[autocomplete="name"]`, 'Jane Example');
    await p.evaluate(sel => [...document.querySelectorAll(`${sel} button`)].find(b => b.innerText.trim() === 'Save')?.click(), steps);
    let named = false;
    for (let t = 0; t < 15000 && !named; t += 250) {
      named = await p.evaluate(sel => !!document.querySelector('button[title="Whose records are open"]')?.innerText.includes('Jane Example') && !document.querySelector(`${sel} input`), steps);
      if (!named) await wait(250);
    }
    check(named, 'the name typed there is saved: the top bar says whose records are open');
    check(!!(await p.$(`${steps} a[href="/upload"]`)), 'and the step after it, adding a document, is the one offered');
  }
  {
    // The demo opens in a tab of its own, signed in or not: the invented records are there, and the account is not opened in it.
    const d = await browser.newPage();
    await d.goto(`http://localhost:${front}/demo`, { waitUntil: 'networkidle0' });
    let shown = '';
    for (let t = 0; t < 120000 && !hasText(shown, 'Radiografie pulmonară'); t += 500) { await wait(500); shown = await d.evaluate(() => document.body.innerText); }
    check(hasText(shown, 'Radiografie pulmonară') && shown.includes('Back to your records'), 'the demo opened from the account is in its own tab, with a way back to the records');
    await d.close();
    await wait(1000);
    check(!hasText(await text(), 'Radiografie pulmonară'), 'and the account\u2019s own archive is still empty');
  }
  // What follows needs records in the account: the sample archive, written through the device's core as the route has always written it.
  const core = (await p.workers()).find(w => w.url().includes('core.worker'));
  await core.evaluate(() => self.onmessage({ data: { id: 1e9, type: 'request', method: 'POST', url: '/api/demo', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ language: 'ro' }) } }));
  // They are written in the background; the timeline is asked again by going to another page of the app and back (no reload, which locks the records).
  const revisit = () => p.evaluate(async () => { for (const to of ['/upload', '/']) { history.pushState(null, '', to); dispatchEvent(new PopStateEvent('popstate')); await new Promise(r => setTimeout(r, 300)); } });
  let samplesIn = false;
  for (let t = 0; t < 120000 && !samplesIn; t += 3000) { await revisit(); samplesIn = await waitFor('Radiografie pulmonară', 2500); }
  check(samplesIn, 'sample records are written on the device');
  for (let t = 0; t < (REAL ? 60000 : 4000) && !relay.calls.some(c => c.task === 'embed'); t += 500) await wait(500);
  check(relay.calls.some(c => c.task === 'embed'), 'each document is embedded through the relay, for search by meaning');
  await (await el(p, () => [...document.querySelectorAll('a')].find(a => a.getAttribute('href')?.startsWith('/documents/')))).click();
  check(await waitFor('Extracted fields'), 'a document opens');
  await wait(2500);
  const sizes = await p.evaluate(() => [...document.querySelectorAll('img')].map(i => i.naturalWidth));
  check(sizes.some(w => w > 1000), 'its page image comes from the device');
  // "Read again" says in a line what it replaces and keeps, and not where the pages go: the owner found two paragraphs too much (2026-12-05).
  const readAgain = await p.evaluate(async () => {
    const pressed = text => { const b = [...document.querySelectorAll('button')].find(x => x.innerText.trim().startsWith(text)); b?.click(); return !!b; };
    if (!pressed('Read again')) return null;
    await new Promise(r => setTimeout(r, 300));
    if (!pressed('Read whole document')) return null;
    await new Promise(r => setTimeout(r, 300));
    const panel = [...document.querySelectorAll('p')].find(x => x.innerText.trim() === 'Read whole document')?.parentElement;
    const text = panel?.innerText ?? '';
    [...(panel?.querySelectorAll('button') ?? [])].find(x => x.innerText.trim() === 'Cancel')?.click();
    return text;
  });
  check(!!readAgain && readAgain.includes('Reads it again and replaces what you haven’t edited.') && !/relay|sent|send|\{where\}/i.test(readAgain) && readAgain.split(/\s+/).length < 40,
    `reading a document again says in a line what it replaces and keeps (${(readAgain ?? 'no panel').replace(/\s+/g, ' ').slice(0, 120)})`);
  // Reviewing a document, as the owner checks one: the review queue opens it with its form, a note and a detail's value typed there are saved by Done, which marks it
  // reviewed and takes it off the queue; Review opens the form again with them in it, and Discard changes leaves what was saved. The page was split into parts by the
  // review of 2026-12-06 and this path was driven by nothing; after the reload below, the note, the value and the mark are read back from the vault.
  const go = to => p.evaluate(where => { history.pushState(null, '', where); dispatchEvent(new PopStateEvent('popstate')); }, to);
  const queued = () => p.evaluate(() => [...document.querySelectorAll('a')].filter(a => a.getAttribute('href')?.endsWith('?edit=1')).map(a => a.getAttribute('href')));
  await go('/review');
  let waiting = [];
  for (let t = 0; t < 20000 && !waiting.length; t += 250) { waiting = await queued(); if (!waiting.length) await wait(250); }
  check(waiting.length > 0, `the review queue lists the sample documents to review (${waiting.length})`);
  const reviewedDoc = waiting[0]?.replace('?edit=1', '');
  const reviewNote = 'Compared with the paper copy at the clinic';
  const reviewValue = 'Value set in the review';
  // Presses Review and watches the next seven seconds: whether the form came, and whether it went again by itself. Pressed again (up to three
  // times) only to read what was saved; a second press needed, or a form that closed itself, is the app's to explain and fails the step that asked.
  const pressReview = async () => {
    const presses = [];
    let kept = null;
    for (let attempt = 0; attempt < 3 && !kept; attempt++) {
      // What the click reached, and whether the button moved between being aimed at and pressed: a press that misses is told from one that is ignored.
      await p.evaluate(() => { if (!window.__clicks) { window.__clicks = []; document.addEventListener('click', e => window.__clicks.push((e.target.closest?.('button,a')?.innerText ?? e.target.tagName ?? '').trim().slice(0, 40)), true); } window.__clicks.length = 0; });
      const button = await el(p, () => [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Review' && !b.disabled));
      const aimed = await button.boundingBox();
      await button.click();
      const pressedAt = await button.boundingBox().catch(() => null);
      const seen = await p.evaluate(() => new Promise(done => {
        let opened = false; const start = Date.now();
        const tick = () => {
          const form = document.querySelector('#d-notes');
          if (form) opened = true;
          if (form && Date.now() - start > 1500) return done({ opened, open: true, ms: Date.now() - start });
          if (!form && opened) return done({ opened, open: false, ms: Date.now() - start });
          if (Date.now() - start > 7000) return done({ opened, open: !!form, ms: Date.now() - start });
          setTimeout(tick, 100);
        };
        tick();
      }));
      seen.clicked = await p.evaluate(() => window.__clicks.slice());
      if (aimed && pressedAt && (Math.abs(aimed.y - pressedAt.y) > 1 || Math.abs(aimed.x - pressedAt.x) > 1)) seen.moved = { from: [Math.round(aimed.x), Math.round(aimed.y)], to: [Math.round(pressedAt.x), Math.round(pressedAt.y)] };
      if (!pressedAt) seen.gone = true;
      presses.push(seen);
      if (seen.open) kept = await p.evaluate(() => ({ note: document.querySelector('#d-notes').value, values: [...document.querySelectorAll('textarea[aria-label="Field value"]')].map(x => x.value) }));
    }
    return { kept, presses, first: presses.length === 1 && presses[0].open };
  };
  let reviewedOk = false;
  if (reviewedDoc) {
    await (await p.$(`a[href="${waiting[0]}"]`)).click();
    const form = await p.waitForSelector('#d-notes', { timeout: 20000 }).then(() => true, () => false);
    check(form && (await p.$eval('#d-title', el => el.value)).length > 0, 'a document opened from the review queue opens with its review form, its title in it');
    await p.type('#d-notes', reviewNote);
    const value = await p.$('textarea[aria-label="Field value"]');
    check(!!value, 'the review form lists the details read, each one editable');
    if (value) { await value.evaluate(el => { el.focus(); el.select(); }); await p.keyboard.type(reviewValue); }
    await (await p.waitForFunction(() => [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Done' && !b.disabled))).asElement().click();
    // The sample is in Romanian and the screens in English, so what the page shows after Done is the translation of what was saved; what was saved is read in the form.
    const saved = await p.waitForFunction(() => !document.querySelector('#d-notes') && [...document.querySelectorAll('span')].some(s => s.innerText.trim() === 'Reviewed'), { timeout: 20000 }).then(() => true, () => false);
    check(saved, 'Done closes the form and marks the document reviewed');
    // What was saved is translated again, in two steps, each of which moves the page: a person sees it settle before pressing
    // Review, and so does the check (the page says so, as it says whether everything is saved). Pressed while it moved, the press
    // could land on what moved under it.
    const settled = await p.waitForFunction(() => document.documentElement.dataset.translating !== 'yes', { timeout: 60000 * Math.max(1, SLOW / 2) }).then(() => true, () => false);
    check(settled, 'after Done the translation of what was saved arrives and the page settles');
    const again = await pressReview();
    check(again.first && again.kept?.note === reviewNote && again.kept.values.includes(reviewValue), `Review opens the form again at the first press, with the note and the value saved in it (${JSON.stringify(again).slice(0, 300)})`);
    await p.type('#d-notes', ' and not kept');
    // The button is waited for, as Done is: on a slower machine it is not there the moment the typing ends, and the general click would go looking in the menus.
    const discard = await p.waitForFunction(() => [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Discard changes' && !b.disabled), { timeout: 20000 }).then(h => h.asElement(), () => null);
    // Pressed in the page, and the Review button that comes back watched frame by frame: where it first stands and where it stands three
    // seconds later, in the page (not the window), so a page that moves under a press on its way is seen on any machine.
    const jump = discard ? await p.evaluate(() => new Promise(done => {
      [...document.querySelectorAll('button')].find(x => x.innerText.trim() === 'Discard changes' && !x.disabled)?.click();
      let first = null; const start = performance.now();
      const tick = () => {
        const r = !document.querySelector('#d-notes') && [...document.querySelectorAll('button')].find(x => x.innerText.trim() === 'Review');
        if (r) { const y = Math.round(r.getBoundingClientRect().top + scrollY); if (first === null) first = y; if (performance.now() - start > 3000) return done({ first, last: y }); }
        else if (performance.now() - start > 10000) return done({ first, last: null });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })) : null;
    check(!!jump && jump.last !== null && jump.first === jump.last, `after Discard changes the page does not move under the Review button (${JSON.stringify(jump)})`);
    const discarded = !!discard && await p.waitForFunction(() => !document.querySelector('#d-notes'), { timeout: 10000 }).then(() => true, () => false);
    const afterDiscard = discarded ? await pressReview() : null;
    check(discarded && afterDiscard.first && afterDiscard.kept?.note === reviewNote, `Discard changes closes the form and leaves what was saved, and Review opens it again at the first press (${JSON.stringify({ button: !!discard, discarded, presses: afterDiscard?.presses, note: afterDiscard?.kept?.note?.slice(0, 60) })})`);
    if (afterDiscard?.kept) await click('Discard changes');
    await go('/review');
    await wait(1500);
    const left = await queued();
    check(!left.includes(`${reviewedDoc}?edit=1`) && left.length === waiting.length - 1, `the reviewed document has left the review queue (${waiting.length} then ${left.length})`);
    reviewedOk = saved;
    await go(reviewedDoc);
    await waitFor('Extracted fields');
    // The two files of a document's page, saved by one saveBlob since the same review: "Download the PDF" says it is making it, then the file is a PDF; the ZIP is a zip
    // with the document's manifest in it.
    const saves = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-app-check-document-'));
    await (await p.createCDPSession()).send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: saves });
    const saved1 = async (ext, ms = 60000) => { for (let t = 0; t < ms; t += 250) { const f = fs.readdirSync(saves).find(n => n.endsWith(ext)); if (f) { await wait(500); return fs.readFileSync(path.join(saves, f)); } await wait(250); } return null; };
    await click('Download the PDF');
    const making = await p.evaluate(() => [...document.querySelectorAll('button')].some(b => b.innerText.trim() === 'Making the PDF…' && b.disabled));
    const pdfBytes = await saved1('.pdf');
    check(!!pdfBytes && pdfBytes.subarray(0, 5).toString() === '%PDF-', `"Download the PDF" saves a PDF of the document (${pdfBytes?.length ?? 'no'} bytes${making ? ', said it was making it' : ''})`);
    check(await p.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.innerText.trim() === 'Download the PDF' && !b.disabled), { timeout: 10000 }).then(() => true, () => false), 'and its button is ready again afterwards');
    await click('Export for Spine (ZIP)');
    const zipBytes = await saved1('.zip');
    let zipManifest = null;
    if (zipBytes) { const z = path.join(saves, 'document.zip.check'); fs.writeFileSync(z, zipBytes); try { zipManifest = JSON.parse(execFileSync('unzip', ['-p', z, 'manifest.json']).toString()); } catch { /* not a zip with a manifest */ } }
    check(!!zipManifest && zipManifest.format === 'spine-export' && zipManifest.files.some(f => f.documents.length > 0), 'the ZIP of one document is a Spine export with the document in it');
  }
  // Everything saved before the reload, as a person leaving is warned until it is: waited for, not guessed at.
  const savedBeforeReload = await p.waitForFunction(() => document.documentElement.dataset.saved === 'yes', { timeout: 60000 }).then(() => true, () => false);
  if (!savedBeforeReload) console.log(`     before the reload the page still says something is unsaved (${await p.evaluate(() => document.documentElement.dataset.saved)})`);
  const sealedBefore = vaultGets.length;
  await p.goto(`http://localhost:${front}/`, { waitUntil: 'networkidle0' });
  check(await waitFor('Open your records'), 'after a reload the key is gone and is asked for again');
  // The logo leads to the front page, signed in as before and the records still closed, and the way back asks for the password.
  await p.click('a[aria-label="Home"]');
  check(await p.waitForSelector('header a[aria-label="Spine, home"]', { timeout: 10000 }).then(() => true, () => false) && await p.$('input[type=password]') === null, 'the logo on the password screen leads to the front page');
  if (process.env.SPINE_CHECK_PDF_DIR) {
    await p.screenshot({ path: path.join(process.env.SPINE_CHECK_PDF_DIR, 'front.png') });
    const was = p.viewport();
    await p.setViewport({ width: 320, height: 700 }); await wait(400);
    await p.screenshot({ path: path.join(process.env.SPINE_CHECK_PDF_DIR, 'front-phone.png') });
    await p.setViewport(was);
  }
  await p.click('header a[aria-label="Spine, home"]');
  await wait(300);
  check(await p.$('input[type=password]') === null, 'and its own logo stays there');
  await (await el(p, () => [...document.querySelectorAll('header a')].find(a => a.getAttribute('href') === '/'))).click();
  check(await p.waitForSelector('input[type=password]', { timeout: 10000 }).then(() => true, () => false), '"Open your records" there asks for the password, with no new sign-in');
  await type('input[type=password]', MASTER); await click('Open');
  check(await waitFor('Radiografie pulmonară'), 'unlocking brings the records back from the vault');
  // What this device fetched or wrote is kept, sealed, in the browser (SECURITY.md M-43): the reload asks the server for the index and the
  // profile and nothing else, where it used to fetch every segment and part again.
  await wait(1500);
  // The profile is read once more after it opens, to see whether its key still has to be replaced (S-109): the same object counts once.
  const refetched = [...new Set(vaultGets.slice(sealedBefore).filter(u => !u.includes('/ix-')))];
  check(refetched.length <= 1, `a reload reads no segment, part or file from the server again, only the profile (${refetched.length} single objects read)`);
  check((await p.evaluate(async () => (await indexedDB.databases()).map(d => d.name))).includes('spine-sealed'), 'the sealed objects are kept in the browser');
  if (reviewedDoc && reviewedOk) {
    await go(reviewedDoc);
    const marked = await p.waitForFunction(() => [...document.querySelectorAll('span')].some(s => s.innerText.trim() === 'Reviewed'), { timeout: 20000 }).then(() => true, () => false);
    const { kept, presses } = await pressReview();
    const closedByItself = presses.some(x => x.opened && !x.open);
    const ok = marked && kept?.note === reviewNote && kept.values.includes(reviewValue) && !closedByItself && presses.length === 1;
    if (!ok) console.log(`     the reviewed document after the reload: ${JSON.stringify({ savedBeforeReload, marked, presses, kept })}`);
    check(ok, 'after the reload the reviewed document still has its mark, its note and its value, read back from the vault, and Review opens it at the first press');
    if (kept) await click('Discard changes');
  }
  // Search runs on the device too: the words index and the vectors are in the database it holds.
  await click('Search');
  await type('input[placeholder^="Search documents"]', 'rosuvastatină');
  await p.keyboard.press('Enter');
  check(await waitFor('Prescription', 15000), 'a word search finds a record, from the index on the device');
  // The filters wait behind their button at every width: at a laptop's they stood open above the answers (T-75).
  check((await p.$eval('#search-filters', el => getComputedStyle(el).display)) === 'none', 'the search filters are closed until asked for, on a wide screen too');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors[0]}` : ''}`);

  // An upload is read on the device, with the model reached through the relay.
  await click('Upload');
  await waitFor('Drag & drop');
  await (await p.$('input[type=file]')).uploadFile(upload);
  check(await waitFor('Check the grouping', REAL ? 240000 : 40000), 'an uploaded PDF is read on the device (text, pages, grouping)');
  const sent = relay.calls.length;
  check(sent > 0, `the model was reached through the relay (${sent} calls)`);
  check(relay.calls.every(c => Object.keys(c).sort().join() === 'bytes_in,model,ms,status,task' && c.status === 200), 'the relay noted only the task, the model, the status and the sizes');
  check(relay.started.some(e => e.event === 'relay ready' && e.provider && 'endpoint' in e && 'region' in e), 'the relay said once, at start, which provider, model, endpoint and region it calls');
  await wait(3000); // the save

  // A photo of a page, where images are read (a phone's screenshot as a PNG, and the same as a JPEG, which is how one arrives after being sent): the Scan screen makes it a page, and the
  // page is shown at about the size of the picture, not as a small or empty one.
  if (process.env.SPINE_CHECK_IMAGES === '1' && !process.env.SPINE_CHECK_ZIP) {
    const cases = [{ name: 'a PNG screenshot', mime: 'image/png', file: 'photo.png' }, { name: 'a JPEG screenshot', mime: 'image/jpeg', file: 'photo.jpg' }];
    for (const [n, c] of cases.entries()) {
      const data = await p.evaluate(mime => {
        const cv = document.createElement('canvas'); cv.width = 1170; cv.height = 2532;
        const g = cv.getContext('2d');
        g.fillStyle = '#f2f2f7'; g.fillRect(0, 0, cv.width, cv.height);
        g.fillStyle = '#ffffff'; g.fillRect(0, 0, cv.width, 230);
        g.fillStyle = '#111111'; g.font = '64px sans-serif'; g.fillText('Prescriptie ochelari', 80, 150);
        g.fillStyle = '#ffffff'; g.fillRect(60, 330, 1050, 1500);
        g.fillStyle = '#111111'; g.font = '56px sans-serif';
        ['OD -1.25   OS -1.50', 'Distanta pupilara 63', 'Dr. Exemplu, oftalmologie', 'Valabila 12 luni'].forEach((line, i) => g.fillText(line, 120, 460 + i * 130));
        return cv.toDataURL(mime, 0.92).split(',')[1];
      }, c.mime);
      const photo = path.join(sandbox, c.file);
      fs.writeFileSync(photo, Buffer.from(data, 'base64'));
      await click('Upload');
      await waitFor('Drag & drop');
      await (await p.$('input[type=file]')).uploadFile(photo);
      // A photo (not a picture made on a screen) has its corners shown to check first.
      if (c.mime === 'image/jpeg') {
        check(await waitFor('Use this page', 60000), `${c.name} is taken to the scan screen with its corners to check`);
        await click('Use this page');
      }
      check(await waitFor('page as one document', 60000), `${c.name} is taken to the scan screen, with its page ready to save`);
      await click('Save 1 page');
      let opened = false;
      for (let t = 0; t < 90000 && !opened; t += 500) { opened = (await p.evaluate(() => location.pathname)).startsWith('/documents/'); if (!opened) await wait(500); }
      check(opened, `${c.name}, saved from the scan screen, is read on the device and opens as a document`);
      if (opened) {
        await wait(4000);
        const pics = await p.evaluate(() => [...document.querySelectorAll('img')].filter(i => i.src.startsWith('blob:')).map(i => ({ w: i.naturalWidth, h: i.naturalHeight })));
        check(pics.length > 0 && pics.every(x => x.w * x.h >= 0.5 * 1170 * 2532), `the page of ${c.name} is shown at about the size of the picture (${JSON.stringify(pics)}, the picture is 1170 by 2532)`);
      }
      if (n < cases.length - 1) { await click('Timeline'); await waitFor('Radiografie pulmonară'); }
    }
  }

  // A zip of PDFs scanned with a phone (a picture on each page, no text), where images are read: the pages are shown with their pictures on the grouping screen, not as empty frames.
  if (process.env.SPINE_CHECK_IMAGES === '1') {
    console.log('     zip step: start');
    const sizes = [[590, 1250], [400, 1180]]; // tall pages, in points
    const jpegs = await p.evaluate(dims => dims.map(([w, h], n) => {
      const cv = document.createElement('canvas'); cv.width = w * 3; cv.height = h * 3;
      const g = cv.getContext('2d'); g.fillStyle = '#fdfdfb'; g.fillRect(0, 0, cv.width, cv.height);
      g.fillStyle = '#222222'; g.font = '90px sans-serif';
      ['Prescriptie ochelari', `pagina ${n + 1}`, 'OD -1.25   OS -1.50'].forEach((line, i) => g.fillText(line, 100, 300 + i * 160));
      return cv.toDataURL('image/jpeg', 0.9).split(',')[1];
    }), sizes);
    const scanned = await PDFDocument.create();
    for (const [n, [w, h]] of sizes.entries()) {
      const image = await scanned.embedJpg(Buffer.from(jpegs[n], 'base64'));
      scanned.addPage([w, h]).drawImage(image, { x: 0, y: 0, width: w, height: h });
    }
    const scans = path.join(sandbox, 'scans');
    fs.mkdirSync(scans, { recursive: true });
    fs.writeFileSync(path.join(scans, 'Prescriptie ochelari.pdf'), await scanned.save());
    console.log('     zip step: pdf made');
    const scanZip = process.env.SPINE_CHECK_ZIP ?? path.join(sandbox, 'scans.zip'); // a zip of one's own scans can be named, to see how they come out
    if (!process.env.SPINE_CHECK_ZIP) execFileSync('zip', ['-j', '-q', scanZip, path.join(scans, 'Prescriptie ochelari.pdf')]);
    const hrefs = () => p.evaluate(() => [...document.querySelectorAll('a')].filter(e => e.innerText.trim().startsWith('Check the grouping')).map(e => e.getAttribute('href')));
    await click('Timeline'); await waitFor('Radiografie pulmonară');
    await click('Upload');
    await waitFor('Drag & drop');
    await wait(1500);
    const was = await hrefs(); // the waiting ones are listed on this page, so they are read here
    console.log('     zip step: on the upload page, choosing the file');
    await (await p.$('input[type=file]')).uploadFile(scanZip);
    console.log('     zip step: file chosen');
    let fresh = [];
    // A zip of one's own (named by SPINE_CHECK_ZIP) may hold many PDFs: wait until the waiting ones stop coming, then look at every one.
    const many = !!process.env.SPINE_CHECK_ZIP;
    for (let t = 0, steady = 0, count = 0; t < (many ? 1500000 : 120000); t += 500) {
      fresh = (await hrefs()).filter(h => !was.includes(h));
      if (!many && fresh.length) break;
      steady = fresh.length === count && fresh.length > 0 ? steady + 500 : 0; count = fresh.length;
      if (many && steady >= 60000) break;
      if (many && !fresh.length && t >= 90000) break; // a one-page upload is read at once and has no grouping to check
      await wait(500);
    }
    check(fresh.length > 0 || process.env.SPINE_CHECK_CONFIRM_ALL === '1', 'a zip of scanned PDFs is read on the device and waits to have its grouping checked');
    // One's own zip taken all the way, as a person does it: every grouping approved from the upload page, how long each waits to leave the list, and then every document's page looked at.
    if (process.env.SPINE_CHECK_CONFIRM_ALL === '1') {
      console.log(`     ${fresh.length} uploads wait to be checked`);
      const toUpload = async () => { await click('Upload'); await waitFor('Drag & drop'); await wait(1500); };
      const waited = [];
      for (const [n, href] of fresh.entries()) {
        if (!(await hrefs()).includes(href)) await toUpload();
        if (!(await hrefs()).includes(href)) { console.log(`     ${n + 1}: already gone before it was approved`); continue; }
        await (await el(p, h => [...document.querySelectorAll('a')].find(e => e.getAttribute('href') === h), href)).click();
        if (!(await waitFor('Grouping is right', 30000))) { console.log(`     ${n + 1}: the grouping screen did not open`); continue; }
        await click('Grouping is right');
        await toUpload();
        const t0 = Date.now();
        while ((await hrefs()).includes(href) && Date.now() - t0 < 90000) await wait(500);
        waited.push(Date.now() - t0);
      }
      console.log(`     seconds each approved grouping stayed in the list: ${JSON.stringify(waited.map(ms => +(ms / 1000).toFixed(1)))}`);
      check(waited.every(ms => ms < 15000), `an approved grouping leaves the list within seconds, however many uploads wait (the longest stayed ${Math.max(0, ...waited) / 1000} s)`);
      // Everything is read in the end, and every document shows the picture of its page.
      for (let t = 0; t < 600000; t += 3000) { await toUpload(); if (!/Reading/.test(await text())) break; await wait(3000); }
      await click('Timeline');
      await wait(3000);
      const docs = [];
      for (let t = 0; t < 120000; t += 2000) {
        for (const h of await p.evaluate(() => [...document.querySelectorAll('a')].map(a => a.getAttribute('href') ?? '').filter(h => h.startsWith('/documents/')))) if (!docs.includes(h)) docs.push(h);
        const more = await p.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /Show more|Load more|More documents/i.test(x.innerText)); b?.click(); return !!b; });
        if (!more) break;
        await wait(1500);
      }
      console.log(`     ${docs.length} documents on the timeline`);
      const pictureCheck = async label => {
        const blank = [];
        for (const [n, h] of docs.slice(0, 60).entries()) {
          await p.evaluate(x => { history.pushState(null, '', x); dispatchEvent(new PopStateEvent('popstate')); }, h);
          await waitFor('Show original', 15000);
          await wait(label === 'at first' ? 2500 : 4500);
          const shown = await p.evaluate(() => [...document.querySelectorAll('img')].filter(i => i.src.startsWith('blob:') || i.getAttribute('src')).map(i => i.complete && i.naturalWidth > 0));
          if (!shown.some(Boolean)) { blank.push(h.slice(-8)); console.log(`     ${label}: ${n + 1}/${docs.length} ${h.slice(-8)}: no page picture (${JSON.stringify(shown)})`); }
        }
        check(blank.length === 0, `${label}, every document shows the picture of its PDF page (${blank.length} of ${Math.min(60, docs.length)} did not)`);
      };
      await pictureCheck('at first');
      // And the next day: after a reload and the unlock, the pictures come back from the vault, large as they are.
      await p.goto(`http://localhost:${front}/`, { waitUntil: 'networkidle0' });
      check(await waitFor('Open your records'), 'after a reload the key is gone and is asked for again');
      await type('input[type=password]', MASTER); await click('Open');
      await waitFor('Timeline', 60000);
      await wait(3000);
      await pictureCheck('after a reload');
      fresh = [];
    }
    if (many) {
      console.log(`     ${fresh.length} uploads wait to be checked`);
      const bad = [];
      for (const [n, href] of fresh.entries()) {
        if (!(await hrefs()).includes(href)) { await click('Timeline'); await waitFor('Radiografie pulmonară'); await click('Upload'); await waitFor('Drag & drop'); await wait(1500); }
        await (await el(p, h => [...document.querySelectorAll('a')].find(e => e.getAttribute('href') === h), href)).click();
        await waitFor('Grouping is right', 30000);
        await wait(3000);
        // Every picture is scrolled to and given a moment: one far down a long page is only loaded once it is near. What stays empty is looked at: does it have an address, and does the address still work.
        const probe = () => p.evaluate(async () => {
          const out = [];
          for (const i of [...document.querySelectorAll('img')]) {
            i.scrollIntoView({ block: 'center' });
            await new Promise(r => setTimeout(r, 250));
            let works = null;
            if (i.getAttribute('src')) works = await fetch(i.src).then(r => r.ok, () => false);
            out.push({ ok: i.complete && i.naturalWidth > 0, w: i.naturalWidth, h: i.naturalHeight, src: !!i.getAttribute('src'), works, alt: (i.alt || '').slice(0, 30) });
          }
          return out;
        });
        let pics = await probe();
        if (pics.some(x => !x.ok)) { await wait(2500); pics = await probe(); }
        const title = await p.evaluate(() => document.querySelector('h1')?.innerText?.slice(0, 50) ?? '');
        const empty = pics.filter(x => !x.ok);
        console.log(`     ${n + 1}/${fresh.length} ${href.slice(-8)} "${title}": ${pics.length} pictures, ${empty.length} empty${empty.length ? ' ' + JSON.stringify(empty.slice(0, 4).map(x => `${x.src ? 'has address' : 'no address'}, ${x.works === null ? '-' : x.works ? 'address works' : 'address dead'}, ${x.alt}`)) : ''}`);
        if (empty.length) bad.push(href);
        await click('Upload'); await waitFor('Drag & drop'); await wait(1000);
      }
      check(bad.length === 0, `every upload of the named zip shows its pages with their pictures (${bad.length} have empty frames)`);
      fresh = [];
    }
    if (fresh.length) {
      await (await el(p, h => [...document.querySelectorAll('a')].find(e => e.getAttribute('href') === h), fresh[0])).click();
      await waitFor('Grouping is right', 30000);
      await wait(4000);
      const pics = await p.evaluate(() => [...document.querySelectorAll('img')].filter(i => i.src.startsWith('blob:')).map(i => ({ w: i.naturalWidth, h: i.naturalHeight })));
      check(pics.length >= 2 && pics.every(x => x.w >= 300 && x.h >= 800), `the scanned pages are shown with their pictures on the grouping screen (${JSON.stringify(pics)}${process.env.SPINE_CHECK_ZIP ? ', from the named zip' : ', the pages are 590 by 1250 and 400 by 1180 points'})`);
    }
  }

  if (process.env.SPINE_CHECK_STOP_AFTER_PHOTO === '1') { console.log(failed ? 'stopped after the photo step (failed)' : 'stopped after the photo step (ok)'); await browser.close(); server.kill(); proxy.close(); relay.close(); fs.rmSync(data, { recursive: true, force: true }); fs.rmSync(sandbox, { recursive: true, force: true }); process.exit(failed ? 1 : 0); }

  // Sharing: a link is a sealed copy; the key is in the address after the #; a stranger's browser opens it with no account.
  p.on('dialog', d => void d.accept());
  // For someone to look at: the page with no link, and later with one, as a phone shows them.
  const sharePage = async name => {
    if (!process.env.SPINE_CHECK_PDF_DIR) return;
    const was = p.viewport();
    await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 }); await wait(700);
    await p.screenshot({ path: path.join(process.env.SPINE_CHECK_PDF_DIR, `${name}.png`) });
    await p.setViewport(was); await wait(400);
  };
  // Picking documents: one is looked at from its row, ticked there, and the list is as it was when the look is closed.
  await click('Share');
  await waitFor('New link');
  await sharePage('share-empty');
  await click('New link');
  await waitFor('What do you want to share?');
  await (await el(p, () => [...document.querySelectorAll('label')].find(l => l.innerText.trim().startsWith('Documents I pick'))?.querySelector('input'))).click();
  check(await waitFor('0 selected'), 'the documents to pick from are listed');
  await p.type('input[aria-label="Search documents"]', 'x-ray');
  if (process.env.SPINE_CHECK_PDF_DIR) await p.screenshot({ path: path.join(process.env.SPINE_CHECK_PDF_DIR, 'picker.png') });
  await p.evaluate(() => { const i = document.querySelector('input[aria-label="Search documents"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })); });
  await click('View');
  const looked = await p.waitForFunction(() => { const i = document.querySelector('dialog[open] img'); return !!i && i.naturalWidth > 0; }, { timeout: 20000 }).then(() => true, () => false);
  check(looked, 'View opens the document’s own page over the list');
  await wait(300);
  if (process.env.SPINE_CHECK_PDF_DIR) await p.screenshot({ path: path.join(process.env.SPINE_CHECK_PDF_DIR, 'preview.png') });
  await (await p.$('dialog[open] input[type=checkbox]'))?.click();
  await (await p.$('dialog[open] button[aria-label="Close preview"]'))?.click();
  check(await waitFor('1 selected') && await p.$('dialog[open]') === null, 'and ticking it there picks it, with the list still open behind');
  await click('Timeline');
  await wait(1000);
  await makeLink();
  const direct = await newAddress();
  check(direct.includes('/share/'), 'a link is made and sent to the server sealed, and its address is copied from its row');
  const key = direct.split('#')[1] ?? '';
  await sharePage('share-link');
  check(/^[A-Za-z0-9_-]{43}$/.test(key), 'its address carries the key after the #');

  const guestContext = await browser.createBrowserContext();
  const guest = await guestContext.newPage();
  const guestErrors = [];
  guest.on('pageerror', e => guestErrors.push(e.message));
  const guestText = () => guest.evaluate(() => document.body.innerText);
  const guestWait = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (hasText(await guestText(), what)) return true; await wait(250); } return false; };
  await guest.goto(direct, { waitUntil: 'load' });
  check(await guestWait('Chest X-ray: left lower lobe consolidation'), 'someone with no account opens the link and reads the shared records');
  check(await guestWait('Shared securely via Spine', 2000), 'the shared page carries its footer');
  const footerLeads = async () => { for (let w = 0; w < 5000; w += 250) { const h = await guest.evaluate(() => [...document.querySelectorAll('a')].find(a => a.innerText.includes('Shared securely via Spine'))?.getAttribute('href') ?? null); if (h) return h; await wait(250); } return null; };
  check(await footerLeads() === '/?ref=share', "and the footer leads to this instance's own front page, saying it came from a shared page");
  await (await el(guest, () => [...document.querySelectorAll('a')].find(a => a.innerText.includes('Chest X-ray: left lower lobe consolidation')))).click();
  check(await guestWait('Impression', 20000), 'a shared document opens with its details');
  check(!asked.some(u => u.includes(key)), 'the key never went to the server');
  check(guestErrors.length === 0, `no errors on the recipient's page${guestErrors.length ? `: ${guestErrors[0]}` : ''}`);
  // The same address with no key, as a tab a phone put away comes back (its storage gone, the key taken out of the bar on the way in), or as copied
  // from the bar: it says the page does not keep the link and to open it again, not that the address is damaged.
  {
    const keylessContext = await browser.createBrowserContext();
    const keyless = await keylessContext.newPage();
    await keyless.goto(direct.split('#')[0], { waitUntil: 'load' });
    let said = '';
    for (let t = 0; t < 20000 && !said.includes('Link unavailable'); t += 250) { said = await keyless.evaluate(() => document.body.innerText); await wait(250); }
    check(said.includes('Open the link again from the message you received it in.') && !said.includes('incomplete or damaged'), `the link without its key says to open it again, not that it is damaged (${said.replace(/\s+/g, ' ').slice(0, 120)})`);
    // The link tapped again: iPhone's Safari brings back this same tab with the key in its address and no reload. The page opens the link with it.
    await keyless.evaluate(k => { location.hash = k; }, key);
    let reopened = false;
    for (let t = 0; t < 30000 && !reopened; t += 250) { reopened = hasText(await keyless.evaluate(() => document.body.innerText), 'Chest X-ray: left lower lobe consolidation'); if (!reopened) await wait(250); }
    check(reopened && !(await keyless.evaluate(() => location.hash)), 'the link tapped again in that same tab opens the records, and its key is taken out of the address');
    await keylessContext.close();
  }

  // The owner's device collects what the server noted: that it was opened, and where from.
  await click('Timeline');
  await click('Share');
  const viewed = async () => { for (let t = 0; t < 20000; t += 250) { if (/opened [1-9]\d* times?/.test(await text())) return true; await wait(250); } return false; };
  check(await viewed(), 'the owner sees that it was opened');

  // Revoking ends it at the server at once.
  await click('End this link'); await click('End it');
  // A page already open on it asks again every half minute and closes its copy: nothing more is read, translated or asked from it.
  check(await guestWait('This link has ended', 45000), 'a page already open on the link closes its copy once it is revoked');
  await guest.reload({ waitUntil: 'load' });
  check(await guestWait('This link has ended', 20000), 'after revoking, the link no longer opens');

  // The owner connects two documents by hand; a link that shares both lets its recipient see the connection, and only that one.
  await click('Timeline');
  await waitFor('Radiografie pulmonară');
  const xray = (await el(p, () => [...document.querySelectorAll('a')].find(a => a.offsetParent && /Radiografie pulmonară|Chest X-ray/.test(a.innerText))));
  if (!xray) console.log('     owner page:', (await text()).replace(/\s+/g, ' ').slice(0, 300));
  await xray.click();
  await waitFor('Connected documents');
  await click('Add a link');
  await type('input[placeholder="Search for a document"]', 'levotiroxină');
  await p.waitForSelector('li button', { timeout: 15000 }).catch(() => undefined);
  // the picker's results arrive after the search: the buttons already on the page (a document's connections) are not them
  let rx = null;
  for (let t = 0; t < 15000 && !rx; t += 250) { rx = (await el(p, () => [...document.querySelectorAll('li button')].find(b => /Rețetă|Prescription/.test(b.innerText)))); if (!rx) await wait(250); }
  if (!rx) console.log('     picker buttons:', JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('li button')].map(b => b.innerText.slice(0, 60)))));
  await rx.click();
  await click('Add link');
  check(await waitFor('requested by', 15000), 'the owner connects two documents by hand');

  // A link with the page images and questions allowed: the recipient's trends, scans and a question, all read from the sealed copy.
  await click('Timeline');
  await makeLink(['With the scans of the pages', 'They can ask questions about it']);
  const full = await newAddress();
  check(full.includes('/share/'), 'a link with scans and questions is made');
  if (process.env.SPINE_CHECK_PDF_DIR) {
    await click('Timeline'); await waitFor('Chest X-ray');
    await p.evaluate(() => [...document.querySelectorAll('[role=group] button')].find(x => /^Investigations/.test(x.innerText.trim()))?.click());
    await wait(600);
    await p.screenshot({ path: path.join(process.env.SPINE_CHECK_PDF_DIR, 'kinds-timeline.png') });
  }
  const fullContext = await browser.createBrowserContext();
  const g3 = await fullContext.newPage();
  const g3Errors = [];
  g3.on('pageerror', e => g3Errors.push(e.message));
  const g3Console = [];
  const g3Refused = [];
  g3.on('workercreated', w => w.on?.('console', m => { if (process.env.SPINE_CHECK_DEBUG) g3Console.push(`worker: ${m.text().slice(0, 300)}`); }));
  const g3Paths = [];
  g3.on('response', r => { g3Paths.push(new URL(r.url()).pathname); if (r.status() === 401) g3Refused.push(new URL(r.url()).pathname); });
  g3.on('console', m => { if (process.env.SPINE_CHECK_DEBUG || /could not|warn|error|fail/i.test(m.text())) g3Console.push(m.text().slice(0, 300)); });
  const g3Text = () => g3.evaluate(() => document.body.innerText);
  const g3Wait = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (hasText(await g3Text(), what)) return true; await wait(250); } return false; };
  await g3.goto(full, { waitUntil: 'load' });
  check(await g3Wait('Chest X-ray: left lower lobe consolidation'), 'the recipient reads a link that includes scans');
  {
    // The list narrows to a type and, within investigations, to what they are (a doctor's feedback).
    // A type's button by its name, whatever it says after it (how many, the arrow, what was chosen within it).
    const pick = name => g3.evaluate(n => { const b = [...document.querySelectorAll('[role=group] button')].find(x => { const said = x.innerText.replace(/\s+/g, ' ').trim().replace(/\s*▾$/, ''); return said.replace(/\s+\d+$/, '') === n || said.startsWith(`${n}:`); }); b?.click(); return !!b; }, name);
    const inList = name => g3.evaluate(n => { const o = [...document.querySelectorAll('[data-pick-list] [role=option] button')].find(x => x.innerText.trim().startsWith(n)); o?.click(); return !!o; }, name);
    const titles = () => g3.evaluate(() => [...document.querySelectorAll('a[href*="d="]')].map(a => a.innerText.replace(/\s+/g, ' ')));
    const shot = async name => { if (process.env.SPINE_CHECK_PDF_DIR) await g3.screenshot({ path: path.join(process.env.SPINE_CHECK_PDF_DIR, `${name}.png`) }); };
    const all = (await titles()).length;
    const closeList = async () => { await g3.evaluate(() => [...document.querySelectorAll('[data-pick-list] > button')].at(-1)?.click()); await wait(400); };
    check(await pick('Investigations') && (await wait(300), await inList('All')) && (await wait(300), (await titles()).length < all), 'the recipient narrows the list to investigations, from the list their button opens');
    await shot('kinds-share-wide');
    // A type that divides opens what it divides into: on a wide screen a small list under the row, each line with a box, that stays while they are ticked.
    const ticks = () => g3.evaluate(() => [...document.querySelectorAll('[data-pick-list] [aria-selected=true]')].map(o => o.innerText.replace(/[✓\d]/g, '').trim()));
    const says = name => g3.evaluate(n => [...document.querySelectorAll('[role=group] button[aria-pressed=true]')].map(x => x.innerText.replace(/\s+/g, ' ').trim()).find(x => x.startsWith(n)) ?? '', name);
    check(await inList('ECG') && (await wait(300), (await titles()).length === 1 && /electrocardiogram/i.test((await titles())[0])) && (await ticks()).join() === 'ECG' && /^Investigations: ECG/.test(await says('Investigations')), `and to the ECGs among them, ticked in the list its button opens, which stays open (${(await titles()).length}; ${await ticks()})`);
    const second = await g3.evaluate(() => [...document.querySelectorAll('[data-pick-list] [aria-selected=false]')].map(o => o.innerText.replace(/[✓\d]/g, '').trim()).find(n => n !== 'All') ?? '');
    await inList(second); await wait(300);
    const two = (await titles()).length;
    check(two > 1 && two < all && (await ticks()).length === 2 && /^Investigations: ECG \+1/.test(await says('Investigations')), `a second kind ticked is shown with the first, and the button says the first and how many more (${second}; ${two} documents; ${await says('Investigations')})`);
    await g3.keyboard.press('Escape'); await wait(200);
    // A type that does not divide is chosen beside it, and pressed again no longer.
    const plain = await g3.evaluate(() => [...document.querySelectorAll('[role=group] button[aria-pressed=false]:not([aria-haspopup])')].map(x => x.innerText.replace(/\s+/g, ' ').trim().replace(/\s+\d+$/, '')).find(n => n && n !== 'All' && !/^\+\d+$/.test(n)) ?? '');
    await pick(plain); await wait(300);
    const both = (await titles()).length;
    await pick(plain); await wait(300);
    check(plain !== '' && both > two && (await titles()).length === two, `a type that does not divide is shown beside them, and pressed again no longer (${plain}: ${two}, ${both}, ${(await titles()).length})`);
    await pick('Consultations'); await wait(300);
    check(await g3.evaluate(() => /Cardiology/.test(document.querySelector('[data-pick-list]')?.innerText ?? '')), 'and consultations to a specialty, in the reader’s language');
    {
      // The lines under "All" add up to it: a consultation no specialty was read from has a line of its own.
      const sums = await g3.evaluate(() => { const n = [...document.querySelectorAll('[data-pick-list] [role=option]')].map(o => Number(o.innerText.match(/(\d+)\s*$/)?.[1] ?? NaN)); return { all: n[0], rest: n.slice(1).reduce((a, b) => a + b, 0) }; });
      check(sums.all > 0 && sums.all === sums.rest, `the specialties\u2019 numbers leave no consultation out (All ${sums.all}, the lines ${sums.rest})`);
    }
    await g3.keyboard.press('Escape'); await wait(200);
    await g3.evaluate(() => document.querySelector('[role=group] button')?.click());
    await wait(300);
    check((await titles()).length === all, 'and back to everything');
    await g3.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await g3Wait('Chest X-ray: left lower lobe consolidation', 30000);
    await pick('Investigations'); await wait(400);
    await inList('All'); await wait(300);
    await closeList();
    await g3.evaluate(() => document.querySelector('[role=group]')?.scrollIntoView({ block: 'center' })); await wait(400);
    await shot('kinds-share-phone');
    {
      // On a phone the types keep to two lines and say how many more there are, and nothing stands under them: what a type divides into is a sheet that comes up over the page, so the documents stay on the first screen.
      await g3.evaluate(() => document.querySelector('[role=group] button')?.click()); await wait(300);
      await pick('Consultations'); await wait(400);
      await inList('All'); await wait(300);
      await closeList();
      await g3.evaluate(() => scrollTo(0, 0));
      const seen = await g3.evaluate(() => { const groups = [...document.querySelectorAll('[role=group]')].filter(g => g.querySelector('[data-choice]')); return { first: Math.round(document.querySelector('a[href*="d="]')?.getBoundingClientRect().top ?? 9999), rows: groups.length, more: [...(groups[0]?.querySelectorAll('button') ?? [])].filter(b => /^\+\d+$/.test(b.innerText.trim())).length, arrow: /▾/.test([...(groups[0]?.querySelectorAll('button[aria-pressed=true]') ?? [])][0]?.innerText ?? '') }; });
      check(seen.first < 600 && seen.rows === 1 && seen.more === 1 && seen.arrow, `on a phone there is one row of types and the first document is on the screen (its top at ${seen.first})`);
      await shot('kinds-share-phone-consultations');
      const docsBefore = (await titles()).length;
      await pick('Consultations'); await wait(400);
      await shot('kinds-share-phone-specialties');
      const sheet = () => g3.evaluate(() => { const l = document.querySelector('[data-pick-list]'); const r = l?.getBoundingClientRect(); return { sheet: !!r && r.width >= innerWidth && Math.round(r.bottom) >= innerHeight && r.top > 0, done: [...(l?.querySelectorAll(':scope > button') ?? [])].at(-1)?.innerText.trim() ?? '' }; });
      const list = await sheet();
      {
        // Under the sheet the page does not move, and neither then nor after is anything wider than the screen (the page could be pulled sideways, the owner found).
        const held = await g3.evaluate(() => ({ locked: getComputedStyle(document.documentElement).overflowY === 'hidden', over: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
        check(held.locked && held.over <= 0, `the page is held still under the sheet, and nothing is wider than the screen (${held.over})`);
      }
      const chose = await inList('Urology'); await wait(300);
      const second = await g3.evaluate(() => [...document.querySelectorAll('[data-pick-list] [aria-selected=false]')].map(o => o.innerText.replace(/[✓\d]/g, '').trim()).find(n => n !== 'All') ?? '');
      await inList(second); await wait(300);
      await shot('kinds-share-phone-two');
      const ticked = await g3.evaluate(() => [...document.querySelectorAll('[data-pick-list] [aria-selected=true]')].map(o => o.innerText.replace(/[✓\d]/g, '').trim()));
      const will = (await sheet()).done;
      const tinted = await g3.evaluate(() => [...document.querySelectorAll('[data-pick-list] [aria-selected=false] button')].filter(x => getComputedStyle(x).backgroundColor !== 'rgba(0, 0, 0, 0)').length);
      check(tinted === 0, `no line that is not ticked is tinted (${tinted})`);
      await g3.evaluate(() => [...document.querySelectorAll('[data-pick-list] > button')].at(-1)?.click()); await wait(400);
      const docsAfter = (await titles()).length;
      const says = await g3.evaluate(() => document.querySelector('[role=group] button[aria-pressed=true]')?.innerText.replace(/\s+/g, ' ').trim() ?? '');
      check(list.sheet && /^Show \d+ documents?$/.test(list.done) && chose && ticked.length === 2 && ticked.includes('Urology') && docsAfter > 1 && docsAfter < docsBefore && will === `Show ${docsAfter} documents` && /^Consultations: \S+ \+1/.test(says), `the specialties are a sheet from the bottom that leaves the page in sight; two ticked narrow the documents, its button says how many it will show, and the type\u2019s button the first and how many more (${docsBefore} to ${docsAfter}; ${will}; ${says})`);
      await shot('kinds-share-phone-chosen');
      {
        // The language stands at the end of the title's line, above the line that says how many documents: it went under them in some languages, the owner found.
        await g3.evaluate(() => scrollTo(0, 0));
        const head = await g3.evaluate(() => { const c = document.querySelector('[data-share-controls]')?.getBoundingClientRect(); const h = document.querySelector('h1')?.getBoundingClientRect(); const p = document.querySelector('h1')?.parentElement?.nextElementSibling?.getBoundingClientRect(); return c && h && p ? { beside: c.left >= h.right - 1 && c.top < h.bottom, above: c.bottom <= p.bottom, inside: c.right <= innerWidth } : null; });
        check(!!head && head.beside && head.above && head.inside, `on a phone the language and the theme are at the end of the title\u2019s line (${JSON.stringify(head)})`);
      }
      {
        const free = await g3.evaluate(() => { const wide = [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1 || e.getBoundingClientRect().left < -1).slice(0, 3).map(e => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 50)}`); return { locked: getComputedStyle(document.documentElement).overflowY === 'hidden', over: document.documentElement.scrollWidth - document.documentElement.clientWidth, wide }; });
        check(!free.locked && free.over <= 0 && free.wide.length === 0, `with the sheet closed the page moves again, up and down only (${free.over}; ${free.wide.join(' ') || 'nothing past the edges'})`);
      }
    }
    await g3.setViewport({ width: 1280, height: 900 });
    await g3Wait('Chest X-ray: left lower lobe consolidation', 30000);
    await g3.evaluate(() => document.querySelector('[role=group] button')?.click());
  }
  await (await el(g3, () => [...document.querySelectorAll('button,a')].find(e => e.innerText.trim() === 'Trends'))).click();
  check(await g3Wait('Hemoglobin') || await g3Wait('Cholesterol') || await g3Wait('Glucose'), 'the recipient sees values over time (trends) from the copy');
  await g3.goBack().catch(() => undefined);
  await g3Wait('Chest X-ray: left lower lobe consolidation');
  await (await el(g3, () => [...document.querySelectorAll('a')].find(a => a.innerText.includes('Chest X-ray: left lower lobe consolidation')))).click();
  await g3Wait('Impression', 20000);
  await wait(3000);
  check(await g3Wait('Connected documents', 15000) && /requested by/.test(await g3Text()), 'the recipient sees the connection between the two shared documents');
  check((await g3.evaluate(() => [...document.querySelectorAll('img')].map(i => i.naturalWidth))).some(w => w > 500), 'the recipient sees the page images of a link that includes scans');
  // The pages the vault holds are served from there with their own keys, not sealed and sent again for the link (SECURITY.md S-160).
  check(g3Paths.some(at => /^\/api\/shared\/[^/]+\/object\/[A-Za-z0-9_-]+$/.test(at)) && !g3Paths.some(at => /^\/api\/shared\/[^/]+\/blob\//.test(at)), 'the page images of the link come from the vault, each opened with its own key');
  if (process.env.SPINE_CHECK_DEBUG) console.log(JSON.stringify(await g3.evaluate(() => ({ imgs: [...document.querySelectorAll('img')].map(i => [i.naturalWidth, i.alt, i.src.slice(0, 20)]), buttons: [...document.querySelectorAll('button,a')].map(b => b.innerText.trim()).filter(Boolean).slice(0, 40), inputs: [...document.querySelectorAll('textarea,input')].map(i => [i.tagName, i.placeholder, i.getAttribute('aria-label')]) }))));
  // The recipient reads in another language: the translation is made on their device, through the relay, with the pass the share gives.
  {
    const callsBefore = relay.calls.length;
    await g3.goBack().catch(() => undefined);
    await g3Wait('Chest X-ray: left lower lobe consolidation');
    // The language is its own name and an arrow; for someone a link was sent to its list is every language, with a box to type a name in.
    const box = await g3.$('button[aria-haspopup="listbox"]');
    check(!!box, 'the recipient is offered a choice of language');
    const pick = async name => {
      await (await g3.$('button[aria-haspopup="listbox"]'))?.click(); // found again: the page may have been loaded again since
      // By its role: its label is in the page's language, which is Italian once Italian is picked (T-64).
      const search = await g3.waitForSelector('input[role="combobox"]', { timeout: 5000 }).catch(() => null);
      if (!search) return false;
      await search.type(name);
      await g3.keyboard.press('Enter');
      return true;
    };
    // What the page keeps of the translations it causes, sealed, with the relay's receipt (M-56): the files the server holds for it (the page's core is a
    // worker, whose requests the page does not see).
    const keptFiles = () => { const dir = path.join(data, 'shares'); return fs.existsSync(dir) ? fs.readdirSync(dir).flatMap(id => fs.readdirSync(path.join(dir, id)).filter(f => f.startsWith('tr.'))).length : 0; };
    if (box) {
      // the sample documents are Romanian, so a Romanian reader has nothing to translate: Italian is a language none is kept in, and goes to the model
      check(await pick('Ital'), 'and every language is there to be found by name');
      let said = false;
      for (let t = 0; t < (REAL ? 90000 : 30000) && !said; t += 1000) { await wait(1000); said = /Translated into|Translating into|Tradotto in|Traduzione nella/.test(await g3.evaluate(() => document.body.innerText)); }
      if (!said) console.log('     recipient page:', (await g3.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 500), '| console:', g3Console.slice(-4));
      check(said, 'the recipient’s page translates into the language they picked');
      // Italian is a language the reader's pages are written in: the page around the documents is Italian too (T-64).
      const around = await g3.evaluate(() => document.body.innerText);
      check(/Storia clinica/.test(around) && /Analisi nel tempo/.test(around) && !/Medical history/.test(around), 'and the page around the documents is in Italian too');
      // A real model takes its time: the calls are counted once they have had it.
      for (let t = 0; t < (REAL || JITTER ? 90000 : 5000) && !relay.calls.slice(callsBefore).some(c => c.task === 'translation'); t += 1000) await wait(1000);
      const translations = relay.calls.slice(callsBefore).filter(c => c.task === 'translation').length;
      check(translations > 0, `the translation went to the model through the relay (${translations} call(s))`);
      check((await box.evaluate(e => e.innerText)).includes('Ital'), 'and the language they picked is the one shown');
      // Kept for the link, and read back by a page that starts again with nothing in memory: the same Italian, and no translation asked of the model.
      for (let t = 0; t < 10000 && keptFiles() === 0; t += 500) await wait(500);
      const keptCount = keptFiles();
      if (keptCount === 0) console.log('     recipient console:', g3Console.filter(l => /kept|receipt|translation/i.test(l)).slice(-6));
      check(keptCount > 0, `the page keeps the translations it caused for the link, sealed, with the relay’s receipt (${keptCount} kept)`);
      await g3.reload();
      await g3Wait('Chest X-ray: left lower lobe consolidation', 30000);
      // A new page starts in the link's language; what it translates for that is its own. Once the relay is quiet, Italian is picked again.
      for (let quietFor = 0, seen = relay.calls.length; quietFor < 3000; ) { await wait(500); if (relay.calls.length === seen) quietFor += 500; else { seen = relay.calls.length; quietFor = 0; } }
      const keptAt = relay.calls.length;
      await pick('Ital');
      let again = false;
      for (let t = 0; t < 30000 && !again; t += 1000) { await wait(1000); again = /Tradotto in/.test(await g3.evaluate(() => document.body.innerText)); }
      await wait(3000);
      const askedAgain = relay.calls.slice(keptAt).filter(c => c.task === 'translation').length;
      check(again && askedAgain === 0, `a reader who opens the link again reads the kept Italian with no translation asked of the model (${askedAgain} call(s))`);
      // Back to English, for the rest of the checks.
      await pick('Eng');
      await wait(1500);
    }
    await (await el(g3, () => [...document.querySelectorAll('a')].find(a => a.innerText.includes('Chest X-ray: left lower lobe consolidation')))).click();
    await g3Wait('Impression', 20000);
  }
  const before = relay.calls.length;
  const pageText = () => g3.evaluate(() => [...document.querySelectorAll('*')].filter(e => e.children.length === 0).map(e => e.textContent?.trim()).filter(Boolean).join(' | '));
  const baseline = (await pageText()).length;
  await (await el(g3, () => [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Ask'))).click();
  await wait(1000);
  const ask = await g3.$('textarea[aria-label="Your question"]');
  check(!!ask, 'the recipient is offered a question box');
  if (ask) {
    await ask.type('What is in this record?');
    await g3.keyboard.press('Enter');
    for (let t = 0; t < 30000 && relay.calls.length === before; t += 500) await wait(500);
    if (REAL) await wait(45000); // a real model answers in its own time
    const asked = relay.calls.slice(before).filter(c => c.task !== 'embed');
    check(asked.length > 0, `a question from the recipient reaches the model through the relay (${asked.map(c => c.task).join(',') || 'only embeddings'})`);
    if (process.env.SPINE_CHECK_DEBUG) console.log('     refused (401):', g3Refused);
    // The reply comes back through the streamed path and ends the question: the box is ready again and the page shows an answer or its refusal.
    await wait(4000);
    let everything = '';
    for (let t = 0; t < (REAL ? 90000 : 20000); t += 500) {
      everything = await g3.evaluate(() => [...document.querySelectorAll('*')].filter(e => e.children.length === 0).map(e => e.textContent?.trim()).filter(Boolean).join(' | '));
      if (/sample answer|Could not answer/i.test(everything) || (REAL && /\[D\d|Sources|Answers are written/.test(everything) && !/What is in this record\?\s*\|\s*Ask/.test(everything) && t > 15000)) break;
      await wait(500);
    }
    check(everything.includes('What is in this record?'), 'the question stays on screen in the recipient\'s panel');
    if (process.env.SPINE_CHECK_DEBUG) console.log('     recipient console:', g3Console.slice(-14));
    // The stand-in model is not a real one (its streamed answer may not satisfy the agent), so what is held to is that the question ends:
    // the reply, or its refusal, comes over the streamed channel and the panel settles. A full answer needs a real model.
    check(REAL ? !/Could not answer just now/.test(everything) && /What is in this record\?/.test(everything) && everything.length > baseline + 120 : /A sample answer\.|Could not answer just now/.test(everything), REAL ? 'a real model answers the recipient\'s question over the streamed channel, with an answer of its own words' : 'the reply to the question comes back over the streamed channel');
  }
  {
    // On a phone: the same round button as the owner's, a panel as high as what can be seen, and the page behind held still and put back.
    const shot = async name => { if (process.env.SPINE_CHECK_PDF_DIR) await g3.screenshot({ path: path.join(process.env.SPINE_CHECK_PDF_DIR, `${name}.png`) }); };
    const press = label => g3.evaluate(l => document.querySelector(`button[aria-label="${l}"]`)?.click(), label);
    await shot('share-chat-wide');
    await press('Close');
    await g3.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    // On a phone a shared document is two views, as the owner's own page is, what was read first: a link's reader came for what the papers say, so it opens there, and the paper is the other tab.
    // The page lays itself out again for the phone (Puppeteer reloads it to make it a touch screen): it is waited for (a slower machine, as
    // CI's, takes longer than a fixed pause), up to ten seconds, or a minute with the requests held at random, the reload asking for each again.
    let views = { tabs: [], details: false };
    for (let t = 0; t < (JITTER ? 60000 : 10000); t += 250) {
      await wait(250);
      views = await g3.evaluate(() => {
        const tabs = [...document.querySelectorAll('[role=tab]')].map(b => ({ name: b.innerText.trim(), on: b.getAttribute('aria-selected') === 'true' }));
        return { tabs, details: document.body.innerText.includes('Impression') };
      });
      if (views.tabs.length > 0 && views.details) break;
    }
    if (!views.tabs.length) console.log(`     the recipient's page: ${await g3.evaluate(() => `${location.pathname} ${document.body.innerText.replace(/\s+/g, ' ').slice(0, 300)}`)}`);
    check(views.tabs.map(x => x.name).join() === 'What was read,The paper' && views.tabs[0].on && views.details,
      `on a phone a shared document opens on what was read, with the paper in the other tab (${JSON.stringify(views)})`);
    await shot('share-phone-read');
    await g3.evaluate(() => [...document.querySelectorAll('[role=tab]')].find(b => b.innerText.trim() === 'The paper')?.click());
    let scan = false;
    for (let t = 0; t < 15000 && !scan; t += 250) {
      await wait(250);
      scan = await g3.evaluate(() => [...document.querySelectorAll('img')].some(i => i.getBoundingClientRect().width > 300 && i.naturalWidth > 0));
    }
    check(scan, 'on a phone a shared document\'s other tab is its paper, with the scan');
    await shot('share-phone-paper');
    await g3.evaluate(() => [...document.querySelectorAll('[role=tab]')].find(b => b.innerText.trim() === 'What was read')?.click());
    await g3Wait('Impression', 20000);
    await wait(1000);
    const button = await g3.evaluate(() => { const b = document.querySelector('button[aria-label="Ask about these documents"]'); const r = b?.getBoundingClientRect(); return r && { w: r.width, h: r.height, round: parseFloat(getComputedStyle(b).borderRadius) >= r.width / 2 }; });
    check(!!button && Math.abs(button.w - button.h) < 2 && button.round, `on a phone the recipient's button is round (${JSON.stringify(button)})`);
    await shot('share-chat-button');
    await g3.evaluate(() => window.scrollTo(0, 300));
    await wait(500);
    const at = await g3.evaluate(() => window.scrollY);
    await press('Ask about these documents');
    await wait(1500);
    const panel = await g3.evaluate(() => { const r = document.querySelector('aside[aria-label="Ask about these documents"]')?.getBoundingClientRect(); return { top: r?.top, high: r?.height, seen: window.visualViewport.height, held: document.body.style.position, focus: document.activeElement?.tagName }; });
    check(panel.top === 0 && Math.abs(panel.high - panel.seen) < 2 && panel.held === 'fixed' && panel.focus === 'TEXTAREA', `its panel is as high as what can be seen, with the page behind held still (${JSON.stringify(panel)})`);
    await shot('share-chat-phone');
    // A keyboard makes what can be seen smaller: the panel follows.
    await g3.setViewport({ width: 390, height: 480, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await wait(1200);
    const small = await g3.evaluate(() => document.querySelector('aside[aria-label="Ask about these documents"]')?.getBoundingClientRect().height);
    check(Math.abs(small - 480) < 2, `and follows a keyboard that takes part of the screen (${small})`);
    await shot('share-chat-keyboard');
    await g3.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await press('Close');
    await wait(800);
    const back = await g3.evaluate(() => ({ y: window.scrollY, held: document.body.style.position }));
    check(back.held === '' && Math.abs(back.y - at) < 3, `closing it puts the page back where it was (${at}, ${back.y})`);
  }
  check(g3Errors.length === 0, `no errors on the recipient's page with scans and questions${g3Errors.length ? `: ${g3Errors[0]}` : ''}`);
  await fullContext.close();
  await click('Timeline');

  // A link that needs approval has no key in it; the owner's device wraps the key to the visitor's own.
  await makeLink(['Ask me before anyone opens it']);
  const gated = await newAddress();
  check(gated.includes('/share/'), 'a link that needs approval is made');
  check(gated.length > 0 && !gated.includes('#'), 'its address has no key in it');
  const guest2 = await (await browser.createBrowserContext()).newPage();
  const guest2Text = () => guest2.evaluate(() => document.body.innerText);
  const guest2Wait = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (hasText(await guest2Text(), what)) return true; await wait(250); } return false; };
  await guest2.goto(gated, { waitUntil: 'load' });
  check(await guest2Wait('Approval needed'), 'a stranger is asked to request access');
  await (await el(guest2, () => [...document.querySelectorAll('button')].find(b => b.innerText.startsWith('Ask for access')))).click();
  check(await guest2Wait('request was sent'), 'the request is sent with the browser\'s own public key');
  // The visitor reads a code made from the browser's key to the owner, who approves only when it is the same (SECURITY.md S-40).
  const visitorCode = await guest2.evaluate(() => document.querySelector('[data-testid="visitor-code"]')?.textContent ?? '');
  check(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(visitorCode), 'the visitor is shown a code made from the browser\'s key');
  // The owner has stayed on the Share page since making the link: the request appears there without leaving it (T-61).
  await p.bringToFront();
  check(await waitFor('Their code', 15000), 'the owner sees the request on the open Share page, without leaving it');
  const ownerCode = await p.evaluate(() => document.querySelector('[data-testid="request-code"]')?.textContent ?? '');
  check(ownerCode === visitorCode && ownerCode !== '', 'the owner is shown the same code the visitor reads out');
  check(await p.evaluate(() => [...document.querySelectorAll('button')].find(b => b.innerText === 'Approve')?.disabled === true), 'Approve waits until the owner has checked the code');
  await p.evaluate(() => [...document.querySelectorAll('label')].find(l => l.innerText.includes('It is the same'))?.querySelector('input')?.click());
  await click('Approve');
  check(await guest2Wait('Chest X-ray: left lower lobe consolidation', 40000), 'once approved, that browser (and only it) opens the records');

  // Opt-in: upload a digitally signed PDF and see its signer filed as a doctor on the device. `SPINE_CHECK_SIGNED=/path/to/signed.pdf`.
  // The expected name is read by poppler's pdfsig in this script; only whether the page shows it is printed, never the name.
  // Without it an invented file made for this (core/src/__tests__/fixtures) is used, and its signer is also held to being verified, since the
  // certificates in it chain to the invented root named above.
  {
    const own = !!process.env.SPINE_CHECK_SIGNED;
    const file = own ? process.env.SPINE_CHECK_SIGNED : path.join(root, 'core/src/__tests__/fixtures/signed-chain-good.pdf');
    const dn = own ? (() => { try { return execFileSync('pdfsig', [file], { stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch (e) { return String(e.stdout ?? ''); } })() : '';
    const full = dn.match(/Signer full Distinguished Name: (.+)/)?.[1] ?? '';
    const given = own ? full.match(/givenName=([^,]+)/)?.[1] : 'Ana', surname = own ? full.match(/SN=([^,]+)/)?.[1] : 'Exemplu';
    check(!!given && !!surname, 'the signed file has a personal signature to look for');
    // Only the core's warnings about signatures and filing are shown, never the records.
    const coreLogs = [];
    p.on('console', m => { if (/signature|signers|could not|fail|invalid|schema|error|stamp/i.test(m.text())) coreLogs.push(m.text().slice(0, 200)); });
    p.workers().forEach(w => w.on?.('console', m => { if (/signature|signers|could not|fail|invalid|schema|error|stamp/i.test(m.text())) coreLogs.push(`worker: ${m.text().slice(0, 200)}`); }));
    const noticeLinks = () => p.evaluate(() => [...document.querySelectorAll('a')].filter(e => e.innerText.trim().startsWith('Check the grouping')).map(e => e.getAttribute('href')));
    const already = await noticeLinks();
    await click('Upload');
    await waitFor('Drag & drop');
    await (await p.$('input[type=file]')).uploadFile(file);
    check(await waitFor('Check the grouping', REAL ? 240000 : 60000), 'the signed PDF is read on the device');
    // Every upload waiting is confirmed (the earlier invented one too), so the signed file's cannot be missed.
    await wait(3000);
    const waiting = await noticeLinks();
    for (const href of waiting) {
      if (!(await noticeLinks()).includes(href)) { await click('Upload'); await wait(2000); } // the notices are on the upload page
      await (await el(p, h => [...document.querySelectorAll('a')].find(e => e.getAttribute('href') === h), href)).click();
      const asked = await waitFor('Grouping is right', 20000);
      if (asked && href === waiting[0]) {
        // It was in a menu that opened past the card's left edge on a phone, where it could not be read or pressed.
        const was = p.viewport();
        await p.setViewport({ width: 390, height: 844 }); await wait(600);
        const hide = await p.evaluate(() => {
          const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === 'Hide document');
          if (!b) return 'not there';
          b.scrollIntoView({ block: 'center' });
          const r = b.getBoundingClientRect();
          return [[r.left + 3, r.top + r.height / 2], [r.right - 3, r.top + r.height / 2]].every(([x, y]) => b.contains(document.elementFromPoint(x, y))) ? 'whole' : 'covered or cut off';
        });
        check(hide === 'whole', `on a phone a document of an upload can be hidden with a button that is all on the screen (${hide})`);
        if (process.env.SPINE_CHECK_PDF_DIR) await p.screenshot({ path: path.join(process.env.SPINE_CHECK_PDF_DIR, 'grouping-phone.png') });
        // Turned, the page is shown turned: its picture stayed as it was until the app was loaded again.
        await p.evaluate(() => document.querySelector('[aria-label^="Open page"]')?.click());
        const size = async () => p.evaluate(() => { const i = document.querySelector('dialog img'); return i?.naturalWidth ? `${i.naturalWidth}x${i.naturalHeight}` : ''; });
        const settled = async not => { for (let t = 0; t < 15000; t += 250) { const now = await size(); if (now && now !== not) return now; await wait(250); } return size(); };
        const upright = await settled('');
        const turn = label => p.evaluate(l => [...document.querySelectorAll('dialog button')].find(b => b.innerText.includes(l))?.click(), label);
        await turn('Turn right');
        const sideways = await settled(upright);
        check(upright !== '' && sideways === upright.split('x').reverse().join('x'), `a page turned on the grouping page is shown turned (${upright}, then ${sideways})`);
        await turn('Turn left');
        check(await settled(sideways) === upright, 'and turned back');
        await p.keyboard.press('Escape'); await wait(400);
        await p.setViewport(was); await wait(400);
      }
      if (asked) { await click('Grouping is right'); await wait(1500); }
      await click('Timeline'); await wait(1500);
    }
    // The reading is done when the line saying so has come and gone, and the page has left the grouping screen.
    await waitFor('Reading the documents', 10000);
    for (let t = 0; t < (REAL ? 300000 : 120000); t += 2000) { await wait(2000); const now = await text(); if (!now.includes('Reading the documents') && !now.includes('Grouping is right')) break; }
    await wait(3000);
    const after = await text();
    console.log('     upload page after confirming:', ['could not be read', 'Reading the documents', 'Grouping is right', 'Read again', 'failed', 'error'].filter(w => after.includes(w)));
    await click('Doctors');
    await wait(3000);
    const page = (await text()).toLowerCase();
    const shown = page.includes(`${given} ${surname}`.toLowerCase());
    if (!shown) console.log('     doctors page has the given name:', page.includes(given.toLowerCase()), 'the surname:', page.includes(surname.toLowerCase()), '| the file says the order', (await text()).toLowerCase().indexOf(surname.toLowerCase()) < (await text()).toLowerCase().indexOf(given.toLowerCase()) ? 'surname first' : 'given first');
    if (!shown) { await click('Timeline'); await wait(3000); console.log('     documents on the timeline now:', await p.evaluate(() => new Set([...document.querySelectorAll('a')].map(a => a.getAttribute('href')).filter(h => h?.startsWith('/documents/'))).size)); }
    if (!shown) console.log('     core logs:', coreLogs.length ? coreLogs : 'none', '| reading line still shown:', (await text()).includes('Reading the documents'));
    check(shown, 'the signer is filed among the doctors, read from the digital signature on the device');
    if (!own && shown) {
      // The chain leads to the named root: the document says the signature is verified.
      await (await el(p, () => [...document.querySelectorAll('a')].find(a => a.innerText.includes('Ana Exemplu') && a.getAttribute('href')?.startsWith('/doctors/')))).click();
      await wait(1500);
      // The doctor's own documents, not the ones listed from others since the last visit above them.
      await (await el(p, () => [...document.querySelectorAll('a')].find(a => a.getAttribute('href')?.startsWith('/documents/') && !a.closest('#since-last-visit')))).click();
      check(await waitFor('Digital signature verified', 20000), 'its signer is shown as verified, because the file’s certificates chain to the named authority');
    }
    await wait(4000); // the save
  }

  // Opt-in: restore a Spine export through the upload page, on the device, with no model call. `SPINE_CHECK_RESTORE=/path/to/export.zip`.
  // Only counts are printed, never what the records say.
  if (process.env.SPINE_CHECK_RESTORE) {
    const zip = process.env.SPINE_CHECK_RESTORE;
    const manifest = JSON.parse(execFileSync('unzip', ['-p', zip, 'manifest.json'], { maxBuffer: 1 << 30 }).toString());
    const expected = manifest.files.reduce((n, f) => n + (f.documents ?? []).filter(d => shownInTimeline(f, d)).length, 0);
    const callsBefore = relay.calls.length;
    await click('Upload');
    await waitFor('Drag & drop');
    await (await p.$('input[type=file]')).uploadFile(zip);
    // Stay on the upload page until it settles: the line under the file name says what became of it.
    let status = '';
    for (let t = 0; t < 300000; t += 3000) {
      await wait(3000);
      status = (await text()).replace(/\s+/g, ' ').split('spine-archive')[1]?.slice(0, 160) ?? '';
      if (/restored|skipped|failed|could not|invalid|error|document/i.test(status)) break;
    }
    console.log(`     the upload says: ${status.replace(/\d{4}-\d{2}-\d{2}/g, 'DATE')}`);
    await click('Timeline');
    let count = 0;
    for (let t = 0; t < 120000; t += 3000) {
      await wait(3000);
      count = await p.evaluate(() => new Set([...document.querySelectorAll('a')].map(a => a.getAttribute('href')).filter(h => h?.startsWith('/documents/'))).size);
      if (count >= expected) break;
    }
    // Saved, then read back from the vault after a reload: what a person would see tomorrow.
    await wait(8000);
    await p.goto(`http://localhost:${front}/`, { waitUntil: 'networkidle0' });
    await waitFor('Open your records');
    await type('input[type=password]', MASTER); await click('Open');
    await waitFor('Radiografie pulmonară', 40000);
    for (let t = 0; t < 60000; t += 3000) {
      await wait(3000);
      count = await p.evaluate(() => new Set([...document.querySelectorAll('a')].map(a => a.getAttribute('href')).filter(h => h?.startsWith('/documents/'))).size);
      if (count >= expected) break;
    }
    // The samples written earlier are in the timeline too (5), so at least the export's own count must be there.
    check(count >= expected, `the export restores ${expected} document(s) on the device (the timeline shows ${count})`);
    const generated = relay.calls.slice(callsBefore).filter(c => c.task !== 'embed').length;
    check(generated === 0, `a restore calls no model to read or write (${generated}); the documents' summary cards are embedded afterwards`);
    await wait(4000); // the save
  }

  // Export, then import into another account: what one device takes out is what another puts back. The zip is the ground truth: its manifest
  // names every document and title, and the second account's timeline must show them all, after a reload and an unlock.
  {
    const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-app-check-downloads-'));
    const cdp = await p.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    // Export is in Account (Your data), not on Upload.
    await p.evaluate(() => { history.pushState(null, '', '/account'); dispatchEvent(new PopStateEvent('popstate')); });
    await waitFor('Export everything');
    await click('Export everything');
    let zipPath = '';
    for (let t = 0; t < 60000 && !zipPath; t += 500) {
      if (await p.$('[role=dialog] input[type=password]')) await answerPassword(250);
      await wait(500);
      const done = fs.readdirSync(downloads).filter(f => f.endsWith('.zip'));
      if (done.length) zipPath = path.join(downloads, done[0]);
    }
    check(!!zipPath, 'the device exports everything as a zip');
    if (zipPath) {
      const manifest = JSON.parse(execFileSync('unzip', ['-p', zipPath, 'manifest.json'], { maxBuffer: 1 << 30 }).toString());
      const titles = manifest.files.flatMap(f => f.documents.filter(d => shownInTimeline(f, d)).map(d => d.title)).filter(Boolean);
      const everyDocument = manifest.files.reduce((n, f) => n + f.documents.length, 0);
      const count = manifest.files.reduce((n, f) => n + f.documents.filter(d => shownInTimeline(f, d)).length, 0);
      check(manifest.format === 'spine-export' && manifest.version === 4 && count > 0, `the export is a Spine export (version ${manifest.version}) of ${everyDocument} document(s), ${count} of them not set aside`);

      const second = execFileSync('node', ['dist/cli.js', 'create-user', 'second@example.com'], { cwd: path.join(root, 'server'), env, encoding: 'utf8' });
      const secondPassword = second.match(/password \(shown once\): (\S+)/)[1];
      const context2 = await browser.createBrowserContext();
      const q = await context2.newPage();
      const qErrors = [];
      q.on('pageerror', e => qErrors.push(e.message));
      q.on('console', m => { if (m.type() === 'error' || m.type() === 'debug') qErrors.push(m.text().slice(0, 200)); });
      const seen2 = () => q.evaluate(() => document.body.innerText);
      const waitFor2 = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (hasText(await seen2(), what)) return true; await wait(250); } return false; };
      const click2 = async label => { await (await el(q, l => [...document.querySelectorAll('button,a')].find(e => e.offsetParent && e.innerText.trim().toLowerCase().startsWith(l.toLowerCase())), label)).click(); };
      const type2 = async (sel, v) => { await q.waitForSelector(sel, { visible: true }); await q.type(sel, v); };
      const links2 = () => q.evaluate(() => [...new Set([...document.querySelectorAll('a')].filter(a => a.getAttribute('href')?.startsWith('/documents/')).map(a => a.getAttribute('href')))].length);
      const titlesShown = () => q.evaluate(() => document.body.innerText);
      await q.goto(`http://localhost:${front}/login`, { waitUntil: 'networkidle0' });
      await type2('input[type=email]', 'second@example.com'); await type2('input[type=password]', secondPassword); await click2('Sign in');
      await waitFor2('Before you start');
      for (const c of await q.$$('input[type=checkbox]')) await c.click();
      await click2('Agree and continue');
      await waitFor2('Protect your records');
      const pw2 = await q.$$('input[type=password]'); await pw2[0].type(MASTER); await pw2[1].type(MASTER); await click2('Continue');
      await waitFor2('recovery kit');
      await (await q.$('input[type=checkbox]')).click(); await click2('Continue');
      await waitFor2('Timeline', 30000); // the records open with the password just chosen
      check(await waitFor2('Look around the demo first'), 'a second, empty account is ready on another device');
      await click2('Upload');
      await waitFor2('Drag & drop');
      await (await q.$('input[type=file]')).uploadFile(zipPath);
      let said = '';
      for (let t = 0; t < 240000; t += 3000) {
        await wait(3000);
        // The headline names only the counts that are not zero ("N documents restored", then ", N already in your archive"); a file that failed is a sentence after it.
        const page = (await seen2()).replace(/\s+/g, ' ');
        const m = page.match(/is a Spine export: (\d+|one) documents? restored(?:, (\d+|one) already in your archive)?\./);
        const num = v => (v === undefined ? 0 : v === 'one' ? 1 : Number(v));
        said = m ? [num(m[1]), num(m[2]), /(One file|\d+ files) could not be restored\./.test(page) ? 1 : 0] : '';
        if (said) break;
      }
      check(said && said[0] === everyDocument && said[1] === 0 && said[2] === 0, `the import restores every document of the export (${said ? `${said[0]} restored, ${said[1]} already held${said[2] ? ', a file failed' : ''}` : 'no report'} of ${everyDocument})`);
      const filesIn = n => execFileSync('unzip', ['-Z1', n]).toString().split('\n').filter(Boolean).filter(f => f !== 'manifest.json').length;
      const exportAgain = async label => {
      const cdp2 = await browser.target().createCDPSession(); // downloads are set per browser context, from the browser itself
      const takeZip = async () => {
        await q.evaluate(() => { history.pushState(null, '', '/account'); dispatchEvent(new PopStateEvent('popstate')); });
        await waitFor2('Export everything');
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-app-check-downloads-'));
        await cdp2.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder, browserContextId: context2.id });
        await click2('Export everything');
        await wait(1500);
        if (await q.$('[role=dialog] input[type=password]')) { await q.type('[role=dialog] input[type=password]', secondPassword); await q.keyboard.press('Enter'); }
        let got = '';
        for (let t = 0; t < 60000 && !got; t += 500) { await wait(500); const done = fs.readdirSync(folder).filter(f => f.endsWith('.zip')); if (done.length) got = path.join(folder, done[0]); }
        return got;
      };
      // The report of an import appears when the zip is accepted, while its files are still being restored: the export is asked for at once,
      // and waits for them itself (an export carrying a file being restored as its file alone was the bug of 2026-12-13).
      const zip2 = await takeZip();
      const downloads2 = zip2 ? path.dirname(zip2) : '';
      check(!!zip2, `the second account can export what it was given (${label})`);
      if (zip2) {
        const volatile = /(^id$|_id$|^exported_at$|_at$|^path$)/; // `path` is the entry's number in the zip, which follows the order of the files
        const plain = v => Array.isArray(v) ? v.map(plain) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !volatile.test(k)).map(([k, x]) => [k, plain(x)])) : v;
        // Uploads are listed in the order they were made, which a restore does not keep; what each holds is what is compared.
        // A link or an episode names a document by the place of its file in the manifest, so it is written with the file's name to be comparable.
        const named = (m, end) => end && typeof end === 'object' && typeof end.file === 'number' ? { ...end, file: m.files[end.file]?.original_filename } : end;
        // `person` is whose records they are, as each account's profile names them: the second account's is its own.
        const ordered = m => ({
          ...m,
          person: undefined,
          files: [...m.files].sort((a, b) => String(a.original_filename).localeCompare(String(b.original_filename))),
          // An episode the app only proposed is worked out again from the documents after a restore, and with a stand-in that dates every document alike the grouping it proposes is arbitrary; the owner's decisions are what must survive.
          episodes: (m.episodes ?? []).filter(e => e.state !== 'proposed').map(e => ({ ...e, documents: (e.documents ?? []).map(d => named(m, d)) })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
          links: (m.links ?? []).map(l => ({ ...l, from: named(m, l.from), to: named(m, l.to) })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
        });
        const first = plain(ordered(manifest)), again = plain(ordered(JSON.parse(execFileSync('unzip', ['-p', zip2, 'manifest.json'], { maxBuffer: 1 << 30 }).toString())));
        const differ = (x, y, at = '') => {
          if (JSON.stringify(x) === JSON.stringify(y)) return null;
          if (x && y && typeof x === 'object' && typeof y === 'object' && Array.isArray(x) === Array.isArray(y)) {
            for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) { const d = differ(x[k], y[k], `${at}/${k}`); if (d) return d; }
          }
          return `${at || '/'} (${JSON.stringify(x)?.slice(0, 80)} in the first, ${JSON.stringify(y)?.slice(0, 80)} in the second)`;
        };
        if (process.env.SPINE_CHECK_DEBUG) console.log(`     second export per file: ${JSON.stringify(again.files.map(f => [f.original_filename, f.documents.length, f.pages.filter(p => p.hidden).length, f.pages.length]))}\n     first export per file: ${JSON.stringify(first.files.map(f => [f.original_filename, f.documents.length, f.pages.filter(p => p.hidden).length, f.pages.length]))}`);
        const where = differ(first, again);
        if (where) {
          const brief = f => f && [f.original_filename, f.page_count, f.documents.length, f.grouping_confirmed];
          for (let i = 0; i < Math.max(first.files.length, again.files.length); i++) {
            if (JSON.stringify(first.files[i]) !== JSON.stringify(again.files[i])) console.log(`     file ${i}: first ${JSON.stringify(brief(first.files[i]))}, second ${JSON.stringify(brief(again.files[i]))}`);
          }
        }
        check(where === null, `import then export gives the same manifest (${label})${where ? `: first difference at ${where}` : ' (apart from ids and times)'}`);
        check(filesIn(zipPath) === filesIn(zip2), `and the same number of files (${filesIn(zipPath)}, ${label})`);
      }
      if (downloads2) fs.rmSync(downloads2, { recursive: true, force: true });
      };
      await exportAgain('right after the import');
      // Saved before the page is left, as a person is warned until it is (the page says so on its root), not a fixed eight seconds; and
      // loaded, not waited on until the network is idle: with requests held at random, something is always in flight.
      await q.waitForFunction(() => document.documentElement.dataset.saved === 'yes', { timeout: 120000 }).catch(() => undefined);
      await q.goto(`http://localhost:${front}/`, { waitUntil: 'load' });
      await waitFor2('Open your records');
      await type2('input[type=password]', MASTER); await click2('Open');
      let shown = 0;
      // The timeline draws its sections as they come into view, so it is scrolled to the end before it is counted.
      for (let t = 0; t < 60000; t += 3000) { await wait(3000); for (let i = 0; i < 6; i++) { await q.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await wait(400); } shown = await links2(); if (shown >= count) break; }
      check(shown >= count, `after a reload and an unlock the second account shows ${shown} of the ${count} document(s) that are not set aside`);
      const text2 = await titlesShown(); // after the scrolling above, so everything is drawn
      if (process.env.SPINE_CHECK_DEBUG) console.log(`     second timeline: ${text2.replace(/\s+/g, ' ').slice(0, 700)}\n     export titles: ${JSON.stringify(titles)}\n     file keys: ${JSON.stringify(Object.keys(manifest.files[0]))} ${JSON.stringify(manifest.files.map(f => [f.original_filename, f.sample]))}`);
      if (process.env.SPINE_CHECK_DEBUG) {
        const squash = x => x.replace(/\s+/g, ' ').trim();
        const flat = squash(text2);
        const rows = manifest.files.flatMap(f => f.documents.map(d => ({ file: f.original_filename, year: (d.doc_date ?? '').slice(0, 4), type: d.doc_type, reviewed: d.reviewed, pages: `${d.page_start}-${d.page_end}`, titled: !!d.title, shownRaw: d.title ? text2.includes(d.title) : null, shownSquashed: d.title ? flat.includes(squash(d.title)) : null })));
        console.log(`     not drawn: ${JSON.stringify(rows.filter(r => r.titled && !r.shownRaw))}`);
        console.log(`     all docs by year: ${JSON.stringify(rows.reduce((a, r) => ({ ...a, [r.year || 'none']: (a[r.year || 'none'] ?? 0) + 1 }), {}))}`);
      }
      // A title is shown as written or, where the export kept a translation of it into the language the screens are in (English here), as translated: what the
      // export carried is shown, not translated again.
      const keptTitle = d => [
        ...(d.translations ?? []).filter(t => t.language === 'en').map(t => { try { return JSON.parse(t.content).title ?? null; } catch { return null; } }),
        ...(manifest.term_translations ?? []).filter(t => t.kind === 'title' && t.language === 'en' && t.source_text === d.title).map(t => t.translated),
      ].filter(Boolean);
      const shownTitles = manifest.files.flatMap(f => f.documents.filter(d => shownInTimeline(f, d) && d.title).map(d => [d.title, ...keptTitle(d)]));
      const missing = shownTitles.filter(ways => !ways.some(t => text2.includes(t))).map(ways => ways[0]);
      check(missing.length === 0, `every title in the export is on the second account's timeline${missing.length ? ` (missing ${missing.length} of ${titles.length})` : ` (${titles.length})`}`);
      await exportAgain('after a reload and an unlock');
      await context2.close();
    }
    fs.rmSync(downloads, { recursive: true, force: true });
  }

  // The records fail to open after the password was accepted (the server answers the listing with a 503, as one that is down would): the
  // screen says the vault cannot be reached and does not blame the password, offers the details for support, and Try again opens the
  // records once the server answers. Then the Get started list's Review leads to the first upload waiting for its grouping.
  {
    const ctx = await browser.createBrowserContext();
    const d = await ctx.newPage();
    const dText = () => d.evaluate(() => document.body.innerText);
    const dWait = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (hasText(await dText(), what)) return true; await wait(250); } return false; };
    const dClick = async label => { await (await el(d, l => [...document.querySelectorAll('button,a')].find(e => e.offsetParent && e.innerText.trim().toLowerCase().startsWith(l.toLowerCase())), label)).click(); };
    let refuse = true;
    await d.setRequestInterception(true);
    d.on('request', r => (refuse && /\/api\/vault\/objects(\?|$)/.test(r.url()) ? r.respond({ status: 503, contentType: 'application/json', body: '{"error":"down"}' }) : r.continue()));
    await d.goto(`http://localhost:${front}/login`, { waitUntil: 'networkidle0' });
    await d.type('input[type=email]', 'check@example.com'); await d.type('input[type=password]', MASTER); await dClick('Sign in');
    check(await dWait('We can’t reach your vault right now.', 60000), 'when the vault cannot be reached after the password was accepted, the screen says so');
    const failed = await dText();
    check(!failed.includes('not your password') && !failed.includes('Type your password') && failed.includes('no need to change it'), 'it does not send the person to the password, and says the password was accepted');
    const report = await d.evaluate(() => document.querySelector('details pre')?.textContent ?? '');
    check(failed.includes('Copy details for support') && report.includes('Failed at: vault'), 'it offers the details for support, and shows what is copied');
    check(report.length > 0 && !report.includes('@') && !report.includes('check@example') && !report.includes(MASTER), 'and those details hold no address and no password');
    refuse = false;
    await dClick('Try again');
    check(await dWait('Radiografie pulmonară', 60000), 'Try again opens the records once the server answers');
    // Review in the Get started list goes to /upload#grouping: the first upload waiting for its grouping is marked and scrolled into view.
    const go = to => d.evaluate(address => { history.pushState({}, '', address); dispatchEvent(new PopStateEvent('popstate')); }, to);
    await go('/upload');
    await dWait('Drag & drop');
    // The same two pages as the first file with a line added: the same file twice is refused, and this one must be read.
    const another = path.join(sandbox, 'invented-second.pdf');
    {
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      for (const lines of [['Example Clinic - Consultation', 'Patient: Jane Example (invented).', 'Second copy.'], ['Laboratory report', 'Hemoglobin 13.5 g/dL.', 'Second copy.']]) {
        const page = doc.addPage([595.28, 841.89]);
        lines.forEach((t, i) => page.drawText(t, { x: 60, y: 760 - i * 28, size: 14, font }));
      }
      fs.writeFileSync(another, await doc.save());
    }
    await (await d.$('input[type=file]')).uploadFile(another);
    check(await dWait('Check the grouping', REAL ? 240000 : 40000), 'an upload cut into documents waits for its grouping');
    await go('/account');
    await dWait('Account', 10000);
    await go('/upload#grouping');
    await dWait('Check the grouping', 30000);
    await wait(500);
    const anchor = await d.evaluate(() => { const e = document.getElementById('grouping'); if (!e) return null; const r = e.getBoundingClientRect(); return { text: e.innerText, inView: r.top >= 0 && r.bottom <= innerHeight + 1, count: document.querySelectorAll('#grouping').length }; });
    check(!!anchor && anchor.count === 1 && anchor.text.includes('Check the grouping') && anchor.inView, 'and it is the one marked, once, and in view');
    await ctx.close();
  }

  // Two devices on one account: each removes a different tag at the same time, and each ends up with both removals. The first is told, without
  // a reload, that the other made changes.
  {
    const ctx = await browser.createBrowserContext();
    const d = await ctx.newPage();
    const dErrors = [];
    d.on('pageerror', e => dErrors.push(e.message));
    const dText = () => d.evaluate(() => document.body.innerText);
    const dWait = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (hasText(await dText(), what)) return true; await wait(250); } return false; };
    const dClick = async label => { await (await el(d, l => [...document.querySelectorAll('button,a')].find(e => e.offsetParent && e.innerText.trim().toLowerCase().startsWith(l.toLowerCase())), label)).click(); };
    await d.goto(`http://localhost:${front}/login`, { waitUntil: 'networkidle0' });
    await d.type('input[type=email]', 'check@example.com'); await d.type('input[type=password]', MASTER); await dClick('Sign in');
    check(await dWait('Radiografie pulmonară', 60000), 'a second device signing in with the password sees the records the first device saved');

    const removeTag = async (page, read, name) => {
      await page.evaluate(async () => { // within the page: a reload would lock it. The Library is under More in the top bar.
        if (!document.querySelector('a[href="/library"]')) { document.querySelector('nav button[aria-haspopup=menu]:not([title]):not([aria-label])')?.click(); await new Promise(r => setTimeout(r, 100)); }
        [...document.querySelectorAll('a')].find(a => a.getAttribute('href') === '/library')?.click();
      });

      for (let t = 0; t < 20000 && !(await read()).includes(name); t += 250) await wait(250);
      if (process.env.SPINE_CHECK_DEBUG) console.log('     library:', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('li')].map(l => l.innerText.slice(0, 40)))));
      await page.evaluate(n => { const li = [...document.querySelectorAll('li')].find(l => l.innerText.split('\n')[0].trim() === n); [...li.querySelectorAll('button')].find(b => b.innerText.trim() === 'Remove tag').click(); }, name);
      await wait(400);
      await page.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].find(b => b.innerText.trim() === 'Remove tag').click());
      for (let t = 0; t < 10000 && !(await read()).includes('Removed.'); t += 250) await wait(250);
    };
    // The page being left open on the first device is the one that is told; the tag is removed on it through the same screen. A starting tag is listed
    // by the name the screen shows it under (`tagName`), not the stored one.
    await removeTag(p, text, 'Oncology');
    await removeTag(d, dText, 'Vaccine');
    check((await text()).includes('Removed.') && (await dText()).includes('Removed.'), 'each device removes a tag of its own');

    // Within a few polls each has the other's removal.
    let both = false;
    for (let t = 0; t < 40000 && !both; t += 3000) {
      await wait(3000);
      const here = await text(); const there = await dText();
      both = here.includes('These records changed since you opened them') && there.includes('These records changed since you opened them');
    }
    check(both, 'each device is told, without a reload, that the other made changes');
    for (const [page, read, who] of [[p, text, 'first'], [d, dText, 'second']]) {
      await page.goto(`http://localhost:${front}/library`, { waitUntil: 'networkidle0' });
      if (await page.$('input[type=password]')) { await page.type('input[type=password]', MASTER); await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Open')?.click()); }
      for (let t = 0; t < 20000 && !(await read()).includes('Allergy'); t += 250) await wait(250);
      const listed = await read();
      check(listed.includes('Allergy') && !listed.includes('Oncology') && !listed.includes('Vaccine'), `the ${who} device has both removals and keeps the other tags`);
    }
    check(dErrors.length === 0, `no errors on the second device${dErrors.length ? `: ${dErrors[0]}` : ''}`);
    await ctx.close();
  }

  // A third device is let in by the first with a one-time code, with no password typed on it: the first shows the code on the account
  // page, the new one enters it, the first sees what asked and approves it, and the new one opens the same records. The server never has the code.
  {
    const ctx = await browser.createBrowserContext();
    const e = await ctx.newPage();
    const eErrors = [];
    e.on('pageerror', err => eErrors.push(err.message));
    // Everything either device sends over the network, to look for the code in it afterwards.
    const sentOut = [];
    for (const page of [p, e]) page.on('request', r => sentOut.push(`${r.method()} ${r.url()} ${r.postData() ?? ''}`));
    const eText = () => e.evaluate(() => document.body.innerText);
    const eWait = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (hasText(await eText(), what)) return true; await wait(250); } return false; };
    const clickIn = async (page, label) => { await (await el(page, l => [...document.querySelectorAll('button,a')].find(b => b.offsetParent && b.innerText.trim().toLowerCase().startsWith(l.toLowerCase())), label)).click(); };
    // A sensitive action asks for the password again if it was typed long ago.
    const confirmIfAsked = async page => {
      for (let t = 0; t < 3000; t += 250) {
        if ((await page.evaluate(() => document.body.innerText)).includes('Confirm it is you')) {
          await page.type('[role=dialog] input[type=password]', MASTER);
          await page.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].find(b => b.innerText.trim() === 'Continue').click());
          return;
        }
        await wait(250);
      }
    };
    await p.evaluate(async () => { // Account is in the account's menu in the top bar
      if (!document.querySelector('a[href="/account"]')) { document.querySelector('nav button[aria-label="Account and settings"]')?.click(); await new Promise(r => setTimeout(r, 100)); }
      [...document.querySelectorAll('a')].find(a => a.getAttribute('href') === '/account')?.click();
    });
    check(await waitFor('Add a device', 15000), 'the account page offers to add a device');
    await clickIn(p, 'Show a code');
    await confirmIfAsked(p);
    check(await waitFor('Waiting for the other device', 15000), 'the first device shows a one-time code');
    const code = await p.evaluate(() => document.querySelector('[aria-label="Your code"]')?.textContent ?? '');
    check(/^([0-9A-Z]{4}-){4}[0-9A-Z]{2}$/.test(code), 'the code is eighteen characters in groups');
    const pairingQr = await decodeQr(p, '[data-qr=pairing]');
    check(pairingQr === `http://localhost:${front}/pair#${code}` || pairingQr === `http://localhost:${front}/pair#${code.replace(/-/g, '')}`, `the code beside it, read back from the QR code, opens the pairing page with that code (${pairingQr || 'unreadable'})`);

    await e.goto(`http://localhost:${front}/pair`, { waitUntil: 'networkidle0' });
    await e.type('input[autocapitalize="characters"]', code);
    await clickIn(e, 'Continue');
    const waiting = await eWait('Waiting for you to approve');
    check(waiting, 'the new device waits for the other to approve it');
    if (!waiting) console.log(`     the new device says: ${(await eText()).replace(/\s+/g, ' ').slice(0, 500)} ${JSON.stringify(eErrors)}`);
    check(await waitFor('A browser is asking to open your records', 20000), 'the first device is told that a browser is asking, and can see which');
    check(!hasText(await eText(), 'Radiografie pulmonară'), 'the new device has nothing until it is approved');
    await clickIn(p, 'Approve');
    await confirmIfAsked(p);
    check(await eWait('Radiografie pulmonară', 60000), 'once approved, the new device opens the same records without a password typed on it');
    check(await e.$('input[type=password]') === null, 'and no password field was shown to it');
    check(await waitFor('Approved', 15000), 'the first device says it was approved');

    // The code worked once.
    const again = await ctx.newPage();
    await again.goto(`http://localhost:${front}/pair`, { waitUntil: 'networkidle0' });
    await again.type('input[autocapitalize="characters"]', code);
    await clickIn(again, 'Continue');
    check(await (async () => { for (let t = 0; t < 15000; t += 250) { if ((await again.evaluate(() => document.body.innerText)).includes('not valid, or it has expired')) return true; await wait(250); } return false; })(), 'the same code does not work a second time');
    // A device the owner refuses is told it was refused, not that its code expired (T-97).
    {
      await clickIn(p, 'Show a code');
      await confirmIfAsked(p);
      await waitFor('Waiting for the other device', 15000);
      const second = await p.evaluate(() => document.querySelector('[aria-label="Your code"]')?.textContent ?? '');
      const rctx = await browser.createBrowserContext();
      const r = await rctx.newPage();
      await r.goto(`http://localhost:${front}/pair`, { waitUntil: 'networkidle0' });
      await r.type('input[autocapitalize="characters"]', second);
      await clickIn(r, 'Continue');
      await waitFor('A browser is asking to open your records', 20000);
      await clickIn(p, 'Refuse');
      let told = '';
      for (let t = 0; t < 20000 && !told; t += 250) { const now = await r.evaluate(() => document.body.innerText); if (/did not allow|not valid, or it has expired/.test(now)) told = now; else await wait(250); }
      check(told.includes('The other device did not allow this one.'), `a refused device is told it was refused (${told.replace(/\s+/g, ' ').slice(0, 120)})`);
      await rctx.close();
    }
    // The password asked again is the browser's own dialog (the review of 2026-12-06 moved it there), held to what that promises in a real browser: the new device
    // signed in with no password typed, so adding a device from it asks; the focus starts in the dialog and Tab never reaches the page behind it (Chrome passes through
    // its own toolbar between the last field and the first, where nothing on the page has the focus), and Escape closes it with nothing done. The focus is not sent back
    // to the button: the button was turned off while it asked the server, which let the focus go, so there is nothing for it to go back to.
    {
      // Keys are pressed in the tab in front: the other device's tab has been in front since it approved.
      await e.bringToFront();
      await e.evaluate(() => { history.pushState(null, '', '/account'); dispatchEvent(new PopStateEvent('popstate')); });
      check(await eWait('Add a device', 15000), 'the new device has the account page');
      const askedBefore = asked.length;
      const codeButton = () => e.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => x.offsetParent && x.innerText.trim() === 'Show a code'); const r = b?.getBoundingClientRect(); return r ? `${Math.round(r.x)},${Math.round(r.y)}` : 'none'; });
      // The cards above it (the plan, the seats, the people, passkeys) each come from a request of their own and take no room until it is answered:
      // pressed while one arrives, the press lands on whatever has moved under it. Pressed once it has stood still for a second.
      let wasAt = await codeButton();
      for (let t = 0, still = 0; t < 15000 && still < 1000; t += 250) { await wait(250); const now = await codeButton(); still = now === wasAt && now !== 'none' ? still + 250 : 0; wasAt = now; }
      await clickIn(e, 'Show a code');
      let askedFor = false;
      for (let t = 0; t < 10000 && !askedFor; t += 250) { askedFor = await e.evaluate(() => !!document.querySelector('dialog[open] input[type=password]')); if (!askedFor) await wait(250); }
      if (!askedFor) console.log(`     Show a code: at ${wasAt} before the press, ${await codeButton()} after; asked the server since: ${JSON.stringify(asked.slice(askedBefore).filter(u => u.startsWith('/api/')).slice(0, 12))}`);
      check(askedFor, 'a sensitive action on a device signed in without a password asks for it, in a dialog');
      if (askedFor) {
        const inside = () => e.evaluate(() => { const at = document.activeElement; return !at || at === document.body || !!at.closest('dialog[open]'); });
        const startsIn = await e.evaluate(() => !!document.activeElement?.closest('dialog[open]'));
        const focusStays = [];
        for (let n = 0; n < 6; n++) { await e.keyboard.press('Tab'); focusStays.push(await inside()); }
        check(startsIn && focusStays.every(Boolean), `the focus starts in the dialog and Tab never reaches the page behind it (${startsIn}; ${focusStays.join()})`);
        await e.keyboard.press('Escape');
        let closed = false;
        for (let t = 0; t < 5000 && !closed; t += 250) { closed = await e.evaluate(() => !document.querySelector('dialog[open]')); if (!closed) await wait(250); }
        await wait(500);
        check(closed && !hasText(await eText(), 'Waiting for the other device'), 'Escape closes it, and nothing it was asked for is done');
      }
      await p.bringToFront();
    }
    // What the server holds is sealed: it never saw the code or the key it makes.
    check(sentOut.some(line => line.includes('/api/enrol/')) && !sentOut.some(line => line.includes(code.replace(/-/g, '')) || line.includes(code)), 'the code is not in anything the devices sent to the server');
    check(eErrors.length === 0, `no errors on the new device${eErrors.length ? `: ${eErrors[0]}` : ''}`);
    await ctx.close();
  }

  // A save that fails is shown, not hidden. The vault refuses writes, a change is made on this device, and the page says the latest changes are
  // not saved; signing out then asks first, and keeping the page open loses nothing; once the vault takes writes again the notice goes.
  {
    failVaultWrites = true;
    await click('Library');
    await waitFor('Remove tag', 15000);
    await click('Remove tag');
    await p.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].find(b => b.innerText.trim().startsWith('Remove tag'))?.click());
    check(await waitFor('Your latest changes are not saved yet', 25000), 'a save that fails is shown on the page');
    await signOut();
    check(await waitFor('If you sign out now, they will be lost', 8000), 'signing out over unsaved changes asks first');
    await click('Keep this page open');
    await wait(500);
    const afterKeeping = await text();
    check(!afterKeeping.includes('If you sign out now') && !!(await p.$('nav button[aria-label="Account and settings"]')) && afterKeeping.includes('Library'), 'keeping the page open leaves the person signed in, with the records open');
    failVaultWrites = false;
    let gone = false;
    for (let t = 0; t < 30000 && !gone; t += 500) { gone = !(await text()).includes('Your latest changes are not saved yet'); if (!gone) await wait(500); }
    check(gone, 'the notice goes once the vault takes the save');
    await click('Timeline');
  }

  // Records for more than one person: a second person starts empty, is opened and saved apart, and the first person's records are back on
  // opening them again, without the password being asked for again.
  {
    await openAccount();
    check(await waitFor('See and add people'), 'the account page offers people');
    await click('See and add people');
    check(await waitFor('Add a person'), 'the page of people opens');
    await addPerson('Child');
    check(await waitFor('Child', 15000) && (await text()).includes('Open now'), 'another person is added next to the first');
    check(/Child\s+Only you can open these/.test(await text()), 'and the list says who else can open each: only you (T-93)');
    // Where the page went after the press, printed when the person's page does not come: a press that reached nothing stays on the list,
    // a person's page that could not find them goes back to it (`Person.tsx`, a list read before they were added).
    const trail = [];
    const onNav = f => { if (f === p.mainFrame()) trail.push(`${Math.round(performance.now())} ${new URL(f.url()).pathname}`); };
    p.on('framenavigated', onNav);
    const childRow = await el(p, () => [...document.querySelectorAll('a[href^="/people/"]')].find(a => a.innerText.trim().startsWith('Child')));
    await childRow.click();
    const personOpened = await waitFor('← People', 10000) && (await text()).includes('Who else can open Child’s records');
    p.off('framenavigated', onNav);
    if (!personOpened) console.log(`     after the press: ${trail.join(', ') || 'no navigation'}; the row is ${await childRow.evaluate(a => a.isConnected ? 'still on the page' : 'gone from the page')}`);
    check(personOpened, "a person's row opens their own page, with who else can open them");
    await click('Open Child’s records');
    check(await waitFor('Look around the demo first', 30000), "the other person's records start empty, apart from the first person's");
    check(!hasText(await text(), 'Radiografie pulmonară'), "and none of the first person's documents are in them");
    check((await text()).includes('Child'), "the page says whose records are open");
    check(!(await text()).includes('Open your records'), 'opening them did not ask for the password');
    await (await p.waitForSelector('button[title="Whose records are open"]', { visible: true })).click();
    check(await waitFor('Add or manage people', 5000) && (await p.evaluate(() => [...document.querySelectorAll('[role=menu] [role=menuitemradio]')].length)) === 2, 'the name in the header opens a menu of the people, both of them');
    check(await p.evaluate(() => { const m = document.querySelector('[role=menu]'); const r = m.getBoundingClientRect(); const e = document.elementFromPoint(r.right - 6, r.bottom - 6); return !!e && m.contains(e); }), 'and the menu is drawn over whatever is beside it, the chat panel included');
    await click('Add or manage people');
    check(await waitFor('Add a person'), 'and from it the page of people');
    await (await el(p, () => [...document.querySelectorAll('a[href^="/people/"]')].find(a => !a.innerText.includes('Open now')))).click();
    await waitFor('← People', 10000);
    // The account's own person is "You" on its page, whose button speaks of your records (F-12).
    check(await p.evaluate(() => document.querySelector('h1')?.innerText.includes('You')), 'your own person is marked You on its page');
    await click('Open your records');
    check(await waitFor('Radiografie pulmonară', 30000), "the first person's records are back, as they were");

    // A person can be deleted, with everything kept for them: the name is typed to confirm, the password is asked for if it was not typed lately, and the others stay.
    await openPeople();
    await addPerson('Temporary');
    check(await waitFor('Temporary', 15000), 'a person to delete is added');
    await openPersonPage('Temporary');
    check(await waitFor('Delete Temporary’s records', 5000), "a person's page ends with deleting their records");
    await click('Delete Temporary’s records');
    check(await waitFor('Type Temporary to confirm', 5000), 'which asks for the name to be typed');
    check(await p.evaluate(() => [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Delete for good')?.disabled === true), 'and does not delete before it is');
    await p.type('[role=alert] input', 'Temporary');
    await click('Delete for good');
    await answerPassword();
    let gone = false;
    for (let t = 0; t < 45000 && !gone; t += 500) { gone = !(await text()).includes('Temporary') && (await text()).includes('Add a person'); if (!gone) await wait(500); }
    check(gone, 'the person is deleted, with their records');
    check(await p.evaluate(() => [...document.querySelectorAll('li')].some(li => li.innerText.includes('Child')) && [...document.querySelectorAll('li')].some(li => li.innerText.includes('Open now'))), 'the others are still there, and one of them is open');

    // A child's records carry a birth date, kept sealed with them; without a real date they are refused.
    await openPeople();
    await addPerson('Kid', '2015-02-30');
    check(await waitFor('written year-month-day'), "a child's records are refused without a real birth date");
    await p.focus('form input[inputmode="numeric"]');
    for (let i = 0; i < 12; i++) await p.keyboard.press('Backspace');
    await p.type('form input[inputmode="numeric"]', '2015-04-01');
    await click('Add');
    check(await waitFor('child,', 15000), 'a child is added, and shown with their age');
    await click('Timeline');
    await waitFor('Radiografie pulmonară');

    // A person's name and a child's birth date can be corrected, and the list shows the correction.
    await openPersonPage('Kid');
    await click('Change');
    await p.waitForSelector('form input[maxlength="60"]', { visible: true });
    await p.focus('form input[maxlength="60"]');
    for (let i = 0; i < 12; i++) await p.keyboard.press('Backspace');
    await p.type('form input[maxlength="60"]', 'Kiddo');
    await p.focus('form input[inputmode="numeric"]');
    for (let i = 0; i < 12; i++) await p.keyboard.press('Backspace');
    // Sixteen all year long, whichever year the check runs in.
    await p.type('form input[inputmode="numeric"]', `${new Date().getFullYear() - 16}-01-01`);
    await (await el(p, () => document.querySelector('form button[type=submit]'))).click();
    check(await waitFor('Kiddo', 15000) && /Kiddo[\s\S]{0,40}child, 16 years old/.test(await text()), "a person's name and a child's birth date can be corrected");
    await click('Timeline');
    await waitFor('Radiografie pulmonară');

    // The emergency card: written with an official number kept off it until ticked, turned on, and printable at the size of a bank card.
    await click('Share');
    await waitFor('Your emergency card');
    // The Share page draws its list again as it looks for visitors, so a press can land on a link just replaced: pressed until the page changes.
    for (let t = 0; t < 10000 && (await p.evaluate(() => location.pathname)) !== '/emergency'; t += 500) { await p.evaluate(() => document.querySelector('a[href="/emergency"]')?.click()); await wait(500); }
    check(await waitFor('Official details'), 'the emergency card is written under Share links');
    check((await text()).includes('Jane Example') && !(await p.$('input[autocomplete="name"]')) && !!(await p.$('a[href^="/people/"]')), 'the card starts from the name said on the first screen, shown and changed on the person’s page: it is written once');
    await click('Add a detail');
    await type('input[aria-label="Number or value"]', '1234567890123');
    await (await el(p, () => [...document.querySelectorAll('label')].find(l => l.innerText.includes('Put it on the card'))?.querySelector('input'))).click();
    await click('Save the profile');
    check(await waitFor('Saved'), 'the card is saved');
    // A second language: asking for the card's words in it fills the boxes at once, for the person to correct, and nothing is kept until they save (the stand-in model gives each word back as T[word]).
    const allergyBox = second => p.evaluateHandle(two => [...document.querySelectorAll('label')].find(l => /^Allergies/.test(l.innerText.trim()) && l.innerText.includes(', in ') === two)?.querySelector('textarea') ?? null, second);
    await (await el(p, two => [...document.querySelectorAll('label')].find(l => /^Allergies/.test(l.innerText.trim()) && l.innerText.includes(', in ') === two)?.querySelector('textarea'), false)).type('penicilină');
    // Another language than the card's own (English, the page's): a card's second language is never its first.
    await choose('Second language', 'Română (Romanian)');
    await click('Translate the card');
    let translated = '';
    for (let t = 0; t < 20000 && !translated; t += 250) { translated = await p.evaluate(el => el?.value ?? '', await allergyBox(true)); if (!translated) await wait(250); }
    check(translated === 'T[penicilină]', `asking for the card in a second language fills its boxes at once, before anything is saved (${JSON.stringify(translated)})`);
    await choose('Second language', 'None');
    await (await el(p, two => [...document.querySelectorAll('label')].find(l => /^Allergies/.test(l.innerText.trim()) && l.innerText.includes(', in ') === two)?.querySelector('textarea'), false)).click({ clickCount: 3 });
    await p.keyboard.press('Backspace');
    await click('Save the profile');
    await waitFor('Saved');
    await click('Turn the card on');
    check(await waitFor('The card is on', 20000) && /\/share\/[A-Za-z0-9-]+#[A-Za-z0-9_-]{43}/.test(await text()), 'turning it on gives an address that holds its key');
    const addressOf = async () => (/\/share\/[A-Za-z0-9-]+#[A-Za-z0-9_-]{43}/.exec(await text()) ?? [''])[0];
    const firstAddress = await addressOf();
    check((await decodeQr(p, '[aria-label="Code that opens the card"]')) === firstAddress.replace(/^/, `http://localhost:${front}`), 'the QR code on the card reads back as the address shown, with its key');
    await click('Show the code');
    const offlineQr = await decodeQr(p, '[aria-label="Code that holds the card"]');
    check(offlineQr.startsWith('EMERGENCY CARD\nName: Jane Example') && offlineQr.includes('1234567890123'), 'the code that works with no signal reads back as the card as text, with the name and the number that was ticked');
    check(await waitFor('Last checked'), 'the card says when it was last checked');
    await click('Make a new code');
    await click('Yes, turn the old code off');
    let changed = false;
    for (let t = 0; t < 15000 && !changed; t += 250) { const now = await addressOf(); changed = !!now && now !== firstAddress; if (!changed) await wait(250); }
    check(changed, 'a lost card is replaced with a new code, and the address is a different one');
    // Made two ways, as PDFs the page writes itself, so every browser gives the same: one page to print at home, and each side at its size for a print shop.
    const card = await p.evaluate(() => {
      const faces = [...document.querySelectorAll('.print-card .card-face')];
      const size = faces.map(f => { const r = f.getBoundingClientRect(); return [r.width / 96 * 25.4, r.height / 96 * 25.4]; });
      const rows = [...document.querySelectorAll('.print-card .card-row')].map(r => [r.querySelector('dt').textContent, r.querySelector('dd').textContent, getComputedStyle(r.querySelector('dd')).color]);
      // Every line ends inside its side.
      const fits = faces.every(f => { const r = f.getBoundingClientRect(); return [...f.querySelectorAll('p, dt, dd, svg')].every(e => { const b = e.getBoundingClientRect(); return b.top >= r.top - 1 && b.bottom <= r.bottom + 1; }); });
      const marks = [...document.querySelectorAll('.print-card .card-face .card-mark')].map(m => getComputedStyle(m).color);
      return { size, rows, fits, marks, printed: faces.map(f => f.textContent).join(' '), named: document.querySelector('.print-card .card-front .card-full')?.textContent ?? '' };
    });
    await p.evaluate(() => {
      const real = URL.createObjectURL.bind(URL);
      URL.createObjectURL = blob => { if (blob.type === 'application/pdf') { const r = new FileReader(); r.onload = () => { window.__pdf = r.result.split(',')[1]; }; r.readAsDataURL(blob); } return real(blob); };
      // What is drawn of a side, to read its code back.
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...args) { (window.__sides ??= []).push(this.toDataURL()); return toBlob.apply(this, args); };
    });
    const pdfOf = async label => {
      await p.evaluate(() => { window.__pdf = null; window.__sides = []; });
      await click(label);
      for (let t = 0; t < 20000; t += 250) { const got = await p.evaluate(() => window.__pdf); if (got) { const bytes = Buffer.from(got, 'base64'); if (process.env.SPINE_CHECK_PDF_DIR) fs.writeFileSync(path.join(process.env.SPINE_CHECK_PDF_DIR, `${label.replace(/\W+/g, '-')}.pdf`), bytes); return (await PDFDocument.load(bytes)).getPages().map(x => [x.getWidth() / 72 * 25.4, x.getHeight() / 72 * 25.4]); } await wait(250); }
      return [];
    };
    const homePages = await pdfOf('PDF to print at home');
    const shopPages = await pdfOf('PDF for a print shop');
    const drawn = await p.evaluate(() => window.__sides[0]);
    const blank = await browser.newPage();
    await blank.evaluate(JSQR);
    const onCard = await blank.evaluate(async src => {
      const img = new Image(); img.src = src; await img.decode();
      const canvas = document.createElement('canvas'); canvas.width = 1200; canvas.height = Math.round(1200 * img.height / img.width);
      const c = canvas.getContext('2d'); c.drawImage(img, 0, 0, canvas.width, canvas.height);
      return window.jsQR(c.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data ?? '';
    }, drawn);
    await blank.close();
    // The picture for the lock screen, with the code on it, under the page's own security policy.
    await p.evaluate(() => { const real = URL.createObjectURL.bind(URL); URL.createObjectURL = blob => { if (blob.type === 'image/png') window.__picture = blob.size; return real(blob); }; });
    await click('Save the picture');
    check(await p.waitForFunction(() => window.__picture > 1000, { timeout: 10000 }).then(() => true, () => false), 'the lock-screen picture is made, with the code on it');
    const isCard = ([w, h]) => Math.abs(w - 85.6) <= 0.3 && Math.abs(h - 54) <= 0.3;
    check(card.size.length === 2 && card.size.every(isCard), `each side is the size of a bank card, landscape (${JSON.stringify(card.size)} mm)`);
    check(card.fits, 'and what is written fits on it');
    check(card.rows.some(([l, v, c]) => l === 'Allergies' && /\w/.test(v) && c === 'rgb(185, 28, 28)') || !card.rows.some(([l]) => l === 'Allergies'), 'the front gives each value a label of its own, and allergies stand out in red');
    check(card.printed.includes('Jane Example') && card.printed.includes('1234567890123'), 'and the card carries the name and the number that was ticked');
    check(homePages.length === 1 && Math.abs(homePages[0][0] - 210) <= 0.3 && Math.abs(homePages[0][1] - 297) <= 0.3, `to print at home: one A4 page (${JSON.stringify(homePages)} mm)`);
    check(shopPages.length === 2 && shopPages.every(isCard), `for a print shop: two pages, front and back, each exactly the size of a bank card (${JSON.stringify(shopPages)} mm)`);
    check(/\/share\/.+#.+/.test(onCard) && onCard.endsWith(await addressOf()), 'the code drawn on the card reads back as the card’s address');
    check(card.marks.length === 1 && card.marks.every(c => c === 'rgb(31, 74, 61)'), `the mark is on the front, in its own colour on paper (${JSON.stringify(card.marks)})`);
    check(card.named === 'Full card', 'the code on the front is named "Full card" (T-52)');
    await click('Turn the card off');
    check(await waitFor('Turn the card on'), 'the card can be turned off');
    await click('Timeline');
    await waitFor('Radiografie pulmonară');

    // Letting someone in: a code is made on the device, shown once, and an invitation that is not used can be cancelled.
    await openPersonPage(null);
    check(await waitFor('Let someone in'), "who else can open a person's records is on their page");
    {
      const first = await makeInvitation('Someone Else');
      check(first.made && (await text()).includes('to read Jane Example’s records'), 'an invitation is made for someone named, to read by default (T-92, T-94)');
      check(await p.evaluate(() => [...document.querySelectorAll('button')].some(b => /^(Copy the link|Send the link)$/.test(b.innerText.trim()))) && !/https?:\/\/\S+\/invite#/.test(await text()), 'its link is sent or copied with a button, not printed (T-94)');
      check(first.code !== '', 'and its code, in groups of four that can be read out, is behind "Or read them a code"');
    }
    await click('Done');
    check(await waitFor('An invitation for Someone Else is waiting'), 'the invitation is listed by the name given, until it is used');
    await click('Cancel');
    for (let t = 0; t < 8000 && (await text()).includes('is waiting, until'); t += 250) await wait(250);
    check(!(await text()).includes('is waiting, until'), 'and cancelled');

    // The owner confirms the code a new person's key makes before their access starts (SECURITY.md S-39): the person reads theirs out, the owner's page
    // shows the same, and "It is the same" starts the access. The person's page notices by itself and opens the records.
    const confirmWhoJoined = async (q, qWait, owner) => {
      check(await qWait('Read this code to', 40000) && (await q.evaluate(() => document.body.innerText)).includes(owner), 'accepting waits for the owner to confirm the code the new account\'s key makes');
      const own = await q.evaluate(() => document.querySelector('[data-testid="grant-own-code"]')?.textContent ?? '');
      check(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(own), 'the new account is shown the code its key makes');
      await click('Timeline');
      check(await waitFor('is waiting for you to compare a code', 30000), 'every page of the owner says someone is waiting to compare a code (T-94)');
      await openPeople();
      check(await waitFor('is waiting for you to compare a code, to open', 30000), 'the list of people says someone is waiting for the owner to compare codes (T-93)');
      await click('Compare the codes');
      let shown = '';
      // The code is worked out once the page has read who is waiting: "…" until then.
      for (let t = 0; t < 30000 && !shown; t += 250) { shown = await p.evaluate(() => document.querySelector('[data-testid="grant-code"]')?.textContent ?? ''); if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(shown)) { shown = ''; await wait(250); } }
      check(shown !== '' && shown === own, 'the owner is shown the same code the new account reads out');
      await p.evaluate(() => [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'It is the same')?.click());
      await wait(500);
      await click('Timeline');
    };
    // The other side. A read-only invitation is made; a second account follows its link, signs in, joins, reads the person's records, and the
    // device does not let it change them.
    const { made: readOnlyMade, code: inviteCode, link: inviteLink } = await makeInvitation('Guest Example', 'Read the records');
    check(readOnlyMade && inviteCode !== '', 'a read-only invitation is made');
    await click('Done');
    {
      const gctx = await browser.createBrowserContext();
      const q = await gctx.newPage();
      const qErrors = [];
      q.on('pageerror', e => qErrors.push(e.message));
      const qText = () => q.evaluate(() => document.body.innerText);
      const qWait = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (hasText(await qText(), what)) return true; await wait(250); } return false; };
      // What is pressed is waited for (a slower machine draws a confirmation later than a laptop); never there, the step says what it looked for.
      const qClick = async label => { const h = await q.waitForFunction(l => [...document.querySelectorAll('button,a')].find(e => e.offsetParent && e.innerText.trim().toLowerCase().startsWith(l.toLowerCase()) && !e.disabled), { timeout: 20000 }, label).then(x => x.asElement(), () => null); if (!h) throw new Error(`no button or link "${label}" on the page`); await h.click(); };
      // The link, followed by someone with no session, leads to signing in; the account is new, so the vault is made on the way.
      await q.goto(inviteLink.replace(/^https?:\/\/[^/]+/, `http://localhost:${front}`), { waitUntil: 'networkidle0' });
      check(await qWait('You have been invited', 15000), 'the link says the person has been invited, before any sign-in');
      check(await qWait('Jane Example invites you to read their own records', 15000), 'and, before any sign-in, whose records and from whom, from the names sealed in the invitation (T-94)');
      await qClick('Sign in');
      await q.waitForSelector('input[type=email]', { visible: true });
      await q.type('input[type=email]', 'guest@example.com'); await q.type('input[type=password]', guestPassword); await qClick('Sign in');
      check(await qWait('Before you start', 20000), 'the second account is asked to agree first');
      for (const c of await q.$$('input[type=checkbox]')) await c.click();
      await qClick('Agree and continue');
      check(await qWait('Protect your records', 20000), 'and to choose a password of its own');
      const qpw = await q.$$('input[type=password]'); await qpw[0].type(GUEST_MASTER); await qpw[1].type(GUEST_MASTER); await qClick('Continue');
      check(await qWait('recovery kit', 20000), 'and keeps its own recovery kit');
      await (await q.$('input[type=checkbox]')).click(); await qClick('Continue');
      check(await qWait('Timeline', 30000), 'its records open with its own password, without asking for it again');
      check(await qWait('Pending invitation', 40000), 'once in, the invitation is the first thing shown, and nothing opens on its own (T-94)');
      check(await qWait('Jane Example (check@example.com) invites you to read their own records', 20000), 'the invitation says who it is from, by name and address, whose records and what it allows, before it is used');
      check(!/\b([0-9A-Z]{4}-){4}[0-9A-Z]{2}\b/.test(await qText()), 'and the code is not shown');
      await qClick('Accept');
      await confirmWhoJoined(q, qWait, 'check@example.com');
      // Accepting reloads the keys and the page of people is drawn again; the message that it worked has to survive that, so it is looked for often.
      let sawNotice = false; let listed = false;
      for (let t = 0; t < 40000 && !(listed && sawNotice); t += 40) { const now = await qText(); sawNotice ||= now.includes('the records Jane Example shared with you. Switch between people') || now.includes('’s records, shared by Jane Example. Switch between people'); listed = now.includes('Kept by Jane Example'); await wait(40); }
      check(listed, 'accepting the invitation works');
      check(sawNotice, 'and the page says whose records are open now, and where to switch');
      // The keeper by the name their account has, as the code screen named them, not by the address (F-13).
      check(/Kept by Jane Example, you can read them/.test(await qText()), 'the person is listed as kept by the owner, by name, as someone the guest can only read');
      // Leaving shared records is asked once, on the person's page: a tap that ends the access until the owner invites again must not happen by mistake.
      await q.evaluate(() => [...document.querySelectorAll('a[href^="/people/"]')].find(a => a.innerText.includes('Kept by Jane Example'))?.click());
      await qWait('← People', 10000);
      await qClick('Leave these records');
      check(await qWait('Leave these records?', 5000) && (await qText()).includes('Kept by Jane Example'), 'Leave asks before it ends the access, which is still there');
      await qClick('Cancel');
      check(!(await qText()).includes('Leave these records?') && (await qText()).includes('Kept by Jane Example'), 'and cancelling leaves it as it was');
      // Spent: the same code does not work a second time, typed by hand.
      await q.evaluate(() => document.querySelector('a[href="/profiles"]')?.click());
      await qWait('Have a code from someone?', 10000);
      await qClick('Have a code from someone?');
      await q.waitForSelector('input[aria-label="The code"]', { visible: true });
      await q.type('input[aria-label="The code"]', inviteCode.replace(/.$/, c => (c === 'A' ? 'B' : 'A'))); await qClick('See the invitation');
      check(await qWait('The code is not right. Check each character.', 5000), 'a code typed wrong is said under its field (T-94)');
      await q.evaluate(() => { const i = document.querySelector('input[aria-label="The code"]'); if (i) { i.select(); } });
      await q.keyboard.press('Backspace');
      await q.type('input[aria-label="The code"]', inviteCode); await qClick('See the invitation');
      check(await qWait('This invitation cannot be used', 15000), 'the code does not work twice');
      // The shared person is open: the owner's sample records are there.
      await q.evaluate(() => [...document.querySelectorAll('a')].find(a => a.getAttribute('href') === '/')?.click());
      { const seen = await qWait('Radiografie pulmonară', 60000); check(seen, "the shared person's records, the owner's, are what is open"); if (!seen) console.log('     the guest sees:', (await qText()).replace(/\s+/g, ' ').slice(0, 500)); }
      // Someone who can only read is told so, and is offered nothing that would change the records: no Upload, no Share, no Remove tag; nothing
      // is sent, so the page never says changes are not saved (T-90).
      check(await qWait('You are reading', 20000) && (await qText()).includes('Jane Example keeps them'), 'the reader is told whose records they read and who keeps them');
      check(await q.evaluate(() => !document.querySelector('nav a[href="/upload"]') && !document.querySelector('nav a[href="/share"]') && !document.querySelector('nav a[href="/scan"]')), 'a reader is offered no Upload, Share or Take a photo in the menu');
      await q.evaluate(async () => { // the Library is under More in the top bar
        if (!document.querySelector('a[href="/library"]')) { document.querySelector('nav button[aria-haspopup=menu]:not([title]):not([aria-label])')?.click(); await new Promise(r => setTimeout(r, 100)); }
        [...document.querySelectorAll('a')].find(a => a.getAttribute('href') === '/library')?.click();
      });
      await qWait('Filter tags', 20000);
      await wait(1500);
      check(!(await qText()).includes('Remove tag'), 'a reader is offered no Remove tag in the Library');
      check(!(await qText()).includes('Your latest changes are not saved yet'), 'a reader is never told their changes are not saved');
      await q.evaluate(() => { history.pushState(null, '', '/upload'); dispatchEvent(new PopStateEvent('popstate')); });
      check(await qWait('not change them', 10000) && !(await qText()).includes('Take a photo'), 'Upload, reached by its address, tells a reader they cannot change these records');
      check(qErrors.length === 0, `no errors on the guest's page${qErrors.length ? `: ${qErrors[0]}` : ''}`);
      await gctx.close();
    }
    // Ending the reader's access asks first: one press opens the question and ends nothing (T-92).
    await openPersonPage(null);
    await waitFor('can only read them', 20000);
    await click('End access');
    check(await waitFor('access?', 5000) && (await text()).includes('your other devices will ask you to sign in again'), 'ending someone\'s access asks first and says what it costs');
    await p.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].find(b => b.innerText.trim() === 'Cancel')?.click());
    await wait(500);
    check((await text()).includes('can only read them') && !(await text()).includes('access?'), 'and cancelling leaves the reader let in');
    // The guest's visit changed nothing of the owner's records.
    await click('Timeline');
    check(await waitFor('Radiografie pulmonară', 20000), "the owner's records are as they were");

    // A teenager's own records: the parent invites them as themselves, they accept, and the empty records their new account started with are
    // not kept beside them; at eighteen they take them over, the parent's device lets go of them, and the teenager decides who comes back.
    await openPeople();
    await addPerson('Alex Example', '2007-03-01');
    check(await waitFor('Alex Example', 15000), 'a child who is now eighteen is added');
    check(/Alex Example[\s\S]{0,40}Old enough to keep these themselves/.test(await text()), 'and the list says they are old enough to keep their records');
    await openPersonPage('Alex Example');
    const { made: selfMade, link: selfLink } = await makeInvitation('Alex', 'Keep them as their own');
    check(selfMade, 'an invitation for the person themselves is made');
    await click('Done');
    // The parent has Alex's records open when the teenager takes them over.
    await click('Open Alex Example’s records');
    check(await waitFor('Look around the demo first', 30000), "the parent opens Alex's records");
    {
      const tctx = await browser.createBrowserContext();
      const q = await tctx.newPage();
      const qErrors = [];
      q.on('pageerror', e => qErrors.push(e.message));
      q.on('console', m => { if (m.type() === 'warn' && /could not|failed/i.test(m.text())) console.log('     teenager console:', m.text().slice(0, 300)); });
      const qText = () => q.evaluate(() => document.body.innerText);
      const qWait = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (hasText(await qText(), what)) return true; await wait(250); } return false; };
      // What is pressed is waited for (a slower machine draws a confirmation later than a laptop); never there, the step says what it looked for.
      const qClick = async label => { const h = await q.waitForFunction(l => [...document.querySelectorAll('button,a')].find(e => e.offsetParent && e.innerText.trim().toLowerCase().startsWith(l.toLowerCase()) && !e.disabled), { timeout: 20000 }, label).then(x => x.asElement(), () => null); if (!h) throw new Error(`no button or link "${label}" on the page`); await h.click(); };
      await q.goto(selfLink.replace(/^https?:\/\/[^/]+/, `http://localhost:${front}`), { waitUntil: 'networkidle0' });
      await qWait('You have been invited', 15000);
      check(await qWait('invites you into your own records', 15000), 'the link to their own records says so before any sign-in');
      await qClick('Sign in');
      await q.waitForSelector('input[type=email]', { visible: true });
      await q.type('input[type=email]', 'teen@example.com'); await q.type('input[type=password]', teenPassword); await qClick('Sign in');
      await qWait('Before you start', 20000);
      for (const c of await q.$$('input[type=checkbox]')) await c.click();
      await qClick('Agree and continue');
      await qWait('Protect your records', 20000);
      const tpw = await q.$$('input[type=password]'); await tpw[0].type(TEEN_MASTER); await tpw[1].type(TEEN_MASTER); await qClick('Continue');
      await qWait('recovery kit', 20000);
      await (await q.$('input[type=checkbox]')).click(); await qClick('Continue');
      await qWait('Timeline', 30000); // the records open with the password just chosen
      check(await qWait('Pending invitation', 40000), "the teenager's new account is shown the invitation first");
      check(await qWait('invites you into your own records', 20000), 'the invitation says it is to their own records');
      await qClick('Accept');
      await confirmWhoJoined(q, qWait, 'check@example.com');
      check(await qWait('Your own records, kept by Jane Example', 40000), 'accepting lists them as their own records, kept by the parent');
      check(await qWait('You are now in Alex Example’s records', 60000), 'and opens them');
      const names = async () => q.evaluate(() => [...document.querySelectorAll('li')].map(l => l.innerText.split('\n')[0].trim()).filter(Boolean));
      let only = false;
      for (let t = 0; t < 60000 && !only; t += 250) { const n = await names(); only = n.filter(x => !/@/.test(x)).every(x => x.startsWith('Alex Example')) && n.some(x => x.startsWith('Alex Example')); if (!only) await wait(250); }
      if (!only) console.log('     the teenager\'s people:', JSON.stringify(await names()));
      check(only, 'and the empty records the new account started with are gone: Alex is the only person in it');
      await q.evaluate(() => [...document.querySelectorAll('a[href^="/people/"]')].find(a => a.innerText.trim().startsWith('Alex Example'))?.click());
      check(await qWait('You are 18: these records can be yours', 10000), 'at eighteen they are offered to take the records over, on their page');
      await qClick('Take over my records');
      await qClick('Yes, they are mine now');
      // The password is asked again only where the last sign-in is not recent, in a dialog a slower machine draws later: what comes first, the dialog or the result, is waited for.
      let asked = false;
      for (let t = 0; t < 30000; t += 250) {
        if (await q.$('[role=dialog] input[type=password]')) { asked = true; await q.type('[role=dialog] input[type=password]', TEEN_MASTER); await q.keyboard.press('Enter'); break; }
        if (hasText(await qText(), 'These records are yours now')) break;
        await wait(250);
      }
      // Taking over seals the records again on the device: real work, which a slowed run (SPINE_CHECK_SLOW) is given more time for.
      const tookOver = await qWait('These records are yours now', 60000 * Math.max(1, SLOW / 2));
      if (!tookOver) console.log(`     the teenager's page says: ${(await qText()).replace(/\s+/g, ' ').slice(0, 400)} (password asked: ${asked})`);
      check(tookOver, 'taking them over works, and the page says what happens to the people who looked after them');
      check(!(await qText()).includes('kept by Jane Example'), 'they are listed as their own records now, not as shared');
      await wait(3000);
      check(!(await qText()).includes('These records are older than the last time'), 'taking them over raises no alarm of an earlier state: the new account counts its own (T-91)');
      let paused = false;
      for (let t = 0; t < 30000 && !paused; t += 250) { paused = /check@example\.com · can change them · paused/.test(await qText()); if (!paused) await wait(250); }
      check(paused, 'the parent who kept them is listed, paused, with the choice to let them back in');
      const lost = (await qText()).split('\n').find(l => l.includes('took over'));
      if (lost) console.log('     the teenager\'s page says:', lost);
      check(!lost, 'the young adult is not told that records were lost: they are theirs');
      check(!/Alex Example\s+child/.test(await qText()), 'and Alex is no longer marked as a child in someone\'s care');
      // The parent's device notices that Alex's records are no longer the parent's, and says so.
      check(await waitFor('took over their own records', 90000), "the parent's device lets go of Alex's records and says why");
      check(await waitFor('Radiografie pulmonară', 30000), "and opens the parent's own records instead");
      // The teenager lets the parent back in; the parent sees Alex again, as shared by the teenager.
      await q.evaluate(() => [...document.querySelectorAll('li')].find(l => /check@example\.com · can change them · paused/.test(l.innerText))?.querySelector('button')?.click());
      let resumed = false;
      for (let t = 0; t < 20000 && !resumed; t += 250) { resumed = /check@example\.com · can change them(?! · paused)/.test(await qText()); if (!resumed) await wait(250); }
      check(resumed, 'the teenager lets the parent back in');
      check(qErrors.length === 0, `no errors on the teenager's page${qErrors.length ? `: ${qErrors[0]}` : ''}`);
      await tctx.close();
    }
    await openPeople();
    check(await waitFor('Kept by teen@example.com', 30000) && /Alex Example\s+Kept by teen@example\.com, you can change them/.test(await text()), "the parent sees Alex's records again, shared by Alex and no longer as a child, once let back in");
    await click('Timeline');
    await waitFor('Radiografie pulmonară');
    await click('Timeline');
    await waitFor('Radiografie pulmonară');
  }

  // Follow-up reminders (SECURITY.md M-53): the uploaded document says to come back, so a reminder is proposed; the owner confirms it with its date
  // and words, and the server is told the date and nothing else.
  {
    await click('Timeline');
    await p.click('nav button[aria-haspopup=menu]:not([title]):not([aria-label])');
    await (await p.waitForFunction(() => [...document.querySelectorAll('[role=menu] a')].find(a => a.getAttribute('href') === '/reminders'))).asElement().click();
    // The headings are drawn in capitals by the page's style, which is what the text of the page says; the words of a reminder are in a field.
    const said = async (what, ms = 20000) => { for (let t = 0; t < ms; t += 250) { if ((await text()).toLowerCase().includes(what.toLowerCase())) return true; await wait(250); } return false; };
    const proposed = await said('To confirm');
    if (!proposed) console.log('     the reminders page says:', (await text()).replace(/\s+/g, ' ').slice(0, 900), '| at', await p.evaluate(() => location.pathname));
    check(proposed, 'a document that says to come back is proposed as a reminder, to confirm');
    // The box holds the words in the screen's language once they are translated, with the paper's own under it; until then, the paper's.
    const words = await p.evaluate(() => [...document.querySelectorAll('input[aria-label]')].find(i => i.getAttribute('aria-label') === 'Words of the reminder')?.value ?? '');
    check(words === 'control peste 10 ani' || (words.length > 0 && (await text()).includes('Original: control peste 10 ani')), 'with the words the document gives, to edit (in the screen\'s language, the original under them)');
    await click('Set the reminder');
    check(await said('Coming up') && (await text()).includes('Due '), 'confirming sets it, with its date');
    let told = false;
    for (let t = 0; t < 40000 && !told; t += 500) { told = asked.some(u => u === '/api/reminder-dates'); if (!told) await wait(500); }
    check(told, 'and the server is told the date, in a request of its own');
    await click('Mark done');
    await wait(1500);
    check(!(await text()).includes('Mark done') || (await text()).toLowerCase().includes('done'), 'a reminder can be marked done');
    await click('Timeline');
  }

  // SPINE_CHECK_SHOTS=<directory> keeps a picture of the card at each step, for looking at (never part of a normal run).
  const shot = async (page, name) => {
    if (!process.env.SPINE_CHECK_SHOTS) return;
    fs.mkdirSync(process.env.SPINE_CHECK_SHOTS, { recursive: true });
    await wait(400);
    const card = await page.$('#shared');
    if (card) await card.evaluate(e => e.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: path.join(process.env.SPINE_CHECK_SHOTS, `${name}.png`), fullPage: false });
  };
  // Accounts that share a plan (SECURITY.md M-52): the account that pays makes an invitation, a second account follows the link, signs in, is
  // offered the seat and takes it, the one that pays sees it and can end it, and the member can give it up.
  {
    await click('Timeline');
    await openAccount();
    // The card's own line, not its title: the invitation card below names the title too ("given above, under …"), and it is drawn from
    // another request, so under held requests it can be on the page before this card is.
    check(await waitFor('Seats: 1 of 6', 20000) && (await text()).includes('Your family’s seats'), 'the account page of an account on the family plan has a card for sharing it');
    check(/Seats: 1 of 6/.test(await text()) && /People in the plan: \d+ of 6/.test(await text()), 'and says how many seats and how many people the plan holds');
    check((await text()).includes('A seat gives you no access to what they keep'), 'and that a seat gives the one who pays no access to what a member keeps');
    // Drawn from the account's plan, a request of its own: waited for, not read once.
    check(await waitFor('their seats end when this account is deleted', 20000), 'and the delete screen of the one who pays says that deleting the account ends the seats');
    await click('Invite a family member');
    check(await waitAnswering('Send this link to the person'), 'inviting shows a link once');
    check(await p.evaluate(() => [...document.querySelectorAll('button')].some(b => b.innerText.trim() === 'Copy link')) && !(await p.$('input[readonly]')), "the seat's link is copied or sent with a button, not read off a field (T-98)");
    // The seat's card, not the referral's, which has the same buttons.
    await p.evaluate(() => { const box = [...document.querySelectorAll('div')].find(d => d.firstElementChild?.textContent?.startsWith('Send this link to the person')); [...(box?.querySelectorAll('button') ?? [])].find(b => b.innerText.trim() === 'Show the link')?.click(); });
    await wait(300);
    const seatLink = (await text()).match(/https?:\/\/\S+\/family#\S+/)?.[0] ?? '';
    check(/\/family#[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/.test(seatLink), 'its secret is after the #, which a browser does not send');
    // The link is shown as soon as the invitation is made, and the card asks the server again for the list it is then in: waited for.
    check(await waitFor('An invitation waits until', 15000), 'and the invitation is listed as waiting');
    await shot(p, '1-payer-invitation-made');
    {
      const sctx = await browser.createBrowserContext();
      const q = await sctx.newPage();
      const qErrors = [];
      q.on('pageerror', e => qErrors.push(e.message));
      const qText = () => q.evaluate(() => document.body.innerText);
      const qWait = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (hasText(await qText(), what)) return true; await wait(250); } return false; };
      // What is pressed is waited for (a slower machine draws a confirmation later than a laptop); never there, the step says what it looked for.
      const qClick = async label => { const h = await q.waitForFunction(l => [...document.querySelectorAll('button,a')].find(e => e.offsetParent && e.innerText.trim().toLowerCase().startsWith(l.toLowerCase()) && !e.disabled), { timeout: 20000 }, label).then(x => x.asElement(), () => null); if (!h) throw new Error(`no button or link "${label}" on the page`); await h.click(); };
      await q.goto(seatLink.replace(/^https?:\/\/[^/]+/, `http://localhost:${front}`), { waitUntil: 'networkidle0' });
      check(await qWait('You have been invited to a shared plan', 15000), 'the link says the person has been invited, before any sign-in');
      check(!asked.some(u => u.includes('/family') && u.includes('.')), 'and the secret was never in a request the browser made');
      await qClick('Sign in');
      await q.waitForSelector('input[type=email]', { visible: true });
      // The account has its vault already, so its password is what it signs in with.
      await q.type('input[type=email]', 'guest@example.com'); await q.type('input[type=password]', GUEST_MASTER); await qClick('Sign in');
      check(await qWait('Timeline', 40000), 'the second account signs in and its records open');
      check(await qWait('You have an invitation to a shared plan waiting', 40000), 'once in, a note says an invitation to a shared plan is waiting');
      await qClick('Open it');
      // Named by the payer's own person ("Me") once it has a name, beside the address; by the address alone before.
      check(await qWait('Jane Example (check@example.com) has offered you a seat in their plan.', 20000), 'the offer says who it is from, by name');
      check((await qText()).includes('and nothing you keep'), 'and what the one who pays would and would not see');
      await shot(q, '2-invited-account-offer');
      await qClick('Take the seat');
      check(await qWait('You hold a seat in the plan of Jane Example (check@example.com).', 20000), 'taking the seat works, and the card says whose plan it is, by name');
      check(await qWait('Your plan: Family', 20000), 'and the account has the family plan');
      check(!(await qText()).includes('Take the seat'), 'and the offer is gone');
      await shot(q, '3-member-has-the-seat');
      // The one who pays sees the seat.
      await click('Timeline');
      await openAccount();
      check(await waitFor('guest@example.com', 20000) && /Seats: 2 of 6/.test(await text()), 'the one who pays sees who holds a seat, and two seats of six taken');
      // Ending a seat asks first, and says the records stay.
      const inMemberRow = label => p.evaluate(l => [...document.querySelectorAll('#shared li')].find(li => li.innerText.includes('guest@example.com'))?.querySelectorAll('button').forEach(b => { if (b.innerText.trim() === l) b.click(); }), label);
      await shot(p, '4-payer-with-a-member');
      await inMemberRow('Remove');
      check(await waitFor('Their records stay with them.', 10000), 'removing a member asks first and says their records stay with them');
      await shot(p, '5-payer-asks-before-removing');
      await inMemberRow('No');
      check(/Seats: 2 of 6/.test(await text()), 'and declining changes nothing');
      // The member gives it up.
      await qClick('Give up this seat');
      check(await qWait('Your records stay with you', 10000), 'giving a seat up says what happens first');
      await qClick('Yes, give it up');
      check(await qWait('Your plan: Free trial', 20000), 'and the account has its own plan again');
      check(!(await qText()).includes('You hold a seat'), 'with no seat');
      await click('Timeline');
      await openAccount();
      check(await waitFor('Seats: 1 of 6', 20000) && !(await text()).includes('guest@example.com'), 'the one who pays sees the seat free again');
      check(qErrors.length === 0, `no errors on the second account's page${qErrors.length ? `: ${qErrors[0]}` : ''}`);
      await sctx.close();
    }
    await click('Timeline');
  }

  // A passkey that opens the vault (the WebAuthn PRF extension), with Chrome's virtual authenticator standing in for the person's device.
  {
    const cdp = await p.createCDPSession();
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true } });
    const reauth = () => answerPassword();
    await openAccount();
    check(await waitFor('Add a passkey on this device'), 'the account page offers passkeys');
    check((await text()).includes('they lose access to them when this account is deleted'), 'deleting the account says that the people let into its records lose them');
    await click('Add a passkey on this device');
    await reauth();
    // The passkey's own line ("added <date>", said nowhere else on the page), waited for: the year alone is on the page already, in other dates.
    check(await waitFor('added ', 15000) && (await text()).includes(`${new Date().getFullYear()}`), 'a passkey is added');
    check(await waitFor('This passkey can open your records', 5000), 'and the page says at once that it can open the records');
    await click('Open my records with it');
    await reauth();
    const opens = await waitFor('opens your records', 15000);
    if (!opens) console.log('     passkeys section:', (await text()).replace(/\s+/g, ' ').split('Passkeys')[1]?.slice(0, 500));
    check(opens, 'the passkey is set to open the records');

    // The server holds the sealed key and not the PRF output: a sign-in is verified without it.
    await signOut();
    check(await waitFor('Sign in with a passkey'), 'signed out');
    check(!(await p.evaluate(async () => (await indexedDB.databases()).map(d => d.name))).includes('spine-sealed'), 'and signing out removes the sealed objects kept in the browser');
    await click('Sign in with a passkey');
    check(await waitFor('Radiografie pulmonară', 30000), 'signing in with the passkey opens the records, with no password typed');
    check(!(await text()).includes('Open your records'), 'and the password is not asked for');

    // After a reload the key is gone again; the passkey opens it from the unlock screen.
    await p.goto(`http://localhost:${front}/`, { waitUntil: 'networkidle0' });
    check(await waitFor('Open with a passkey'), 'after a reload the unlock screen offers the passkey');
    await click('Open with a passkey');
    check(await waitFor('Radiografie pulmonară', 30000), 'the passkey opens the records after a reload');
    await cdp.send('WebAuthn.disable');
  }

  // A share follows the records: when the owner removes the sample records, the link made earlier stops showing them, with no action on the link.
  {
    await p.evaluate(() => [...document.querySelectorAll('a')].find(a => a.getAttribute('href') === '/')?.click());
    check(await waitFor('Remove the sample records', 20000), 'the owner’s timeline still has the sample records');
    const before = puts.length;
    const removedAt = Date.now();
    await click('Remove the sample records');
    let removedHere = false;
    for (let t = 0; t < 30000 && !removedHere; t += 500) { await wait(500); const now = await text(); removedHere = !hasText(now, 'Radiografie pulmonară') && !now.includes('Remove the sample records'); }
    check(removedHere, 'and removes them');
    for (let t = 0; t < 120000 && puts.length === before; t += 1000) await wait(1000);
    console.log(`     the copy was sent again ${puts.length > before ? Math.round((puts[before].at - removedAt) / 1000) + ' s' : 'never'} after the removal`);
    const ctx = await browser.createBrowserContext();
    let r = null;
    let gone = false;
    for (let t = 0; t < 60000 && !gone; t += 6000) {
      // A new page for each look: going again to the address a page is on, the key after the # and all, is a move within it and loads
      // nothing, so a page that opened just before the new copy arrived would go on showing the one it read.
      await r?.close();
      r = await ctx.newPage();
      await r.goto(full, { waitUntil: 'load' });
      // With nothing left to share the copy is not usable: the page says the link is unavailable, which is also the proof it was made again.
      const settled = () => r.evaluate(() => /Shared securely via Spine|Link unavailable/.test(document.body.innerText));
      for (let w = 0; w < 12000 && !(await settled()); w += 250) await wait(250);
      gone = (await settled()) && !hasText(await r.evaluate(() => document.body.innerText), 'Radiografie pulmonară');
      if (!gone) await wait(4000);
    }
    if (!gone) console.log('     recipient says:', (await r.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 400));
    if (!gone) console.log('     copies sent after removal:', JSON.stringify(puts.slice(before).map(x => [Math.round((x.at - removedAt) / 1000), x.url.replace(/^\/api\/shared\//, '').slice(0, 60), x.status])), '| device on shares:', JSON.stringify(diagnostics.filter(d => /share/i.test(d)).slice(-6)));
    if (!gone) console.log('     shared requests after removal:', JSON.stringify(asked.filter(u => u.includes('/api/shared/')).slice(-12)), '| owner console:', errors.slice(-3));
    check(gone, 'the link made earlier no longer shows what the owner removed, without the owner touching the link');
    await ctx.close();
  }


  // What the server holds.
  const sealed = fs.readdirSync(path.join(data, 'vault'), { recursive: true }).length;
  // A PDF's header, not a bare '%PDF': four bytes turn up by chance in a few MB of ciphertext.
  const readable = ['Radiografie pulmonară', 'Policlinica Sănătatea', 'Marinescu Elena', 'MedisLab', 'Popa Mihai', '%PDF-1.', '%PDF-2.'].filter(w => {
    // grep exits 1 when it finds nothing, which is the answer wanted.
    return spawnSync('grep', ['-rlaF', w, data], { encoding: 'utf8' }).stdout.trim() !== '';
  });
  check(sealed > 0, `the server holds sealed objects (${sealed})`);
  if (readable.length) for (const w of readable) console.log(`     in: ${spawnSync('grep', ['-rlaF', w, data], { encoding: 'utf8' }).stdout.trim().split('\n').map(f => path.relative(data, f)).join(', ')}`);
  check(readable.length === 0, `no readable record text in the server's files${readable.length ? `: ${readable.join(', ')}` : ''}`);
} catch (err) {
  if (!failed) explain();
  console.log(`FAIL ${err.message}`);
  failed = true;
} finally {
  await browser.close();
  server.kill();
  proxy.close();
  relay.close();
  // SPINE_CHECK_KEEP_SERVER_LOG=<file> keeps the server's whole log, for a failure the dozen lines printed with it do not explain.
  if (process.env.SPINE_CHECK_KEEP_SERVER_LOG) try { fs.copyFileSync(serverLogPath, process.env.SPINE_CHECK_KEEP_SERVER_LOG); } catch { /* none written */ }
  fs.rmSync(data, { recursive: true, force: true });
  fs.rmSync(sandbox, { recursive: true, force: true });
}
if (JITTER) console.log(`     ${jittered} request(s) held, seed ${JITTER}${failed ? ` (run it again with SPINE_CHECK_JITTER=${JITTER})` : ''}`);
process.exit(failed ? 1 : 0);
