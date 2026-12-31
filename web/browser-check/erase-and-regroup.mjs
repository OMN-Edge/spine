// In a real Chrome, on the built server and the stand-in relay, with an invented account: a PDF mixed from the demo archive's pages is uploaded and its grouping confirmed
// (sorting it is check:sort), then the records are erased, and signing in again shows an empty timeline without a reload, with the spinner caught on the way.
// `npm run check:erase -- <outdir>` in web/ (ERASE=wipe, the default, erases with the account page's Start over; ERASE=reset starts over from a reset link in the tab that has the records open) (needs `npm run build` and Google Chrome). Exits 1 on a failure. The default <outdir> is .workspace/ux/<today>/erase.
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { PDFDocument } from 'pdf-lib';
import { answerWhenServerGone } from './proxy-error.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(process.argv[2] ?? path.join(root, '.workspace', 'ux', new Date().toISOString().slice(0, 10), 'erase'));
fs.mkdirSync(out, { recursive: true });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-erase-'));
const UNSAFE = new Set([3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697]);
let port;
do { port = 3300 + Math.floor(Math.random() * 500); } while ([port, port + 1000].some(n => UNSAFE.has(n)));
const front = port + 1000;
const relayPort = 4600 + Math.floor(Math.random() * 300);
const RELAY_SECRET = 'erase-check-relay-secret-erase-check-xx';
const MASTER = 'copper-lantern-7Xk-orchard-violet-19';
const wait = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

const relay = spawn(path.join(root, 'node_modules/.bin/tsx'), ['src/testing/stand-in-relay.ts'], { cwd: path.join(root, 'server'), env: { PATH: process.env.PATH, HOME: process.env.HOME, SPINE_LLM_PROVIDER: 'stand-in', SPINE_LLM_MODEL: 'gemini-test', SPINE_EMBEDDINGS: 'stand-in', STAND_IN_GROUPING: 'off', SPINE_RELAY_SECRET: RELAY_SECRET, SPINE_RELAY_ORIGIN: `http://localhost:${front}`, SPINE_DB_PATH: ':memory:', PORT: String(relayPort) }, stdio: ['ignore', 'ignore', 'inherit'] });
const relayUrl = `http://127.0.0.1:${relayPort}`;
for (let w = 0; ; w += 250) { if (w > 30000) throw new Error('relay did not start'); try { await fetch(relayUrl + '/healthz'); break; } catch { await wait(250); } }

const anchors = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-erase-anchors-'));
fs.copyFileSync(path.join(root, 'core/src/__tests__/fixtures/chain-root.der'), path.join(anchors, 'root.der'));
const env = {
  SPINE_TRUST_ANCHORS_DIR: anchors, PATH: process.env.PATH, HOME: process.env.HOME, DATA_DIR: data, SESSION_SECRET: 'erase-check-secret-erase-check-secret-12', PORT: String(port), SPINE_PARSER: 'hybrid', SPINE_MULTIMODAL_ENABLED: 'true', SPINE_OCR: 'off',
  SPINE_EMBEDDINGS: 'vertex', SPINE_EMBEDDING_ENDPOINT: 'aiplatform.eu.example', SPINE_EMBEDDING_REGION: 'eu', SPINE_EMBEDDING_PROJECT: 'proj-1', SPINE_LLM_PROVIDER: 'vertex', SPINE_LLM_ENDPOINT: 'aiplatform.eu.example', SPINE_LLM_REGION: 'eu', SPINE_LLM_PROJECT: 'proj-1', SPINE_LLM_MODEL: 'gemini-test',
  SPINE_RELAY_URL: relayUrl, SPINE_RELAY_SECRET: RELAY_SECRET, SPINE_DOMAIN: `localhost:${front}`,
};
const cli = (...args) => execFileSync('node', ['dist/cli.js', ...args], { cwd: path.join(root, 'server'), env, encoding: 'utf8' });
const password = cli('create-user', 'erase@example.com').match(/password \(shown once\): (\S+)/)[1];

const CSP = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8').match(/Content-Security-Policy "([^"]+)"/)[1].replace('{$SPINE_RELAY_URL:}', relayUrl).replace('{$SPINE_BILLING_URL:}', '');
http.createServer((req, res) => {
  const up = http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers }, r => { res.writeHead(r.statusCode, { ...r.headers, 'content-security-policy': CSP }); r.pipe(res); });
  answerWhenServerGone(up, res);
  req.pipe(up);
}).listen(front);
const server = spawn('node', ['dist/index.js'], { cwd: path.join(root, 'server'), env, stdio: ['ignore', fs.openSync(path.join(out, 'server.log'), 'w'), fs.openSync(path.join(out, 'server.log'), 'a')] });
await wait(3000);
const base = `http://localhost:${front}`;

// One PDF mixed from the demo archive: the first pages of documents of different stories, then the second pages (the discharge has two), interleaved.
const demo = path.join(root, 'docs/demo/clinic-archive');
const names = ['2025-02-10-thy1-consult', '2025-09-08-pneu-discharge', '2025-02-17-thy1-lab', '2026-02-20-card1-consult', '2025-06-02-eye-consult', '2026-03-04-uro-consult', '2026-02-20-card1-ecg', '2025-09-01-pneu-gp', '2026-04-14-derm-consult', '2025-06-02-eye-glasses'];
const mixedFile = path.join(os.tmpdir(), 'mixed-demo.pdf');
{
  const sources = await Promise.all(names.map(async n => PDFDocument.load(fs.readFileSync(path.join(demo, `${n}.pdf`)))));
  const mixed = await PDFDocument.create();
  for (let round = 0; sources.some(s => round < s.getPageCount()); round++) {
    for (const s of sources) if (round < s.getPageCount()) mixed.addPage((await mixed.copyPages(s, [round]))[0]);
  }
  fs.writeFileSync(mixedFile, await mixed.save());
  console.log(`mixed PDF: ${mixed.getPageCount()} pages from ${names.length} demo documents`);
}

const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: (process.env.CHROME_FLAGS ?? '').split(/\s+/).filter(Boolean), defaultViewport: { width: 1280, height: 900 } });
const errors = [];
try {
  const p = await browser.newPage();
  p.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  p.on('dialog', d => void d.accept());
  const text = () => p.evaluate(() => document.body.innerText);
  const waitFor = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if ((await text()).includes(what)) return true; await wait(250); } return false; };
  const press = label => p.evaluate(l => { const e = [...document.querySelectorAll('button,a')].find(e => e.offsetParent && e.innerText.trim().toLowerCase().startsWith(l.toLowerCase())); e?.click(); return !!e; }, label);
  const go = async route => { await p.evaluate(r => { history.pushState(null, '', r); dispatchEvent(new PopStateEvent('popstate')); }, route); await wait(1500); };
  const shot = async name => { await wait(600); await p.screenshot({ path: path.join(out, `${name}.png`), fullPage: true }); console.log('shot', `${name}.png`); };
  const documents = () => p.evaluate(() => document.querySelectorAll('a[href^="/documents/"]').length);

  // Sign in and make the vault.
  await p.goto(base + '/login', { waitUntil: 'networkidle0' });
  await p.type('input[type=email]', 'erase@example.com'); await p.type('input[type=password]', password); await press('Sign in');
  await waitFor('Before you start');
  for (const c of await p.$$('input[type=checkbox]')) await c.click();
  await press('Agree and continue');
  await waitFor('Protect your records');
  const pw = await p.$$('input[type=password]'); await pw[0].type(MASTER); await pw[1].type(MASTER); await press('Continue');
  await waitFor('recovery kit'); await (await p.$('input[type=checkbox]')).click(); await press('Continue');
  await waitFor('Timeline', 30000); await wait(2000);

  // 1. The mixed upload and the card.
  await go('/upload');
  await waitFor('Drag & drop');
  await (await p.$('input[type=file]')).uploadFile(mixedFile);
  check(await waitFor('Check the grouping', 120000), 'the mixed upload waits for its grouping');
  await press('Check the grouping');
  check(await waitFor('Sort automatically', 30000), 'its grouping screen offers to sort the pages automatically');
  await shot('regroup-1-grouping-screen');
  await press('Grouping is right');
  await waitFor('Grouping confirmed', 30000);
  await go('/');
  for (let t = 0; t < 120000 && (await documents()) === 0; t += 1000) await wait(1000);
  const before = await documents();
  check(before > 0, `after the grouping is confirmed the documents are in the timeline (${before})`);
  await shot('erase-1-timeline-with-records');

  const how = process.env.ERASE ?? 'wipe';
  if (how === 'reset') {
  // 2. Starting over from the link in the reset mail, in the same tab that has the records open: the new password is typed, the kit step ticked, the records erased.
  const NEW = 'orchard-violet-7Xk-copper-lantern-24';
  const link = cli('reset-link', 'erase@example.com').match(/https?:\/\/\S+/)?.[0];
  check(!!link, 'the operator has a reset link');
  const url = new URL(link);
  await go(url.pathname + url.search + url.hash);
  check(await waitFor('I do not have my recovery kit', 30000), 'the reset page opens');
  await press('I do not have my recovery kit');
  await (await p.waitForSelector('input[type=checkbox]')).click();
  { const pws = await p.$$('input[type=password]'); await pws[0].type(NEW); await pws[1].type(NEW); }
  await shot('erase-2-reset-start-over-typed');
  await press('Continue');
  await waitFor('recovery kit', 30000);
  await (await p.waitForSelector('input[type=checkbox]')).click();
  await press('Continue');
  check(await waitFor('Your password is changed', 60000), 'the reset says the password is changed');
  await shot('erase-3-reset-done');
  await press('Go to sign in');
  await p.waitForSelector('input[type=email]', { timeout: 30000 });
  await p.type('input[type=email]', 'erase@example.com'); await p.type('input[type=password]', NEW); await press('Sign in');
  for (let t = 0; t < 30000 && !(await text()).match(/Timeline|Type your password|Open/); t += 500) await wait(500);
  if (await p.$('input[type=password]')) { await p.type('input[type=password]', NEW); await p.evaluate(() => document.querySelector('form button[type=submit]')?.click()); }
  await waitFor('Timeline', 60000); await wait(4000);
  } else {
  // 2. Start over, with the request slowed so the spinner can be seen.
  await go('/account');
  await waitFor('Start over', 20000);
  await p.setRequestInterception(true);
  p.on('request', r => { if (/\/api\/account\/wipe$/.test(r.url()) && r.method() === 'POST') setTimeout(() => void r.continue().catch(() => undefined), 5000); else void r.continue().catch(() => undefined); });
  await p.evaluate(() => { const i = [...document.querySelectorAll('input')].find(i => i.placeholder === 'erase@example.com'); i?.scrollIntoView(); });
  const boxes = await p.$$('input[placeholder="erase@example.com"]');
  await boxes[0].type('erase@example.com');
  await shot('erase-2-start-over-typed');
  await press('Wipe my records');
  await wait(1500);
  const spinning = await p.evaluate(() => !!document.querySelector('[role=status] .animate-spin'));
  check(spinning, 'while the records are erased the screen shows the spinner');
  await shot('erase-3-erasing');
  check(!!(await p.waitForSelector('input[type=email]', { timeout: 60000 }).catch(() => null)), 'then it lands on the sign-in page');

  // 3. Sign in again: an empty archive at once, without a reload.
  await p.type('input[type=email]', 'erase@example.com'); await p.type('input[type=password]', password); await press('Sign in');
  for (let t = 0; t < 30000 && !(await text()).match(/Timeline|Type your password|Open/); t += 500) await wait(500);
  if (await p.$('input[type=password]')) { await p.type('input[type=password]', MASTER); await p.evaluate(() => document.querySelector('form button[type=submit]')?.click()); }
  await waitFor('Timeline', 60000); await wait(4000);
  }
  check((await documents()) === 0, 'signing in again shows an empty timeline with no reload');
  await shot('erase-4-signed-in-again');
  await p.reload({ waitUntil: 'networkidle0' });
  if (await p.$('input[type=password]')) { await p.type('input[type=password]', MASTER); await p.evaluate(() => document.querySelector('form button[type=submit]')?.click()); }
  await wait(6000);
  check((await documents()) === 0, 'and it is still empty after a reload');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors[0]}` : ''}`);
} catch (e) {
  console.log('FAILED', e.stack); failures++;
} finally {
  await browser.close(); server.kill(); relay.kill();
  process.exit(failures ? 1 : 0);
}
