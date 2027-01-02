// The doctor's side of Spine (docs/doctors.md, scenarios 20.1 to 20.4), end to end in real Chrome against a real server: a doctor opens a practice
// (the register lookup off, an invented number and certificate), the support job opens it from the admin page, a patient scans the practice's code
// and connects sharing today's visit, then shares a chosen document too; the doctor is offered both under "Open records" and opens each, the two
// write to each other in sealed messages (a link's page offers the doctor no ask to connect: they are), and the doctor ends the connection, which the
// patient then sees and cannot undo by connecting again; the patient's Spine ends the links shared with the doctor, which then no longer open.
// `npm run check:doctors` (needs `npm run build` and Google Chrome; CHROME and CHROME_FLAGS as for check:app). Exits 1 on a failure.
// SPINE_CHECK_SHOTS=<dir> also saves the screens it passes, at 1440 wide and at a phone's 390×844.
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { answerWhenServerGone } from './proxy-error.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-doctors-check-'));
const files = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-doctors-check-files-'));
const shots = process.env.SPINE_CHECK_SHOTS ? path.resolve(process.env.SPINE_CHECK_SHOTS) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const UNSAFE = new Set([3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697]);
let port;
do { port = 3000 + Math.floor(Math.random() * 1000); } while ([port, port + 1000].some(n => UNSAFE.has(n)));
const front = port + 1000;
const base = `http://localhost:${front}`;
// Every name, number and address here is invented.
const DOCTOR = { email: 'doctor@example.test', name: 'Ilinca Exemplu', shown: 'Dr. Ilinca Exemplu', number: '12345678', master: 'pebble-orchard-3Kd-lantern-sprig-58' };
const PATIENT = { email: 'patient@example.test', master: 'marble-canyon-6Rv-thimble-cobalt-14' };
const ADMIN = { email: 'admin@example.test', master: 'quartz-meadow-2Hn-falcon-ribbon-73' };
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, DATA_DIR: data, PORT: String(port), SESSION_SECRET: 'doctors-check-secret-doctors-check-1234',
  SPINE_DOMAIN: `localhost:${front}`, SPINE_MAILER: 'outbox', // a test copy: no relay, mail written to a file
  SPINE_REGISTER_LOOKUP: 'off', // the dentists' register is never asked from a check: the person reviewing reads "not asked"
  SPINE_ADMIN_EMAILS: ADMIN.email, // the administrator holds every job, support among them
};

let failed = false;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed = true; return ok; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const cli = (...args) => execFileSync('node', ['dist/cli.js', ...args], { cwd: path.join(root, 'server'), env, encoding: 'utf8' });
const passwords = Object.fromEntries([DOCTOR, PATIENT, ADMIN].map(p => [p.email, cli('create-user', p.email).match(/password \(shown once\): (\S+)/)[1]]));

// The doctor's college certificate: an invented one-page PDF (Spine types it by its first bytes).
const certificate = path.join(files, 'certificate.pdf');
{
  const doc = await PDFDocument.create();
  doc.addPage([595.28, 841.89]).drawText('Certificate of membership - invented, for a check', { x: 60, y: 760, size: 14, font: await doc.embedFont(StandardFonts.Helvetica) });
  fs.writeFileSync(certificate, await doc.save());
}

const CSP = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8').match(/Content-Security-Policy "([^"]+)"/)[1].replace('{$SPINE_RELAY_URL:}', '').replace('{$SPINE_BILLING_URL:}', '');
const proxy = http.createServer((req, res) => {
  const up = http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers }, r => { res.writeHead(r.statusCode, { ...r.headers, 'content-security-policy': CSP }); r.pipe(res); });
  answerWhenServerGone(up, res);
  req.pipe(up);
}).listen(front);
const serverLog = fs.openSync(path.join(data, 'server.log'), 'w');
const server = spawn('node', ['dist/index.js'], { cwd: path.join(root, 'server'), env, stdio: ['ignore', serverLog, serverLog] });
let up = false;
for (let t = 0; t < 30000 && !up; t += 250) { up = await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false); if (!up) await wait(250); }
check(up, 'the server starts with the register lookup off and no relay');

const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: (process.env.CHROME_FLAGS ?? '').split(/\s+/).filter(Boolean), defaultViewport: { width: 1280, height: 900 } });
const end = code => { browser.close().catch(() => undefined); server.kill(); proxy.close(); fs.rmSync(data, { recursive: true, force: true }); fs.rmSync(files, { recursive: true, force: true }); process.exit(code); };
const JSQR = fs.readFileSync(path.join(root, 'node_modules/jsqr/dist/jsQR.js'), 'utf8');

const person = async who => {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  const text = () => p.evaluate(() => document.body.innerText);
  const waitFor = async (what, ms = 20000) => { for (let t = 0; t < ms; t += 250) { if ((await text().catch(() => '')).includes(what)) return true; await wait(250); } return false; };
  // An element by its role and accessible name (its aria-label, else its words), as a screen reader finds it; the name is matched from its start.
  const find = (role, name, { exact = false } = {}) => p.evaluateHandle((role, name, exact) => {
    const of = { button: 'button,[role=button]', link: 'a[href],[role=link]', radio: 'input[type=radio],[role=radio]', checkbox: 'input[type=checkbox]', textbox: 'input:not([type]),input[type=text],input[type=search],textarea', group: '[role=group]', alert: '[role=alert]', img: '[role=img]' }[role];
    const nameOf = e => (e.getAttribute('aria-label') || (e.id && document.querySelector(`label[for="${e.id}"]`)?.innerText) || e.closest('label')?.innerText || e.innerText || '').replace(/\s+/g, ' ').trim();
    return [...document.querySelectorAll(of)].find(e => (e.offsetParent || e.getClientRects().length) && !e.disabled && (exact ? nameOf(e) === name : nameOf(e).startsWith(name))) ?? null;
  }, role, name, exact).then(h => h.asElement());
  // Waits a few seconds for it: a button is enabled once the page has taken what was typed or ticked.
  const press = async (role, name, options) => {
    let e = null;
    for (let t = 0; t < 8000 && !e; t += 250) { e = await find(role, name, options); if (!e) await wait(250); }
    if (!e) throw new Error(`no ${role} named "${name}" on ${p.url()}`);
    await e.click();
  };
  const fill = async (name, value) => { const e = await find('textbox', name); if (!e) throw new Error(`no field named "${name}"`); await e.click({ count: 3 }); await e.type(value); };
  const go = async route => { await p.evaluate(r => { history.pushState(null, '', r); dispatchEvent(new PopStateEvent('popstate')); }, route); await wait(1200); };
  const firstSignIn = async () => {
    await p.goto(`${base}/login`, { waitUntil: 'networkidle0' });
    await p.type('input[type=email]', who.email); await p.type('input[type=password]', passwords[who.email]);
    await p.evaluate(() => document.querySelector('form button[type=submit]')?.click());
    if (!await waitFor('Before you start')) return false;
    for (const c of await p.$$('input[type=checkbox]')) await c.click();
    await press('button', 'Agree and continue');
    if (!await waitFor('Protect your records')) return false;
    const pw = await p.$$('input[type=password]'); await pw[0].type(who.master); await pw[1].type(who.master); await press('button', 'Continue', { exact: true });
    if (!await waitFor('recovery kit')) return false;
    await (await p.$('input[type=checkbox]')).click(); await press('button', 'Continue', { exact: true });
    return waitFor('Timeline', 30000);
  };
  // A page loaded whole locks the records: they are opened again with the password, as a person would.
  const unlock = async (ms = 4000) => {
    let locked = false;
    for (let t = 0; t < ms && !locked; t += 250) { locked = (await text().catch(() => '')).includes('Open your records') && !!(await p.$('input[type=password]')); if (!locked) await wait(250); }
    if (!locked) return false;
    await p.type('input[type=password]', who.master);
    await press('button', 'Open', { exact: true });
    await wait(2500);
    return true;
  };
  const load = async route => {
    // While a change is still being saved, the browser asks before the page is left, and the load waits for an answer nobody gives: the save is waited for, as a person would.
    await p.waitForFunction(() => document.documentElement.dataset.saved !== 'no', { timeout: 60000 });
    await p.goto(`${base}${route}`, { waitUntil: 'networkidle0' });
    if (await unlock() && !p.url().endsWith(route)) await go(route);
  };
  // Saved at a desktop's 1440 and a phone's 390×844, then back to the size the steps run at; only with SPINE_CHECK_SHOTS.
  const shoot = async (name, { full = true } = {}) => {
    if (!shots) return;
    for (const [w, h, tag] of [[1440, 900, 'desktop'], [390, 844, 'phone']]) {
      await p.setViewport({ width: w, height: h }); // isMobile would reload the page, and lose what is open on it
      await wait(600);
      await p.screenshot({ path: path.join(shots, `${name}-${tag}.png`), fullPage: full });
    }
    await p.setViewport({ width: 1280, height: 900 });
    await wait(300);
  };
  return { ctx, p, text, waitFor, find, press, fill, go, firstSignIn, unlock, load, shoot };
};

/** What a QR code drawn on the page holds, read as a phone's camera would. */
const decodeQr = async (page, label) => {
  const svg = await page.evaluate(l => [...document.querySelectorAll('[role=img]')].find(e => e.getAttribute('aria-label') === l && e.getClientRects().length)?.querySelector('svg')?.outerHTML ?? '', label);
  if (!svg) return '';
  const blank = await browser.newPage();
  try {
    await blank.evaluate(JSQR);
    return await blank.evaluate(async markup => {
      const sized = markup.replace(/<svg([^>]*)>/, (_, attrs) => `<svg${attrs.replace(/\s(width|height)="[^"]*"/g, '')} width="480" height="480">`);
      const img = new Image();
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`;
      await img.decode();
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 480;
      const c = canvas.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, 480, 480); c.drawImage(img, 0, 0, 480, 480);
      return window.jsQR(c.getImageData(0, 0, 480, 480).data, 480, 480)?.data ?? '';
    }, svg);
  } finally { await blank.close(); }
};

/** The tab "Open records" opens: the address it was opened at (the share's key after the #, which its page then takes out) and what it shows once `until` is on it. */
const nextTab = async (ctx, act, until) => {
  const opened = new Promise(resolve => ctx.once('targetcreated', t => resolve(t)));
  await act();
  const target = await Promise.race([opened, wait(20000).then(() => null)]);
  const tab = target ? await target.page() : null;
  if (!tab) return null;
  // A tab opened with noopener may still be blank when it is first seen: its address is read once it is the share's, before its page takes the key out.
  let url = target.url();
  for (let t = 0; t < 10000 && !/\/share\/[^#]+#./.test(url); t += 50) { await wait(50); url = /\/share\/[^#]+#./.test(tab.url()) ? tab.url() : target.url(); }
  let shown = '';
  for (let t = 0; t < 45000 && !until.test(shown); t += 500) { await wait(500); shown = await tab.evaluate(() => document.body.innerText).catch(() => ''); }
  await tab.close();
  return { url, shown };
};

try {
  // 20.1: the doctor opens a practice.
  const doc = await person(DOCTOR);
  check(await doc.firstSignIn(), 'the doctor signs in for the first time and sets up their vault');
  await doc.go('/practice');
  check(await doc.waitFor('Open a practice on Spine'), 'the practice page offers to open one');
  await doc.fill('Name', DOCTOR.name);
  await doc.fill('What you practise', 'Dentist');
  await doc.press('button', 'Next: your entry in the register');
  check(await doc.waitFor('Your entry in the college’s register'), 'who they are is saved, and the register step follows');
  await doc.fill('Register number (Cod RU)', DOCTOR.number);
  await (await doc.p.$('#certificate')).uploadFile(certificate);
  await doc.press('button', 'Next: your profile');
  for (let t = 0; t < 15000 && !doc.p.url().includes('/practice/profile'); t += 250) await wait(250);
  check(doc.p.url().includes('/practice/profile'), 'the register entry and the certificate are taken, and the profile follows');
  await doc.load('/practice');
  check(await doc.waitFor('We are looking at your certificate'), 'the practice waits for a person');

  // The support job opens it from the admin page.
  const admin = await person(ADMIN);
  check(await admin.firstSignIn(), 'the administrator signs in');
  await admin.load('/admin/support/practices');
  check(await admin.waitFor(DOCTOR.name), 'the practice is in the support job’s queue');
  check((await admin.text()).includes(DOCTOR.number), 'with the number the doctor gave');
  await admin.press('button', 'Open the practice');
  let opened = false;
  for (let t = 0; t < 15000 && !opened; t += 500) { await wait(500); opened = await doc.p.evaluate(async () => (await (await fetch('/api/practice')).json()).practice?.state === 'open'); }
  check(opened, 'the support job opens it');
  await admin.ctx.close();

  // The doctor's patients' page, and the code on it.
  await doc.load('/practice');
  check(await doc.waitFor('Nobody has connected yet'), 'the open practice shows its patients’ page, empty');
  let address = '';
  for (let t = 0; t < 10000 && !address; t += 500) { address = await decodeQr(doc.p, 'Your practice’s code'); if (!address) await wait(500); }
  check(/\/dr\/[A-Za-z0-9]+#k=[A-Za-z0-9_-]{43}$/.test(address), `the code on the page holds the practice’s address and its key’s fingerprint (${address.replace(/#k=.*/, '#k=…')})`);

  // 20.2: a patient with records connects by the code, sharing today's visit.
  const pat = await person(PATIENT);
  check(await pat.firstSignIn(), 'a patient signs in for the first time');
  const core = (await pat.p.workers()).find(w => w.url().includes('core.worker'));
  await core.evaluate(() => self.onmessage({ data: { id: 1e9, type: 'request', method: 'POST', url: '/api/demo', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ language: 'ro' }) } }));
  let records = false;
  for (let t = 0; t < 120000 && !records; t += 3000) { await pat.go('/upload'); await pat.go('/'); records = await pat.waitFor('Radiografie pulmonară', 2500) || (await pat.text()).includes('Chest X-ray'); }
  check(records, 'the patient has records on their device (the invented sample archive)');
  const scanned = new URL(address);
  await pat.load(`${scanned.pathname}${scanned.hash}`);
  check(await pat.waitFor(DOCTOR.shown), 'the code opens the doctor’s profile');
  await pat.press('link', `Connect with ${DOCTOR.shown}`);
  if (await pat.unlock() && !pat.p.url().includes('/connect')) await pat.go(`${scanned.pathname}/connect${scanned.hash}`);
  check(await pat.waitFor('What can they see?'), 'connecting asks what the doctor may see');
  await pat.press('radio', 'Today’s visit');
  await pat.press('button', 'Connect', { exact: true });
  check(await pat.waitFor('Today’s visit: everything, for 2 hours.', 30000), 'the patient is connected, and today’s visit is shared and said in the conversation');
  const connection = await pat.p.evaluate(async () => (await (await fetch('/api/connections')).json()).connections[0]?.id ?? null);

  // And documents they choose, for a month: a second share with the same doctor.
  await pat.press('button', `Share documents with ${DOCTOR.shown}`);
  check(await pat.waitFor(`Share with ${DOCTOR.shown}`), 'the sheet to share with the doctor opens');
  await pat.fill('Find a document', 'Radiografie');
  let ticked = false;
  for (let t = 0; t < 10000 && !ticked; t += 500) { const box = await pat.find('checkbox', 'Radiografie') ?? await pat.find('checkbox', 'Chest X-ray'); if (box) { await box.click(); ticked = true; } else await wait(500); }
  check(ticked, 'a document is found by a word and ticked');
  await pat.press('radio', 'For 30 days');
  await pat.press('button', `Share 1 with ${DOCTOR.shown}`);
  check(await pat.waitFor('I shared a document with you.', 30000), 'the chosen document is shared for thirty days, and said in the conversation');
  await pat.fill('Message', 'Good morning, the X-ray is attached. (invented)');
  await pat.press('button', 'Send', { exact: true });
  check(await pat.waitFor('the X-ray is attached'), 'the patient writes to the doctor');

  // 20.3: the doctor opens records: two shares, so they choose.
  await doc.load('/practice');
  check(await doc.waitFor('Connected at the desk'), 'the patient is on the doctor’s list, connected at the desk');
  await doc.press('button', 'Open records', { exact: true });
  check(await doc.waitFor('More than one thing is shared with you now. Choose what to open.'), 'with two shares, Open records lists them');
  const listed = await doc.text();
  check(listed.includes('Today’s visit') && listed.includes('1 chosen document') && (listed.match(/Shared until/g) ?? []).length === 2, 'each with what it holds (today’s visit, one chosen document) and until when');
  await doc.shoot('patients-choose');
  const first = await nextTab(doc.ctx, () => doc.press('button', '1 chosen document'), /shared view ·[\s\S]*(X-ray|Radiografie)/i);
  if (!/· 1 document/.test(first?.shown ?? '')) console.log('     the tab showed:', JSON.stringify((first?.shown ?? '').slice(0, 600)));
  check(!!first && /\/share\/[^#]+#.+/.test(first.url), 'the chosen document opens in a tab of its own, with its key after the #');
  check(!!first && /shared view · 1 document\b/.test(first.shown) && /X-ray|Radiografie/i.test(first.shown), `and shows the one document the patient chose (${first?.shown.match(/shared view · [^\n]*/)?.[0] ?? "nothing"})`);
  await doc.press('button', 'Open records', { exact: true });
  await doc.waitFor('Choose what to open.');
  const second = await nextTab(doc.ctx, () => doc.press('button', 'Today’s visit'), /shared view ·[\s\S]*(X-ray|Radiografie)/i);
  check(!!second && /shared view · /.test(second.shown) && /\/share\//.test(second.url) && second.url.split('#')[0] !== first?.url.split('#')[0] && !/shared view · 1 document\b/.test(second.shown), `today’s visit opens too, a share of its own with everything (${second?.shown.match(/shared view · [^\n]*/)?.[0] ?? 'nothing'})`);
  // The link's page, read by the doctor the patient is connected with: no band asking to connect, which only a doctor not connected is offered.
  const shareTab = await doc.ctx.newPage();
  await shareTab.goto(first.url, { waitUntil: 'networkidle0' });
  let shareText = '';
  for (let t = 0; t < 30000 && !/shared view ·/.test(shareText); t += 500) { await wait(500); shareText = await shareTab.evaluate(() => document.body.innerText).catch(() => ''); }
  await wait(1500);
  shareText = await shareTab.evaluate(() => document.body.innerText).catch(() => '');
  check(/shared view ·/.test(shareText) && !shareText.includes('Ask to connect') && !shareText.includes('If the patient connects with you'), 'a doctor reading a link of a patient connected with them is not offered to ask to connect');
  if (shots) for (const [w, h, tag] of [[1440, 900, 'desktop'], [390, 844, 'phone']]) { await shareTab.setViewport({ width: w, height: h }); await wait(600); await shareTab.screenshot({ path: path.join(shots, `share-connected-${tag}.png`), fullPage: false }); }
  await shareTab.close();

  // 20.4: the conversation, both ways, sealed.
  await doc.go(`/practice/conversations/${connection}`);
  check(await doc.waitFor('the X-ray is attached'), 'the doctor reads the patient’s message');
  await doc.press('button', 'Open records', { exact: true });
  check(await doc.waitFor('Choose what to open.'), 'Open records in the conversation lists the two shares as well');
  await doc.shoot('conversation-choose');
  await doc.press('button', 'Cancel', { exact: true });
  await doc.fill('Message', 'Thank you, I have it. See you on Monday. (invented)');
  await doc.press('button', 'Send', { exact: true });
  check(await doc.waitFor('See you on Monday'), 'the doctor writes back');
  const sealed = await doc.p.evaluate(async id => (await (await fetch(`/api/connections/${id}/messages`)).json()).messages.map(m => m.body).join(' '), connection);
  check(sealed.length > 0 && !/Monday|X-ray|attached/.test(sealed), 'the server holds the messages sealed: none of their words');
  await pat.load(`/?talk=${connection}`);
  check(await pat.waitFor('See you on Monday'), 'the patient reads the doctor’s answer');

  // The doctor ends the connection.
  await doc.press('button', 'End the connection', { exact: true });
  check(await doc.waitFor('The patient will no longer be able to write to you, and Open records will no longer open what they shared.'), 'ending says what it does before it is done');
  check((await doc.text()).includes('The links themselves stop opening the next time the patient opens Spine'), 'and when the links themselves stop opening');
  await doc.shoot('conversation-end');
  await doc.press('button', 'End the connection', { exact: true });
  check(await doc.waitFor('This connection has ended.'), 'the doctor ends the connection; the conversation stays to read');
  check(!(await doc.find('button', 'Open records', { exact: true })) && !(await doc.find('textbox', 'Message')), 'and offers neither Open records nor a field to write in');
  await doc.shoot('conversation-ended');
  await doc.load('/practice');
  check(await doc.waitFor('No longer connected'), 'the patients’ list says the patient is no longer connected');
  // The patient's Spine is opened while the server cannot be told to end a link: the links stay live, and the panel says so.
  const refuse = r => (r.method() === 'DELETE' && /\/api\/shared\//.test(r.url()) ? r.abort() : r.continue());
  await pat.p.setRequestInterception(true);
  pat.p.on('request', refuse);
  await pat.load(`/?talk=${connection}`);
  check(await pat.waitFor('This connection has ended.'), 'the patient sees the connection ended');
  check(await pat.waitFor('could not be ended and stays open to them until'), 'a link the patient’s device could not end is said on the panel, still open to the doctor');
  await pat.shoot('patient-ended-not-revoked', { full: false });
  pat.p.off('request', refuse);
  await pat.p.setRequestInterception(false);
  await pat.press('button', 'Try again', { exact: true });
  // The patient's Spine ends the links it shared with that doctor: they no longer open for anyone who holds them.
  let live = -1;
  for (let t = 0; t < 20000 && live !== 0; t += 500) { await wait(500); live = await pat.p.evaluate(async id => (await (await fetch('/api/connections')).json()).connections.find(c => c.id === id)?.grants.length ?? -1, connection); }
  check(live === 0, `the patient’s device ends the links shared with the doctor once it sees the ending (${live} still live)`);
  const endedTab = await doc.ctx.newPage();
  await endedTab.goto(first.url, { waitUntil: 'networkidle0' });
  let endedText = '';
  for (let t = 0; t < 15000 && !endedText.includes('This link has ended'); t += 500) { await wait(500); endedText = await endedTab.evaluate(() => document.body.innerText).catch(() => ''); }
  check(endedText.includes('This link has ended'), 'and a link the doctor was given no longer opens');
  await endedTab.close();
  await pat.shoot('patient-ended', { full: false }); // the panel, not the whole timeline under it
  const again = await pat.p.evaluate(async slug => { const r = await fetch('/api/connections', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, via: 'code' }) }); return [r.status, (await r.json()).code]; }, scanned.pathname.split('/').pop());
  check(again[0] === 409 && again[1] === 'ended_by_doctor', `and connecting again is refused: the doctor ended it (${again.join(' ')})`);
  await doc.ctx.close(); await pat.ctx.close();
} catch (err) {
  check(false, `the run stopped: ${err.stack?.split('\n').slice(0, 3).join(' ')}`);
}
console.log(failed ? 'doctors check: FAILED' : 'doctors check: ok');
end(failed ? 1 : 0);
