// "Sort automatically" on the grouping screen, in a real Chrome on the built server, stage by stage with a screenshot of each: a PDF of eight invented
// documents shuffled into fifteen pages (core/src/testing/clinic/mixed.ts) is uploaded, the suggestion is asked for, looked at as suggested and as it is now,
// edited, applied, and the grouping confirmed. SPINE_CHECK_REAL=1 uses the model and embeddings of the repository's .env (real calls, invented records
// only) and marks the suggestion against which document each page came from; without it the stand-in model answers and the suggestion is only drawn.
// `npm run check:sort -- <outdir>` in web/ (needs `npm run build` and Google Chrome). Exits 1 on a failure. The default <outdir> is .workspace/ux/<today>/sort.
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(process.argv[2] ?? path.join(root, '.workspace', 'ux', new Date().toISOString().slice(0, 10), 'sort'));
fs.mkdirSync(out, { recursive: true });
const REAL = process.env.SPINE_CHECK_REAL === '1';
const SEED = Number(process.env.REGROUP_SEED ?? 7);
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-sort-'));
const UNSAFE = new Set([3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697]);
let port;
do { port = 3300 + Math.floor(Math.random() * 500); } while ([port, port + 1000].some(n => UNSAFE.has(n)));
const front = port + 1000;
const relayPort = 4600 + Math.floor(Math.random() * 300);
const RELAY_SECRET = 'sort-check-relay-secret-sort-check-relay';
const MASTER = 'copper-lantern-7Xk-orchard-violet-19';
const wait = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

// The model: the .env's in real mode (the relay as deployed), otherwise the stand-in.
let modelEnv = {};
if (REAL) {
  const dotenv = Object.fromEntries(fs.readFileSync(path.join(root, '.env'), 'utf8').split('\n').map(l => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2].replace(/^"(.*)"$/, '$1')]));
  modelEnv = Object.fromEntries(Object.entries(dotenv).filter(([k]) => /^SPINE_(LLM|EMBEDDING)/.test(k) || k === 'GOOGLE_APPLICATION_CREDENTIALS' || k === 'ANTHROPIC_API_KEY'));
  if (modelEnv.GOOGLE_APPLICATION_CREDENTIALS && !path.isAbsolute(modelEnv.GOOGLE_APPLICATION_CREDENTIALS)) modelEnv.GOOGLE_APPLICATION_CREDENTIALS = path.join(root, modelEnv.GOOGLE_APPLICATION_CREDENTIALS);
}
const standIn = { SPINE_EMBEDDINGS: 'vertex', SPINE_EMBEDDING_ENDPOINT: 'aiplatform.eu.example', SPINE_EMBEDDING_REGION: 'eu', SPINE_EMBEDDING_PROJECT: 'proj-1', SPINE_LLM_PROVIDER: 'vertex', SPINE_LLM_ENDPOINT: 'aiplatform.eu.example', SPINE_LLM_REGION: 'eu', SPINE_LLM_PROJECT: 'proj-1', SPINE_LLM_MODEL: 'gemini-test' };
const [command, args, relayEnv] = REAL
  ? ['node', ['dist/relay/main.js'], modelEnv]
  : [path.join(root, 'node_modules/.bin/tsx'), ['src/testing/stand-in-relay.ts'], { SPINE_LLM_PROVIDER: 'stand-in', SPINE_LLM_MODEL: 'gemini-test', SPINE_EMBEDDINGS: 'stand-in', STAND_IN_GROUPING: 'off' }];
const relay = spawn(command, args, { cwd: path.join(root, 'server'), env: { PATH: process.env.PATH, HOME: process.env.HOME, ...relayEnv, SPINE_RELAY_SECRET: RELAY_SECRET, SPINE_RELAY_ORIGIN: `http://localhost:${front}`, SPINE_DB_PATH: ':memory:', PORT: String(relayPort) }, stdio: ['ignore', 'ignore', 'inherit'] });
const relayUrl = `http://127.0.0.1:${relayPort}`;
for (let w = 0; ; w += 250) { if (w > 30000) throw new Error('relay did not start'); try { await fetch(relayUrl + '/healthz'); break; } catch { await wait(250); } }

const anchors = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-sort-anchors-'));
fs.copyFileSync(path.join(root, 'core/src/__tests__/fixtures/chain-root.der'), path.join(anchors, 'root.der'));
const env = {
  SPINE_TRUST_ANCHORS_DIR: anchors, PATH: process.env.PATH, HOME: process.env.HOME, DATA_DIR: data, SESSION_SECRET: 'sort-check-secret-sort-check-secret-123', PORT: String(port), SPINE_PARSER: 'hybrid', SPINE_MULTIMODAL_ENABLED: 'true', SPINE_OCR: 'off',
  ...(REAL ? modelEnv : standIn), SPINE_RELAY_URL: relayUrl, SPINE_RELAY_SECRET: RELAY_SECRET, SPINE_DOMAIN: `localhost:${front}`,
};
const cli = (...a) => execFileSync('node', ['dist/cli.js', ...a], { cwd: path.join(root, 'server'), env, encoding: 'utf8' });
const password = cli('create-user', 'sort@example.com').match(/password \(shown once\): (\S+)/)[1];

// The mixed PDF and its truth.
const mixedFile = path.join(data, '..', `spine-sort-mixed-${process.pid}.pdf`);
execFileSync(path.join(root, 'node_modules/.bin/tsx'), ['src/testing/clinic/mixed.ts', mixedFile, String(SEED)], { cwd: path.join(root, 'core') });
const { truth, pageOf } = JSON.parse(fs.readFileSync(mixedFile.replace(/\.pdf$/, '.json'), 'utf8'));
console.log(`mixed PDF: ${truth.length} pages of ${new Set(truth).size} documents, seed ${SEED}, ${REAL ? 'the real model' : 'the stand-in model'}`);

const CSP = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8').match(/Content-Security-Policy "([^"]+)"/)[1].replace('{$SPINE_RELAY_URL:}', relayUrl);
http.createServer((req, res) => {
  const up = http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers }, r => { res.writeHead(r.statusCode, { ...r.headers, 'content-security-policy': CSP }); r.pipe(res); });
  req.pipe(up);
}).listen(front);
const server = spawn('node', ['dist/index.js'], { cwd: path.join(root, 'server'), env, stdio: ['ignore', fs.openSync(path.join(out, 'server.log'), 'w'), fs.openSync(path.join(out, 'server.log'), 'a')] });
await wait(3000);
const base = `http://localhost:${front}`;

const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: (process.env.CHROME_FLAGS ?? '').split(/\s+/).filter(Boolean), defaultViewport: { width: 1280, height: 900 } });
const errors = [];
try {
  const p = await browser.newPage();
  p.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  const text = () => p.evaluate(() => document.body.innerText);
  const waitFor = async (what, ms = 30000) => { for (let t = 0; t < ms; t += 250) { const now = await text(); if (typeof what === 'string' ? now.includes(what) : what.test(now)) return true; await wait(250); } return false; };
  const press = label => p.evaluate(l => { const e = [...document.querySelectorAll('button,a,summary')].find(e => e.offsetParent && e.innerText.trim().toLowerCase().startsWith(l.toLowerCase())); e?.click(); return !!e; }, label);
  const go = async route => { await p.evaluate(r => { history.pushState(null, '', r); dispatchEvent(new PopStateEvent('popstate')); }, route); await wait(1500); };
  // Every page picture loaded before a full-page shot: they load as they scroll into view.
  const settle = async () => { await p.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 600) { window.scrollTo(0, y); await new Promise(r => setTimeout(r, 120)); } window.scrollTo(0, 0); }); await wait(1200); };
  const shot = async (name, full = true) => { if (full) await settle(); await p.screenshot({ path: path.join(out, `${name}.png`), fullPage: full }); console.log('shot', `${name}.png`); };
  /** The documents of the suggestion as drawn: for each, its kind and the page numbers on its pictures. */
  const suggested = () => p.evaluate(() => [...document.querySelectorAll('section[aria-labelledby=suggestion] ol > li')].map(li => ({
    kind: li.innerText.includes('stays as it is') ? 'unchanged' : /^New/m.test(li.innerText) ? 'new' : 'changed',
    pages: [...li.querySelectorAll('figcaption')].map(f => Number(f.innerText.trim())),
  })));

  await p.goto(base + '/login', { waitUntil: 'networkidle0' });
  await p.type('input[type=email]', 'sort@example.com'); await p.type('input[type=password]', password); await press('Sign in');
  await waitFor('Before you start');
  for (const c of await p.$$('input[type=checkbox]')) await c.click();
  await press('Agree and continue');
  await waitFor('Protect your records');
  const pw = await p.$$('input[type=password]'); await pw[0].type(MASTER); await pw[1].type(MASTER); await press('Continue');
  await waitFor('recovery kit'); await (await p.$('input[type=checkbox]')).click(); await press('Continue');
  await waitFor('Timeline', 30000); await wait(2000);

  await go('/upload');
  await waitFor('Drag & drop');
  await (await p.$('input[type=file]')).uploadFile(mixedFile);
  check(await waitFor('Check the grouping', REAL ? 300000 : 120000), 'the mixed upload waits for its grouping');
  await press('Check the grouping');
  check(await waitFor('Sort automatically', 30000), 'the grouping screen has one status bar and the Sort automatically line');
  const top = await text();
  check(top.includes('Check how the pages are grouped, then confirm') && !top.includes('Is this grouping right?'), 'the status bar says the one thing to do, and the old block is gone');
  await shot('sort-1-grouping');
  await press('What this means'); await wait(400);
  await shot('sort-2-what-this-means', false);
  await press('What this means');

  await press('Sort automatically');
  await wait(1200);
  await shot('sort-3-looking', false);
  check(await waitFor(/documents become|Nothing included|Nothing to change/, REAL ? 300000 : 120000), 'the search ends with a suggestion');
  await wait(1000);
  const drawn = await suggested();
  await shot('sort-4-suggestion');
  const open = await p.evaluate(() => !!document.querySelector('section[aria-labelledby=suggestion]'));
  check(open, 'the suggestion is drawn in place of the documents');
  if (open) check(!(await p.evaluate(() => [...document.querySelectorAll('button')].some(b => b.innerText.trim() === 'Grouping is right' && !b.disabled))), 'while the suggestion is open the grouping cannot be confirmed');

  // Marked against the truth: a document is right when exactly its pages are one document of the suggestion.
  const docs = [...new Set(truth)];
  const right = docs.filter(d => { const pages = truth.flatMap((t, i) => (t === d ? [i + 1] : [])); return drawn.some(item => item.pages.length === pages.length && pages.every(n => item.pages.includes(n))); });
  const mixed = drawn.filter(item => new Set(item.pages.map(n => truth[n - 1])).size > 1);
  const misordered = drawn.filter(item => item.kind === 'new' && item.pages.some((n, i) => i > 0 && pageOf[n - 1] < pageOf[item.pages[i - 1] - 1]));
  console.log(`suggested:\n  ${drawn.map(i => `${i.kind.padEnd(9)} ${i.pages.map(n => `${n}=${truth[n - 1]}#${pageOf[n - 1]}`).join(' ')}`).join('\n  ')}`);
  console.log(`SUMMARY ${right.length} of ${docs.length} documents right in the suggestion, ${mixed.length} mixing documents, ${misordered.length} new documents with pages out of order`);
  if (REAL) {
    check(mixed.length === 0, 'no document of the suggestion mixes pages of two documents');
    check(right.length === docs.length, `every document is right in the suggestion (${right.length} of ${docs.length})`);
    check(misordered.length === 0, 'and the pages of each new document are in reading order');
  }

  await press('As it is now'); await wait(600);
  await shot('sort-5-as-it-is-now');
  await press('Suggested'); await wait(600);
  // Edits, where there is a document to edit (the stand-in judges no group, so nothing starts included).
  if (drawn.some(i => i.kind === 'new')) {
    // Edits: untick the first new document (it moves to "left out"), bring it back, then take a page out of it.
    const before = await suggested();
    await p.evaluate(() => document.querySelector('section[aria-labelledby=suggestion] ol input[type=checkbox]')?.click()); await wait(600);
    check((await text()).match(/suggestions? left out/) !== null, 'an unticked document moves to the suggestions left out');
    await shot('sort-6-one-left-out');
    await p.evaluate(() => [...document.querySelectorAll('section[aria-labelledby=suggestion] button')].find(b => b.innerText.trim() === 'Include')?.click()); await wait(600);
    check(JSON.stringify(await suggested()) === JSON.stringify(before), 'and Include brings it back as it was');
    // A page taken out of a new document stays where it is: shown, then the suggestion is asked for again so what is applied is the model's.
    await p.evaluate(() => document.querySelector('section[aria-labelledby=suggestion] ol button[aria-label^="Leave page"]')?.click()); await wait(600);
    await shot('sort-7-page-left-where-it-is');
    await press('Cancel'); await wait(600);
    await press('Sort automatically');
    await waitFor(/documents become|Nothing included|Nothing to change/, REAL ? 300000 : 120000); await wait(1000);
  }
  const live = await p.evaluate(() => !!document.querySelector('section[aria-labelledby=suggestion] ol input[type=checkbox]'));
  if (live) {
    const changes = drawn.filter(i => i.kind === 'new').length;
    await press('Apply the changes');
    check(await waitFor('The pages were regrouped', 60000), `applying makes the ${changes} new documents`);
    await shot('sort-8-applied');
    const count = (await text()).match(/(\d+) documents?\b/)?.[1];
    check(!REAL || Number(count) === docs.length, `the upload now has ${count} documents`);
    await press('Grouping is right');
    check(await waitFor(/Reading the documents|Grouping confirmed/, 30000), 'confirming starts reading');
    await shot('sort-9-reading', false);
  } else console.log('(nothing is included in the suggestion, so there is nothing to apply)');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors[0]}` : ''}`);
} catch (e) {
  console.log('FAILED', e.stack); failures++;
} finally {
  await browser.close(); server.kill(); relay.kill();
  process.exit(failures ? 1 : 0);
}
