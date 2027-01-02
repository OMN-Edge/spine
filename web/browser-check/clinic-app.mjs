// The steps of "Testing an app" in docs/integrations.md, run as a developer would on a test copy of Spine: the server with mail written to a
// file and no relay, `cli sandbox-people`, the developer registering an app and saving its key file, `cli open-app`, a patient signing in to the
// app, the app's server exchanging the code and opening what the patient's device sealed to it, and a visit sent to the patient's inbox and taken
// in by their device. `npm run check:clinic-app` (needs `npm run build` and Google Chrome; CHROME and CHROME_FLAGS as for check:app). Exits 1 on a failure.
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import sodiumModule from 'libsodium-wrappers-sumo';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { answerWhenServerGone } from './proxy-error.mjs';
import { packScan, SERIES_TYPE } from '@omn-edge/scan-kit';
import { dicomSlice } from './dicom.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-clinic-app-check-'));
const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-clinic-app-keys-'));
const UNSAFE = new Set([3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697]);
let port;
do { port = 3000 + Math.floor(Math.random() * 1000); } while ([port, port + 1000].some(n => UNSAFE.has(n)));
const front = port + 1000;
const base = `http://localhost:${front}`;
const BACK = 'http://localhost:4000/after-spine'; // the app's own address while it is built: http is allowed for localhost
const MASTER = 'amber-ferry-5Tq-willow-socket-27';
const outbox = path.join(data, 'outbox.jsonl');
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, DATA_DIR: data, PORT: String(port), SESSION_SECRET: 'clinic-app-check-secret-clinic-app-1234',
  SPINE_DOMAIN: `localhost:${front}`, SPINE_MAILER: 'outbox', // what the guide sets: no relay, mail written to a file
};

let failed = false;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed = true; return ok; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const cli = (...args) => execFileSync('node', ['dist/cli.js', ...args], { cwd: path.join(root, 'server'), env, encoding: 'utf8' });

// The test people, as the guide makes them.
const people = Object.fromEntries(cli('sandbox-people').split('\n').filter(l => l.includes('\t')).map(l => { const [role, email, password] = l.split('\t'); return [email, { role, password }]; }));
check(Object.keys(people).length === 4 && Object.values(people).every(p => p.password && !p.password.startsWith('(')), `sandbox-people makes the invented people, each with a password (${Object.keys(people).join(', ')})`);
check(cli('sandbox-people').includes('already here'), 'and run again, it leaves them as they are');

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
check(up, 'the server starts with no relay and SPINE_MAILER=outbox');

const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: (process.env.CHROME_FLAGS ?? '').split(/\s+/).filter(Boolean), defaultViewport: { width: 1280, height: 900 } });
const end = code => { browser.close().catch(() => undefined); server.kill(); proxy.close(); fs.rmSync(data, { recursive: true, force: true }); fs.rmSync(downloads, { recursive: true, force: true }); process.exit(code); };
const person = async () => {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  const text = () => p.evaluate(() => document.body.innerText);
  const waitFor = async (what, ms = 20000) => { for (let t = 0; t < ms; t += 250) { if ((await text()).includes(what)) return true; await wait(250); } return false; };
  const press = label => p.evaluate(l => { const e = [...document.querySelectorAll('button,a,label')].find(x => x.offsetParent && !x.disabled && x.innerText.trim().toLowerCase().startsWith(l.toLowerCase())); e?.click(); return !!e; }, label);
  const go = async route => { await p.evaluate(r => { history.pushState(null, '', r); dispatchEvent(new PopStateEvent('popstate')); }, route); await wait(1500); };
  // A first sign-in of an account the command made: the texts agreed to, the account's own password chosen, the recovery kit kept.
  const firstSignIn = async email => {
    await p.goto(`${base}/login`, { waitUntil: 'networkidle0' });
    await p.type('input[type=email]', email); await p.type('input[type=password]', people[email].password);
    await p.evaluate(() => document.querySelector('form button[type=submit]')?.click());
    if (!await waitFor('Before you start')) return false;
    for (const c of await p.$$('input[type=checkbox]')) await c.click();
    await press('Agree and continue');
    if (!await waitFor('Protect your records')) return false;
    const pw = await p.$$('input[type=password]'); await pw[0].type(MASTER); await pw[1].type(MASTER); await press('Continue');
    if (!await waitFor('recovery kit')) return false;
    await (await p.$('input[type=checkbox]')).click(); await press('Continue');
    return waitFor('Timeline', 30000);
  };
  const unlock = async () => {
    if (!await waitFor('Open your records', 5000)) return;
    await p.type('input[type=password]', MASTER);
    await p.evaluate(() => [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Open')?.click());
    await wait(3000);
  };
  return { ctx, p, text, waitFor, press, go, firstSignIn, unlock };
};

try {
  // The developer registers the app, saves its key file, and reads its id.
  const dev = await person();
  check(await dev.firstSignIn('dev@example.test'), 'the developer signs in for the first time and sets up their vault');
  const cdp = await dev.p.createCDPSession();
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await dev.go('/clinic-apps');
  const filled = await dev.p.evaluate((values) => {
    const setValue = (el, v) => { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    let n = 0;
    for (const [label, v] of values) {
      const lab = [...document.querySelectorAll('label')].find(x => x.innerText.trim().startsWith(label));
      const input = lab?.htmlFor ? document.getElementById(lab.htmlFor) : lab?.querySelector('input,textarea') ?? lab?.nextElementSibling;
      if (input) { setValue(input, v); n += 1; }
    }
    return n;
  }, [['Its name, as patients and doctors know it', 'Clinica Exemplu'], ['How Spine reaches whoever runs it', 'it@clinica-exemplu.example'], ['Addresses it sends people back to, one a line', BACK]]);
  check(filled === 3, 'the registration form takes the app’s name, contact and return address');
  await dev.press('Save the key file');
  let keyFile = null;
  for (let t = 0; t < 10000 && !keyFile; t += 250) { const f = fs.readdirSync(downloads).find(x => x.endsWith('.json')); if (f) keyFile = JSON.parse(fs.readFileSync(path.join(downloads, f), 'utf8')); else await wait(250); }
  check(keyFile?.kind === 'spine-app-keys' && !!keyFile.sign?.private && !!keyFile.box?.private, 'the page made the app’s keys and saved them as a key file');
  await dev.press('I saved the key file'); await wait(400);
  await dev.press('Register'); await wait(2500);
  const app = await dev.p.evaluate(async () => (await (await fetch('/api/clinic-apps')).json()).apps?.[0] ?? null);
  check(app?.state === 'review', `the app is registered and waits for review (${app?.state})`);
  const secret = await dev.p.evaluate(() => document.querySelector('[role=status] .font-mono')?.textContent ?? '');
  check(!!app && app.sign_key === keyFile?.sign?.public && app.box_key === keyFile?.box?.public, 'Spine was given the public halves of the key file’s keys');

  // Opened from the command line, as the guide says.
  check(/^opened/.test(cli('open-app', app.id)), 'cli open-app opens it');

  // A patient signs in to the app.
  const pat = await person();
  check(await pat.firstSignIn('ana@example.test'), 'a patient signs in for the first time');
  const verifier = randomBytes(48).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: app.id, redirect_uri: BACK, scope: 'openid email visits', state: 'st-1', nonce: 'n-1', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  let back = null;
  pat.p.on('request', r => { if (r.url().startsWith(BACK)) back = new URL(r.url()); });
  await pat.p.goto(`${base}/connect-app?${q}`, { waitUntil: 'networkidle0' });
  await pat.unlock();
  await pat.go(`/connect-app?${q}`);
  check(await pat.waitFor('Clinica Exemplu'), 'the consent page names the app');
  await pat.press('Allow');
  for (let t = 0; t < 15000 && !back; t += 250) await wait(250);
  check(back?.searchParams.get('state') === 'st-1' && !!back?.searchParams.get('code'), 'the patient comes back to the app’s address with a code and the state it sent');

  // The app's server: the code for tokens, then what the patient's device sealed to it.
  const form = { grant_type: 'authorization_code', code: back?.searchParams.get('code') ?? '', client_id: app.id, redirect_uri: BACK, code_verifier: verifier, ...(secret ? { client_secret: secret } : {}) };
  const res = await fetch(`${base}/api/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  const tokens = await res.json().catch(() => ({}));
  check(res.ok && !!tokens.id_token && tokens.scope?.includes('visits'), `the code is exchanged for tokens (${res.status} ${tokens.scope ?? JSON.stringify(tokens)})`);
  await sodiumModule.ready;
  const s = sodiumModule;
  const b64 = x => s.from_base64(x, s.base64_variants.URLSAFE_NO_PADDING);
  const to64 = x => s.to_base64(x, s.base64_variants.URLSAFE_NO_PADDING);
  let sealed = null;
  try {
    const outer = JSON.parse(s.to_string(b64(tokens.spine_sealed)));
    const box = b64(outer.box);
    sealed = JSON.parse(s.to_string(s.crypto_box_open_easy(box.slice(s.crypto_box_NONCEBYTES), box.slice(0, s.crypto_box_NONCEBYTES), b64(outer.from), b64(keyFile.box.private))));
  } catch { /* checked below */ }
  check(sealed?.client_id === app.id && sealed?.nonce === 'n-1' && !!sealed?.inbox?.token, 'the app opens what the patient’s device sealed to it, with the key file’s box key, and finds the inbox');
  let copyProved = false;
  try {
    const proof = b64(sealed.copy_key.proof);
    copyProved = s.to_string(s.crypto_box_open_easy(proof.slice(s.crypto_box_NONCEBYTES), proof.slice(0, s.crypto_box_NONCEBYTES), b64(sealed.copy_key.public_key), b64(keyFile.box.private))) === `spine-copy-key:v1\n${app.id}\n1\nn-1`;
  } catch { copyProved = false; }
  check(/^[A-Za-z0-9_-]{43}$/.test(sealed?.copy_key?.public_key ?? '') && sealed?.copy_key?.version === 1 && copyProved && !('page_key' in (sealed?.copy_key ?? {})), 'and the public half of the patient’s key for its copies, with its version and the proof that their device holds it, to sign page keys for this patient');

  // A visit, signed and sealed as the guide's step 4 says.
  const pdf = await PDFDocument.create();
  pdf.addPage([595.28, 841.89]).drawText('Clinica Exemplu - control, tooth 36 (invented)', { x: 60, y: 760, size: 14, font: await pdf.embedFont(StandardFonts.Helvetica) });
  const envelope = JSON.stringify({ v: 1, clinic: { name: 'Clinica Exemplu (as its envelope says)', sign_key: keyFile.sign.public, box_key: keyFile.box.public }, at: new Date().toISOString(), kind: 'visit',
    visit: { date: '2026-12-09', title: 'Control, tooth 36',
      // The file with the visit's record, read from the record; and a record alone, which the device writes out as pages (docs/integrations.md, step 4).
      files: [{ name: 'plan.pdf', type: 'application/pdf', data: to64(await pdf.save()), record: { language: 'en', fields: [{ label: 'Diagnosis', value: 'Simple caries 36' }], tags: ['dentist'] } }],
      records: [{ title: 'Periapical X-ray 36', doc_type: 'imaging', language: 'en', fields: [{ label: 'Finding', value: 'No periapical lesions' }] }] } });
  const signed = JSON.stringify({ envelope, sig: to64(s.crypto_sign_detached(s.from_string(envelope), b64(keyFile.sign.private))) });
  const body = to64(s.crypto_box_seal(s.from_string(signed), b64(sealed?.inbox?.key ?? '')));
  const open = await fetch(`${base}/api/inbox/${sealed?.inbox?.inbox}`, { headers: { authorization: `Bearer ${sealed?.inbox?.token}` } });
  check(open.ok && (await open.json()).state === 'open', 'the inbox answers that it is open');
  const sent = await fetch(`${base}/api/inbox/${sealed?.inbox?.inbox}/deliveries`, { method: 'POST', headers: { authorization: `Bearer ${sealed?.inbox?.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ body }) });
  const delivery = sent.ok ? (await sent.json()).id : null;
  check(sent.ok && !!delivery, `the visit is delivered, and named (${sent.status})`);
  // The patient opens Spine again (the app's address has nothing behind it here): their device takes the visit in while the records are open.
  await pat.p.goto(base, { waitUntil: 'networkidle0' });
  await pat.unlock();
  let taken = false;
  for (let t = 0; t < 60000 && !taken; t += 1000) {
    taken = await pat.p.evaluate(async () => { const r = await fetch('/api/inboxes'); return r.ok && (await r.json()).inboxes.every(i => i.waiting === 0); }).catch(() => false);
    if (!taken) { await wait(1000); if (t % 10000 === 0) await pat.go(t % 20000 === 0 ? '/upload' : '/'); }
  }
  check(taken, 'the patient’s device takes the visit in');
  // Each is one document on the timeline, read from what the clinic sent (no model asked: this copy has no relay), its values as sent.
  const seen = [];
  for (const [title, value] of [['Periapical X-ray 36', 'No periapical lesions'], ['Control, tooth 36', 'Simple caries 36']]) {
    let listed = false;
    for (let t = 0; t < 60000 && !listed; t += 5000) { await pat.go('/upload'); await pat.go('/'); listed = await pat.waitFor(title, 5000); }
    const opened = listed && await pat.p.evaluate(l => { const e = [...document.querySelectorAll('a')].find(x => x.offsetParent && x.innerText.includes(l)); e?.click(); return !!e; }, title);
    // Who sent it is the app's reviewed name, not what the envelope calls itself, as the sender and as the visit's clinic.
    if (opened && await pat.waitFor(value, 15000) && (await pat.text()).includes('Sent by Clinica Exemplu') && !(await pat.text()).includes('as its envelope says')) seen.push(title);
  }
  check(seen.length === 2, `the file with its record and the record alone are each a document with the clinic's values, sent by the app's reviewed name (${seen.join(', ') || 'none'})`);

  // A visit signed with a cabinet's own key, which the app vouches for with a certificate (the guide's "A visit signed with a cabinet's own key"): the
  // app's server only carries it. And one whose certificate had ended before it reached Spine, which the device does not take in.
  const cabinetKeys = s.crypto_sign_keypair();
  const DAY = 86_400_000;
  const vouch = (notBefore, notAfter) => {
    const cert = JSON.stringify({ v: 1, app: app.id, cabinet: 'cab-ana-7', name: 'Cabinet Dr. Exemplu', key: to64(cabinetKeys.publicKey), not_before: new Date(notBefore).toISOString(), not_after: new Date(notAfter).toISOString() });
    return { cert, sig: to64(s.crypto_sign_detached(s.from_string(cert), b64(keyFile.sign.private))) };
  };
  const viaVisit = (title, via, at) => {
    const env = JSON.stringify({ v: 1, clinic: { name: 'Clinica Exemplu (as its envelope says)', sign_key: keyFile.sign.public, box_key: keyFile.box.public }, at: new Date(at).toISOString(), via, kind: 'visit',
      visit: { date: '2026-12-09', title, files: [], records: [{ title, doc_type: 'imaging', language: 'en', fields: [{ label: 'Finding', value: `${title} finding` }] }] } });
    const sg = JSON.stringify({ envelope: env, sig: to64(s.crypto_sign_detached(s.from_string(env), cabinetKeys.privateKey)) });
    return to64(s.crypto_box_seal(s.from_string(sg), b64(sealed.inbox.key)));
  };
  const post = async b => (await fetch(`${base}/api/inbox/${sealed.inbox.inbox}/deliveries`, { method: 'POST', headers: { authorization: `Bearer ${sealed.inbox.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ body: b }) })).status;
  const at = Date.now();
  // A visit that names the app but is signed by a key that is not the one the patient pinned: the device refuses it, and the feed must say so (not that it was taken).
  const impostor = () => {
    const other = s.crypto_sign_keypair();
    const env = JSON.stringify({ v: 1, clinic: { name: 'Clinica Exemplu (as its envelope says)', sign_key: to64(other.publicKey), box_key: keyFile.box.public }, at: new Date(at).toISOString(), kind: 'visit',
      visit: { date: '2026-12-09', title: 'Signed by another key 39', files: [], records: [{ title: 'Signed by another key 39' }] } });
    const sg = JSON.stringify({ envelope: env, sig: to64(s.crypto_sign_detached(s.from_string(env), other.privateKey)) });
    return to64(s.crypto_box_seal(s.from_string(sg), b64(sealed.inbox.key)));
  };
  const viaStatuses = [await post(viaVisit('Cabinet-signed X-ray 37', vouch(at - DAY, at + 30 * DAY), at)), await post(viaVisit('Expired-certificate X-ray 38', vouch(at - 40 * DAY, at - 10 * DAY), at)), await post(impostor())];
  check(viaStatuses.every(c => c === 200), `three visits are delivered, two signed with a cabinet's key and one by a key that is not the app's: the server only carries them (${viaStatuses.join(', ')})`);
  // The device looks for what waits when the page opens: open it again, as for the first visit.
  await pat.p.goto(base, { waitUntil: 'networkidle0' });
  await pat.unlock();
  let drained = false;
  for (let t = 0; t < 60000 && !drained; t += 1000) {
    drained = await pat.p.evaluate(async () => { const r = await fetch('/api/inboxes'); return r.ok && (await r.json()).inboxes.every(i => i.waiting === 0); }).catch(() => false);
    if (!drained) { await wait(1000); if (t % 10000 === 0) await pat.go(t % 20000 === 0 ? '/upload' : '/'); }
  }
  check(drained, 'the patient’s device takes both out of the inbox');
  let cabinetListed = false;
  for (let t = 0; t < 60000 && !cabinetListed; t += 5000) { await pat.go('/upload'); await pat.go('/'); cabinetListed = await pat.waitFor('Cabinet-signed X-ray 37', 5000); }
  const cabinetOpened = cabinetListed && await pat.p.evaluate(l => { const e = [...document.querySelectorAll('a')].find(x => x.offsetParent && x.innerText.includes(l)); e?.click(); return !!e; }, 'Cabinet-signed X-ray 37');
  check(cabinetOpened && await pat.waitFor('Cabinet-signed X-ray 37 finding', 15000) && (await pat.text()).includes('Sent by Cabinet Dr. Exemplu via Clinica Exemplu'),
    'the visit signed with the cabinet’s key is a document with its values, sent by the cabinet via the app’s reviewed name');
  await pat.go('/');
  await pat.waitFor('Timeline', 5000);
  check(!(await pat.text()).includes('Expired-certificate X-ray 38'), 'a visit whose certificate had ended before it reached Spine is not taken in');
  check(!(await pat.text()).includes('Signed by another key 39'), 'a visit signed by a key that is not the pinned one is not taken in');

  // A large file in a visit (the guide's "A large file in a visit"): the app seals a 40 MB study in chunks, sends it in pieces to Spine, and names it in a
  // visit; the patient's device records the offer, the person takes it in, and it is saved to the vault a piece at a time, then downloaded and compared, and
  // looked at. The study is a CT scan in scan-kit's packed form (160 invented slices of 360 × 360, compressed as RLE Lossless, which the viewer decodes), as a clinic's app that uses scan-kit sends one.
  const STUDY_CHUNK = 4 * 1024 * 1024;
  const SLICES = 160;
  const content = Buffer.from(await (await packScan(Array.from({ length: SLICES }, (_, i) => dicomSlice(SLICES - i, 360, { rle: true })))).blob.arrayBuffer());
  const STUDY_NAME = 'cbct-exemplu', STUDY_TYPE = SERIES_TYPE;
  const nChunks = Math.ceil(content.length / STUDY_CHUNK);
  const sealedSize = 4 + 16 + 1040 + content.length + 16 * nChunks;
  const studyStart = await fetch(`${base}/api/inbox/${sealed.inbox.inbox}/studies`, { method: 'POST', headers: { authorization: `Bearer ${sealed.inbox.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ size: sealedSize }) });
  const study = studyStart.ok ? (await studyStart.json()).study : null;
  check(!!study?.id && study.piece_multiple === 262144, `the app starts a study with the inbox's token (${studyStart.status})`);
  const studyKey = s.randombytes_buf(32);
  const subkey = s.crypto_kdf_derive_from_key(32, 1, 'SPINEbig', studyKey);
  const prefix = s.randombytes_buf(16);
  const nonceOf = last => { const n = new Uint8Array(24); n.set(prefix, 0); n.set(last, 16); return n; };
  const sealedStudy = new Uint8Array(sealedSize);
  sealedStudy.set([0x53, 0x50, 0x53, 0x32], 0);
  sealedStudy.set(prefix, 4);
  const header = JSON.stringify({ v: 2, inbox: sealed.inbox.inbox, study: study.id, name: STUDY_NAME, type: STUDY_TYPE, chunk: STUDY_CHUNK, chunks: nChunks, size: content.length }).padEnd(1024, ' ');
  sealedStudy.set(s.crypto_secretbox_easy(s.from_string(header), nonceOf(new Uint8Array(8).fill(0xff)), subkey), 20);
  for (let i = 0; i < nChunks; i++) {
    const index = new Uint8Array(8); new DataView(index.buffer).setBigUint64(0, BigInt(i), false);
    sealedStudy.set(s.crypto_secretbox_easy(content.subarray(i * STUDY_CHUNK, (i + 1) * STUDY_CHUNK), nonceOf(index), subkey), 1060 + i * (STUDY_CHUNK + 16));
  }
  let sentAll = true;
  const PIECE = 8 * 1024 * 1024;
  for (let at = 0; at < sealedSize; at += PIECE) {
    const end = Math.min(at + PIECE, sealedSize);
    const r = await fetch(`${base}${new URL(study.url).pathname}`, { method: 'PUT', headers: { ...study.headers, 'content-range': `bytes ${at}-${end - 1}/${sealedSize}`, 'content-type': 'application/octet-stream' }, body: sealedStudy.subarray(at, end) });
    if (r.status !== (end === sealedSize ? 200 : 308)) sentAll = false;
  }
  const studyDone = await fetch(`${base}/api/inbox/${sealed.inbox.inbox}/studies/${study.id}/finish`, { method: 'POST', headers: { authorization: `Bearer ${sealed.inbox.token}` } });
  check(sentAll && studyDone.ok && (await studyDone.json()).study?.state === 'ready', 'the sealed study goes to Spine in pieces and is finished');
  const studyEnvelope = JSON.stringify({ v: 1, clinic: { name: 'Clinica Exemplu (as its envelope says)', sign_key: keyFile.sign.public, box_key: keyFile.box.public }, at: new Date().toISOString(), kind: 'visit',
    visit: { date: '2026-12-09', title: 'CBCT, tooth 36', files: [], records: [{ title: 'CBCT plan 36', doc_type: 'imaging', language: 'en', fields: [{ label: 'Finding', value: 'CBCT plan 36 finding' }] }], studies: [{ id: study.id, inbox: sealed.inbox.inbox, name: STUDY_NAME, type: STUDY_TYPE, size: content.length, chunks: nChunks, key: to64(studyKey), hash: to64(s.crypto_generichash(32, sealedStudy, null)) }] } });
  const studySigned = JSON.stringify({ envelope: studyEnvelope, sig: to64(s.crypto_sign_detached(s.from_string(studyEnvelope), b64(keyFile.sign.private))) });
  const studySent = await fetch(`${base}/api/inbox/${sealed.inbox.inbox}/deliveries`, { method: 'POST', headers: { authorization: `Bearer ${sealed.inbox.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ body: to64(s.crypto_box_seal(s.from_string(studySigned), b64(sealed.inbox.key))) }) });
  check(studySent.ok, `the visit that names the study is delivered (${studySent.status})`);
  await pat.p.goto(base, { waitUntil: 'networkidle0' });
  await pat.unlock();
  let offered = false;
  for (let t = 0; t < 60000 && !offered; t += 3000) { await pat.go('/upload'); offered = await pat.waitFor(STUDY_NAME, 3000); }
  check(offered && await pat.waitFor('Large files kept as they are', 2000) && await pat.waitFor('Sent by Clinica Exemplu', 2000), 'the device offers the study on the Upload page, with its name and who sent it, and has taken the visit out of the inbox');
  const atSpine = async () => (await fetch(`${base}/api/inbox/${sealed.inbox.inbox}/studies/${study.id}`, { headers: { authorization: `Bearer ${sealed.inbox.token}` } })).status;
  check(await atSpine() === 200, 'Spine still holds the sealed study until the person decides');
  await pat.press('Take it in');
  check(await pat.waitFor('Download', 240000), 'the person takes it in, and it is saved to the vault a piece at a time');
  check(await atSpine() === 404, 'Spine let go of the sealed study once it was saved and checked');
  // Downloaded as the browser would without a save dialog (this headless Chrome has none): gathered from the pieces the core reads back.
  const studyDownloads = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-clinic-app-study-'));
  await (await pat.p.createCDPSession()).send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: studyDownloads });
  await pat.p.evaluate(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
  await pat.press('Download');
  let got = null;
  for (let t = 0; t < 60000 && !got; t += 500) { const f = fs.readdirSync(studyDownloads).find(x => x === STUDY_NAME); if (f) got = fs.readFileSync(path.join(studyDownloads, f)); else await wait(500); }
  check(!!got && got.length === content.length && createHash('sha256').update(got).digest('hex') === createHash('sha256').update(content).digest('hex'), `the download is the file the clinic sent, byte for byte (${got?.length ?? 'none'} of ${content.length})`);
  fs.rmSync(studyDownloads, { recursive: true, force: true });
  // Looked at, as it was saved: the viewer opens over the page at the middle image, read from the pieces in the vault, and the arrow keys move through the scan.
  await pat.press('Look at the scan');
  const drawn = async () => pat.p.evaluate(() => { const c = document.querySelector('dialog .sk-canvas'); return c ? c.width : 0; });
  // An empty canvas is 300 wide: the image is drawn when the canvas takes the slice's own width.
  let width = 0;
  for (let t = 0; t < 60000 && width !== 360; t += 250) { width = await drawn(); if (width !== 360) await wait(250); }
  check(width === 360 && await pat.waitFor(`Image ${SLICES / 2 + 1} of ${SLICES}`, 5000), `the scan opens over the page, an image drawn as stored (${width} wide), at the middle of ${SLICES}`);
  check((await pat.text()).includes('it is not a tool for diagnosis'), 'the viewer says it only shows the images as saved');
  await pat.p.keyboard.press('ArrowRight');
  check(await pat.waitFor(`Image ${SLICES / 2 + 2} of ${SLICES}`, 5000), 'the arrow keys move to the next image at once');
  // SHOTS=<dir>: the open viewer, on a computer and a phone, in the light theme and the dark, for a look at it (not a check).
  if (process.env.SHOTS) {
    fs.mkdirSync(process.env.SHOTS, { recursive: true });
    for (const [name, view] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844, deviceScaleFactor: 2 }]]) {
      await pat.p.setViewport(view);
      for (const theme of ['light', 'dark']) {
        await pat.p.evaluate(th => document.documentElement.setAttribute('data-theme', th), theme);
        await wait(400);
        await pat.p.screenshot({ path: path.join(process.env.SHOTS, `scan-${name}-${theme}.png`) });
      }
    }
    await pat.p.evaluate(() => document.documentElement.removeAttribute('data-theme'));
    await pat.p.setViewport({ width: 1280, height: 900 });
  }
  await pat.p.evaluate(() => [...document.querySelectorAll('dialog[open] button')].find(b => b.innerText.trim() === 'Close')?.click());
  await wait(300);
  check(!(await pat.p.evaluate(() => !!document.querySelector('dialog[open]'))), 'and it closes');
  // The scan is an entry of its own among the documents, named by the visit: its page is the scan, drawn in the page, with no pages or text, and it is proposed as one episode
  // with the visit's record.
  let scanListed = false;
  for (let t = 0; t < 60000 && !scanListed; t += 5000) { await pat.go('/'); scanListed = await pat.waitFor(STUDY_NAME, 5000) && await pat.waitFor('CBCT plan 36', 1000); }
  const scanOpened = scanListed && await pat.p.evaluate(l => { const e = [...document.querySelectorAll('a')].find(x => x.offsetParent && x.innerText.includes(l) && !x.innerText.includes('CBCT plan 36')); e?.click(); return !!e; }, STUDY_NAME);
  const drawnHere = async () => pat.p.evaluate(() => { const c = [...document.querySelectorAll('.sk-canvas')].find(x => !x.closest('dialog')); return c ? c.width : 0; });
  width = 0;
  for (let t = 0; t < 60000 && scanOpened && width !== 360; t += 250) { width = await drawnHere(); if (width !== 360) await wait(250); }
  const scanPage = await pat.text();
  check(scanOpened && width === 360 && scanPage.includes('Sent by Clinica Exemplu') && scanPage.includes('Download') && !scanPage.includes('What was read') && !scanPage.includes('Extracted fields'),
    `the scan has an entry of its own in the list, whose page is the scan, drawn as stored (${width} wide), with no pages or text`);
  let together = false;
  // Asked again by going away and back inside the app: reloading the page opens the vault each time, which its limits do not allow every few seconds.
  const scanPath = new URL(pat.p.url()).pathname;
  for (let t = 0; t < 60000 && !together; t += 5000) { await pat.go('/episodes'); await pat.go(scanPath); together = await pat.waitFor('May belong to an episode', 5000); }
  check(together, 'and it is proposed as one episode with the visit’s record');
  if (!together) { await pat.go('/episodes'); await wait(2000); console.log('     episodes page:', (await pat.text()).replace(/\s+/g, ' ').slice(0, 1500)); }
  if (process.env.SHOTS) {
    for (const [name, view] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844, deviceScaleFactor: 2 }]]) {
      await pat.p.setViewport(view); await wait(800);
      await pat.p.screenshot({ path: path.join(process.env.SHOTS, `scan-entry-${name}.png`), fullPage: true });
    }
    await pat.p.setViewport({ width: 1280, height: 900 }); await wait(400);
  }

  // The app's feed (the guide's step 8): it proves itself with an assertion signed by its own key, and reads that the visit was taken in.
  await wait(2500);
  const issuer = (await (await fetch(`${base}/.well-known/openid-configuration`)).json()).issuer;
  const part = o => to64(s.from_string(JSON.stringify(o)));
  const now = Math.floor(Date.now() / 1000);
  /** An assertion as the app's server makes it: its own signing key, its id, the route's address, a few minutes, an id of its own (each good once). */
  const assertFor = path => {
    const head = `${part({ alg: 'EdDSA', typ: 'JWT' })}.${part({ iss: app.id, sub: app.id, aud: `${issuer}${path}`, iat: now, exp: now + 120, jti: randomBytes(18).toString('base64url') })}`;
    return `${head}.${to64(s.crypto_sign_detached(s.from_string(head), b64(keyFile.sign.private)))}`;
  };
  const feed = await fetch(`${base}/api/apps/events`, { headers: { authorization: `Bearer ${assertFor('/api/apps/events')}` } });
  const events = feed.ok ? (await feed.json()).events : [];
  check(events.some(e => e.kind === 'taken' && e.delivery === delivery && e.sub === JSON.parse(s.to_string(b64(tokens.id_token.split('.')[1]))).sub), `the app reads in its feed that the visit was taken in (${feed.status} ${events.map(e => e.kind).join(', ')})`);

  // What became of each delivery (the guide's step 8): refused ones are said to be refused, with a coarse reason, and are not also said to be taken; a study taken in says so.
  const refused = events.filter(e => e.kind === 'refused');
  check(refused.some(e => e.reason === 'certificate') && refused.some(e => e.reason === 'signature'), `the feed says the visit with the ended certificate was refused for its certificate and the one signed by another key for its signature (${refused.map(e => e.reason).join(', ')})`);
  check(!events.some(e => e.kind === 'taken' && refused.some(r => r.delivery === e.delivery)), 'and a refused visit is not also told as taken');
  const studyVisit = (await studySent.json()).id;
  check(events.some(e => e.kind === 'study_taken' && e.study === study.id && e.delivery === studyVisit), `the feed says the study was taken in, by its id and the visit's delivery id (${events.map(e => e.kind).join(', ')})`);

  // A patient sends the clinic a file (docs/clinic-backbone.md, step 9): the app's server opens a drop-box session with its own key, for a patient it
  // signed in its own way (no Spine account needed), and the patient's browser sends 40 MB sealed in pieces; a person of the clinic (its owner,
  // signed in inside the app) sees it wait, learns whose it is from the sealed header, must say the size back to accept a file above the clinic's
  // limit, accepts it (nothing is moved) and reads it; a second deposit is rejected and its bytes go.
  const consentWith = async (who, scope, state, extra = {}) => {
    const page = who.p;
    const ver = randomBytes(48).toString('base64url');
    const qq = new URLSearchParams({ response_type: 'code', client_id: app.id, redirect_uri: BACK, scope, state, nonce: `n-${state}`, code_challenge: createHash('sha256').update(ver).digest('base64url'), code_challenge_method: 'S256', ...extra });
    let landed = null;
    const watch = r => { if (r.url().startsWith(BACK)) landed = new URL(r.url()); };
    page.on('request', watch);
    await page.goto(`${base}/connect-app?${qq}`, { waitUntil: 'networkidle0' });
    await who.unlock();
    await who.go(`/connect-app?${qq}`);
    await who.waitFor('Tick what it may have', 15000);
    await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.innerText.trim().toLowerCase().startsWith('allow'))?.click());
    for (let t = 0; t < 15000 && !landed; t += 250) await wait(250);
    page.off('request', watch);
    if (!landed) console.log('note: no return to the app; the page says:', (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 300));
    const code = landed?.searchParams.get('code') ?? '';
    const tk = await (await fetch(`${base}/api/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: app.id, redirect_uri: BACK, code_verifier: ver, ...(secret ? { client_secret: secret } : {}) }) })).json().catch(() => ({}));
    // What the device sealed to the app, opened as the app's server opens it: the inbox it made, when the request asked for one.
    let opened = null;
    try {
      const outer = JSON.parse(s.to_string(b64(tk.spine_sealed)));
      const box = b64(outer.box);
      opened = JSON.parse(s.to_string(s.crypto_box_open_easy(box.slice(s.crypto_box_NONCEBYTES), box.slice(0, s.crypto_box_NONCEBYTES), b64(outer.from), b64(keyFile.box.private))));
    } catch { /* none, or checked where it is needed */ }
    return { token: tk.access_token, sealed: opened };
  };
  const bbCall = (session, method, url, body, headers = {}) => fetch(`${base}${url}`, { method, headers: { authorization: `Bearer ${session}`, origin: base, ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  // A person of the clinic signs in on the app's own page, in their own browser, with a passkey and no Spine account (SECURITY.md M-62; docs/clinic-backbone.md, step 1). The page runs the
  // released client package, and Chrome's own virtual authenticator answers as a phone or a laptop would, the PRF question included. Node plays the app's server and is handed the ID
  // token alone. The page is served from its own address by a server of its own: one answered by request interception has no address, and Chrome then keeps it from calling a local server.
  const packages = { '/spine-client/': path.join(root, 'node_modules/@omn-edge/spine-client/dist'), '/sodium-wrappers/': path.join(root, 'node_modules/libsodium-wrappers-sumo/dist/modules-sumo-esm'), '/sodium/': path.join(root, 'node_modules/libsodium-sumo/dist/modules-sumo-esm') };
  const appPages = http.createServer((req, res) => {
    const from = Object.keys(packages).find(k => req.url.startsWith(k)), file = from && path.join(packages[from], path.basename(req.url));
    if (file && fs.existsSync(file)) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(fs.readFileSync(file)); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Clinica Exemplu</title><script type="importmap">${JSON.stringify({ imports: { 'libsodium-sumo': '/sodium/libsodium-sumo.mjs', 'libsodium-wrappers-sumo': '/sodium-wrappers/libsodium-wrappers.mjs', 'spine-client': '/spine-client/index.js' } })}</script><p>the app’s page</p>`);
  });
  await new Promise((ok, no) => { appPages.once('error', no); appPages.listen(Number(new URL(BACK).port), ok); });
  const memberTab = await dev.ctx.newPage();
  const passkeys = await memberTab.createCDPSession();
  await passkeys.send('WebAuthn.enable');
  const device = prf => passkeys.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, hasPrf: prf, isUserVerified: true, automaticPresenceSimulation: true } });
  const OWNER = 'ioana@clinica.test';
  const mailsTo = to => (fs.existsSync(outbox) ? fs.readFileSync(outbox, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(m => m.to === to) : []);
  const openApp = () => memberTab.goto(BACK, { waitUntil: 'load' });
  await openApp();
  const begun = await memberTab.evaluate(async (url, clientId, email) => {
    const sodium = (await import('libsodium-wrappers-sumo')).default; await sodium.ready;
    const c = await import('spine-client');
    window.app = { c, sodium, page: { url, clientId }, key: await c.pageKey() };
    return { codeId: await c.askCode(window.app.page, window.app.key, email, 'en'), extractable: window.app.key.privateKey.extractable };
  }, base, app.id, OWNER);
  const mailedCode = /\b(\d{6})\b/.exec(mailsTo(OWNER).at(-1)?.subject ?? '')?.[1] ?? '';
  const beginWith = way => memberTab.evaluate(async (codeId, code, email, way) => {
    const { c, sodium, page, key } = window.app;
    try {
      const me = await c.beginAs(sodium, page, key, { codeId, code, email, name: 'Ioana Exemplu', way, language: 'en', nonce: 'n-first' });
      window.app.me = me; window.app.first = sodium.to_hex(me.secret);
      return { idToken: me.idToken };
    } catch (e) { return { code: e.code ?? String(e) }; }
  }, begun.codeId, mailedCode, OWNER, way);
  // A device whose passkeys cannot seal: nothing is sent, and the same code is good for the next try.
  const weak = await device(false);
  const unsealed = await beginWith({ kind: 'passkey', label: 'An old key' });
  await passkeys.send('WebAuthn.removeVirtualAuthenticator', weak);
  check(!!mailedCode && begun.extractable === false && unsealed.code === 'no_seal', `a code comes by mail, the page’s key cannot be exported, and a passkey that cannot seal is not taken (${unsealed.code})`);
  await device(true);
  const began = await beginWith({ kind: 'passkey', label: 'Laptop' });
  const claimed = began.idToken ? JSON.parse(s.to_string(b64(began.idToken.split('.')[1]))) : {};
  check(claimed.email === OWNER && claimed.nonce === 'n-first' && Array.isArray(claimed.spine_clinics) && claimed.spine_clinics.length === 0, `someone begins with a passkey and no account, and the app’s server is handed who they are (${began.code ?? claimed.email})`);
  // The page is loaded again and everything it held is gone: the passkey alone opens the same secret.
  await openApp();
  const memberIn = await memberTab.evaluate(async (url, clientId) => {
    const sodium = (await import('libsodium-wrappers-sumo')).default; await sodium.ready;
    const c = await import('spine-client');
    const page = { url, clientId }, key = await c.pageKey();
    const me = await c.signInWithPasskey(sodium, page, key);
    const slot = c.newKeySlot(sodium);
    window.member = { session: me.session, proof: (method, full, token) => c.dpopProof(key, method, full, token), secret: sodium.to_hex(me.secret) };
    const bare = await fetch(`${url}/api/backbone/clinics`, { headers: { authorization: `Bearer ${me.session}` } });
    return { opened: typeof me.session === 'string', secret: sodium.to_hex(me.secret), slot, publicKey: c.memberKey(sodium, clientId, me.secret, slot).publicKey, bare: bare.status };
  }, base, app.id).catch(e => ({ error: String(e) }));
  const secretAgain = await memberTab.evaluate(async (url, clientId) => {
    const sodium = (await import('libsodium-wrappers-sumo')).default, c = await import('spine-client');
    return sodium.to_hex((await c.signInWithPasskey(sodium, { url, clientId }, await c.pageKey())).secret);
  }, base, app.id).catch(e => String(e));
  check(memberIn.opened && memberIn.secret === secretAgain && /^[0-9a-f]{64}$/.test(secretAgain) && memberIn.bare === 401, `the passkey opens the same secret at each sign-in, and the session without a proof opens nothing (${memberIn.error ?? memberIn.bare})`);
  /** A call of the clinic's person, made in their page with their session and a proof; Node gets what Spine answered and nothing else. `digest` gives the body's SHA-256. */
  const member = async (method, url, body = null, headers = {}, digest = false) => {
    const r = await memberTab.evaluate(async (base, method, url, body, headers, digest) => {
      const full = `${base}${url}`;
      const binary = body && typeof body === 'object' && 'b64' in body;
      const payload = body == null ? undefined : binary ? Uint8Array.from(atob(body.b64), c => c.charCodeAt(0)) : JSON.stringify(body);
      const res = await fetch(full, { method, headers: { authorization: `DPoP ${window.member.session}`, dpop: await window.member.proof(method, full, window.member.session), ...(payload === undefined ? {} : { 'content-type': binary ? 'application/octet-stream' : 'application/json' }), ...headers }, body: payload });
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (digest) return { status: res.status, hex: [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('') };
      let text = ''; for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return { status: res.status, b64: btoa(text), headers: [...res.headers] };
    }, base, method, url, body, headers, digest);
    if (digest) return r;
    return new Response(r.status === 204 ? null : Buffer.from(r.b64, 'base64'), { status: r.status, headers: r.headers });
  };
  const rnd = n => to64(s.randombytes_buf(n));
  // The marks are random here: Spine keeps them and cannot check them. The public key goes beside each key sealed to it.
  const ownerKey = memberIn.publicKey;
  const made = await (await member('POST', '/api/backbone/clinics', { name: 'Clinica Exemplu', public_key: ownerKey, key_slot: memberIn.slot, wrapped: rnd(80), start_mark: rnd(32), recovery_key: rnd(32), recovery_wrapped: rnd(80), recovery_mark: rnd(32) })).json();
  const clinicPath = `/api/backbone/clinics/${made.clinic?.id}`;
  const dropKeys = s.crypto_box_keypair();
  // The app's server vouches for the drop box's key with the app's signing key (docs/clinic-backbone.md, "The drop box's keys"): the page that made the key
  // sends the certificate with it, and Spine keeps no key without one.
  const dropMessage = `spine-dropbox-key:v1\n${app.id}\n${made.clinic?.id}\n1\n${to64(dropKeys.publicKey)}`;
  const dropCertificate = to64(s.crypto_sign_detached(s.from_string(dropMessage), b64(keyFile.sign.private)));
  const uncertified = await member('POST', `${clinicPath}/dropbox`, { version: 1, public_key: to64(dropKeys.publicKey), wrapped: [{ member_id: made.member?.id, public_key: ownerKey, wrapped: rnd(80) }] });
  check(uncertified.status === 400 && (await uncertified.json().catch(() => ({}))).code === 'certificate', `a drop-box key the app did not vouch for is refused (${uncertified.status})`);
  const dropSet = await member('POST', `${clinicPath}/dropbox`, { version: 1, public_key: to64(dropKeys.publicKey), certificate: dropCertificate, wrapped: [{ member_id: made.member?.id, public_key: ownerKey, wrapped: rnd(80) }] });
  const lowered = await member('PUT', `${clinicPath}/deposits/settings`, { confirm_mb: 10 });
  check(!!made.clinic?.id && dropSet.ok && lowered.ok, `the clinic is made, its drop box set up for its owner with the app's certificate of its key, and the size above which accepting is confirmed lowered to 10 MB (${dropSet.status} ${lowered.status})`);
  // Spine tells the owner, by mail and not through the app, of the clinic made in their name and of the drop box's new key, naming who made it.
  let toldOwner = [];
  for (let t = 0; t < 10000 && toldOwner.length < 2; t += 250) { toldOwner = mailsTo(OWNER).filter(m => /clinic/i.test(m.subject)); if (toldOwner.length < 2) await wait(250); }
  check(toldOwner.some(m => m.subject === 'A clinic was created in your name') && toldOwner.some(m => m.subject === 'A new key for a clinic’s drop box' && m.text.includes(OWNER)), `the owner is mailed of the new clinic and of the drop box’s new key, with who made it (${toldOwner.map(m => m.subject).join('; ')})`);

  const openProof = assertFor('/api/backbone/deposits/sessions');
  const openDeposits = () => fetch(`${base}/api/backbone/deposits/sessions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${openProof}` }, body: JSON.stringify({ clinic: made.clinic.id }) });
  const depOpen = await openDeposits();
  const depSession = (await depOpen.json().catch(() => ({}))).session;
  check(!!depSession, `the app’s server opens a drop-box session for the clinic with its own key, for a patient it signed in its own way (${depOpen.status})`);
  check((await openDeposits()).status === 401, 'and the same proof again opens nothing');
  check((await bbCall(depSession, 'GET', '/api/backbone/clinics')).status === 401 && (await member('GET', `/api/backbone/deposits/clinics/${made.clinic.id}`)).status === 401, 'the deposit session opens none of the clinic’s people’s routes, and a clinic session none of the deposit routes');
  const info = await (await bbCall(depSession, 'GET', `/api/backbone/deposits/clinics/${made.clinic.id}`)).json();
  check(info.dropbox?.version === 1 && info.dropbox.public_key === to64(dropKeys.publicKey), 'the patient’s side reads the drop box’s public key and version');
  // The app's page seals a deposit's header to the key only once the app's own key has checked the certificate that comes with it.
  const vouched = (() => { try { return s.crypto_sign_verify_detached(b64(info.dropbox.certificate), s.from_string(`spine-dropbox-key:v1\n${app.id}\n${made.clinic.id}\n${info.dropbox.version}\n${info.dropbox.public_key}`), b64(keyFile.sign.public)); } catch { return false; } })();
  check(vouched, 'and its certificate, which the app’s own key checks before the page seals anything to the key');

  const sendDeposit = async (bytes, label) => {
    const head = s.crypto_box_seal(s.from_string(JSON.stringify({ v: 1, name: label, type: 'application/zip', size: bytes.length, chunks: 1, key: rnd(32), record: rnd(16), patient: 'patient-0042' })), dropKeys.publicKey);
    const start = await bbCall(depSession, 'POST', `/api/backbone/deposits/clinics/${made.clinic.id}/uploads`, { size: bytes.length, header: to64(head), dropbox_version: 1 }, { 'idempotency-key': rnd(16) });
    const body = await start.json();
    let ok = start.ok;
    for (let at = 0; ok && at < bytes.length; at += PIECE) {
      const end = Math.min(at + PIECE, bytes.length);
      const r = await fetch(`${base}${new URL(body.upload.url).pathname}`, { method: 'PUT', headers: { ...body.upload.headers, origin: base, 'content-range': `bytes ${at}-${end - 1}/${bytes.length}`, 'content-type': 'application/octet-stream' }, body: bytes.subarray(at, end) });
      ok = r.status === (end === bytes.length ? 200 : 308);
    }
    // The deposit is followed by its own secret, which the start told this browser once: without it, it is not there.
    const blind = ok ? await bbCall(depSession, 'POST', `/api/backbone/deposits/${body.deposit.id}/finish`) : null;
    const done = ok && blind?.status === 404 ? await bbCall(depSession, 'POST', `/api/backbone/deposits/${body.deposit.id}/finish`, null, { 'x-deposit-secret': body.secret }) : null;
    return { id: body.deposit?.id, ok: !!done?.ok, state: done ? (await done.json()).deposit?.state : null };
  };
  const sealedDeposit = randomBytes(40 * 1024 * 1024);
  const big = await sendDeposit(sealedDeposit, 'scan-exemplu.zip');
  check(big.ok && big.state === 'pending', `a 40 MB file goes to the drop box in pieces and waits for review (${big.state})`);
  const waiting = await (await member('GET', `${clinicPath}/deposits`)).json();
  const entry = waiting.deposits?.find(d => d.id === big.id);
  const opened = entry ? JSON.parse(s.to_string(s.crypto_box_seal_open(b64(entry.header), dropKeys.publicKey, dropKeys.privateKey))) : null;
  check(entry?.state === 'pending' && entry.size === sealedDeposit.length && opened?.name === 'scan-exemplu.zip' && opened.patient === 'patient-0042' && !('sub' in entry), 'the clinic’s person lists it, opens the header with the drop box’s private key, and learns from it whose it is: Spine names nobody');
  const files = await (await member('GET', `${clinicPath}/files`)).json();
  check((files.files ?? []).length === 0, 'it is in no care file while it waits');
  const care = await (await member('POST', `${clinicPath}/files`, { care_team: [made.member?.id], keys: [{ member_id: made.member?.id, public_key: ownerKey, wrapped: rnd(80) }], recovery_wrapped: rnd(80) })).json().catch(() => ({}));
  const fileId = care.file?.file_id ?? care.file?.id;
  const unconfirmed = await member('POST', `${clinicPath}/deposits/${big.id}/accept`, { file: fileId, key_version: care.file?.key_version ?? 1, record: rnd(200) });
  check(unconfirmed.status === 409 && (await unconfirmed.json()).code === 'confirm_large', `accepting a file above the clinic's limit needs the size said back (${refused.status})`);
  const accepted = await member('POST', `${clinicPath}/deposits/${big.id}/accept`, { file: fileId, key_version: care.file?.key_version ?? 1, record: rnd(200), confirm_size: sealedDeposit.length }, { 'idempotency-key': rnd(16) });
  check(accepted.ok && (await accepted.json()).deposit?.state === 'accepted', `with the size said back it is accepted into the care file (${accepted.status})`);
  const readBack = await member('GET', `${clinicPath}/deposits/${big.id}/object`, null, {}, true);
  check(readBack.status === 200 && readBack.hex === createHash('sha256').update(sealedDeposit).digest('hex'), 'the accepted file is read back byte for byte, where it was left');
  const small = await sendDeposit(randomBytes(300000), 'other.zip');
  const rejected = await member('POST', `${clinicPath}/deposits/${small.id}/reject`, null, { 'idempotency-key': rnd(16) });
  check(small.ok && rejected.ok && (await member('GET', `${clinicPath}/deposits/${small.id}/object`)).status === 404, 'a second file is rejected and its bytes are gone');
  const mineNow = (await (await bbCall(depSession, 'GET', `/api/backbone/deposits/clinics/${made.clinic.id}/mine`)).json()).deposits ?? [];
  check(mineNow.find(d => d.id === big.id)?.state === 'accepted' && mineNow.find(d => d.id === small.id)?.state === 'rejected', 'the session that sent them is told where each stands');
  await pat.p.goto(`${base}/robots.txt`);
  const grantNow = await pat.p.evaluate(async () => (await (await fetch('/api/app-grants')).json()).grants?.[0]?.id);
  const patLog = grantNow ? (await pat.p.evaluate(async id => (await (await fetch(`/api/app-grants/${id}/log`)).json()), grantNow)) : {};
  check(!!grantNow && !JSON.stringify(patLog).includes('deposit'), 'nothing of it is in the patient’s own log in Spine, though they have an account there');

  // A patient's chart (docs/clinic-backbone.md, step 10): the app's page makes a key for the sign-in and sends it as `page_key`; the patient's device makes
  // their key for the app's copies from their account, seals its seed to the page and tells the app the public half; the app's server passes the sealed seed
  // on unopened. The care team seals the chart to the public half; the page reads it by its id, with no session, and opens it with the seed.
  const pageSignIn = async (extra) => {
    const pageKey = s.crypto_box_keypair();
    const ver = randomBytes(48).toString('base64url');
    const challengeNow = createHash('sha256').update(ver).digest('base64url');
    // The app's server signs its page's key for this sign-in with the app's signing key (the key file's), as the guide says.
    // For its signed-in patient: bound to the key for the copies the app was told at the patient's approval (`copy_key` in what the device sealed to it).
    const pageKeySig = to64(s.crypto_sign_detached(s.from_string(`spine-page-key:v2\n${app.id}\n${BACK}\n${to64(pageKey.publicKey)}\n${challengeNow}\n${sealed?.copy_key?.public_key}\n${sealed?.copy_key?.version}`), b64(keyFile.sign.private)));
    const qq = new URLSearchParams({ response_type: 'code', client_id: app.id, redirect_uri: BACK, scope: 'openid email', state: 'st-chart', nonce: 'n-chart', code_challenge: challengeNow, code_challenge_method: 'S256', page_key: to64(pageKey.publicKey), page_key_sig: pageKeySig, ...extra });
    const asked = [];
    const onRequest = r => { asked.push(r.url()); if (r.url().startsWith(BACK)) back = new URL(r.url()); };
    pat.p.on('request', onRequest);
    back = null;
    await pat.p.goto(`${base}/connect-app?${qq}`, { waitUntil: 'networkidle0' }).catch(() => undefined);
    if (!back) await pat.unlock();
    for (let t = 0; t < 15000 && !back; t += 250) await wait(250);
    pat.p.off('request', onRequest);
    const landed = back;
    const tk = await (await fetch(`${base}/api/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: landed?.searchParams.get('code') ?? '', client_id: app.id, redirect_uri: BACK, code_verifier: ver, ...(secret ? { client_secret: secret } : {}) }) })).json().catch(() => ({}));
    // The app's server: what the device sealed to it names the key for the copies and the page's key it was sealed to.
    let told = null;
    try {
      const outer = JSON.parse(s.to_string(b64(tk.spine_sealed)));
      const all = b64(outer.box);
      told = JSON.parse(s.to_string(s.crypto_box_open_easy(all.slice(s.crypto_box_NONCEBYTES), all.slice(0, s.crypto_box_NONCEBYTES), b64(outer.from), b64(keyFile.box.private)))).copy_key ?? null;
    } catch { told = null; }
    // The app's page: the seed, opened with the key it made.
    let seed = null;
    try { seed = s.crypto_box_seal_open(b64(tk.spine_page_sealed), pageKey.publicKey, pageKey.privateKey); } catch { seed = null; }
    return { landed, asked, told, seed, pageKey: to64(pageKey.publicKey) };
  };
  const first = await pageSignIn({});
  const patientKey = first.seed ? s.crypto_box_seed_keypair(first.seed) : s.crypto_box_keypair();
  check(!!first.landed?.searchParams.get('code') && first.asked.some(u => u.includes('/api/oauth/unlock')) && !first.asked.some(u => u.includes('/api/oauth/consent')), 'a returning patient whose app’s page sent its key comes back with a code and no window, and nothing they allowed is approved again');
  check(!!first.seed && first.told?.page_key === first.pageKey && first.told?.public_key === to64(patientKey.publicKey), 'the page opens the seed sealed to its key, the app’s server is told only the public half and the page key it was sealed to, and the two make one key');
  const chartV1 = s.crypto_box_seal(s.from_string(JSON.stringify({ clinic: made.clinic.id, file: fileId, teeth: { 36: 'crown' } })), patientKey.publicKey);
  const copyMade = await member('POST', `${clinicPath}/files/${fileId}/copies`, { b64: Buffer.from(chartV1).toString('base64') });
  const copy = (await copyMade.json().catch(() => ({}))).copy;
  check(!!copy?.id, `the care team keeps the patient’s chart sealed to the patient’s key (${copyMade.status})`);
  const readCopy = () => fetch(`${base}/api/backbone/copies/${copy?.id}`, { headers: { origin: 'https://clinic-app.example' } });
  const chartRead = await readCopy();
  const openedChart = chartRead.ok ? JSON.parse(s.to_string(s.crypto_box_seal_open(new Uint8Array(await chartRead.arrayBuffer()), patientKey.publicKey, patientKey.privateKey))) : null;
  check(openedChart?.teeth?.['36'] === 'crown' && chartRead.headers.get('access-control-allow-origin') === '*', 'the patient’s browser reads it by its id, from the app’s page, with no session, and opens it with their key');
  const chartV2 = s.crypto_box_seal(s.from_string(JSON.stringify({ clinic: made.clinic.id, file: fileId, teeth: { 36: 'crown', 37: 'filling' } })), patientKey.publicKey);
  const saved = await member('PUT', `${clinicPath}/files/${fileId}/copies/${copy?.id}`, { b64: Buffer.from(chartV2).toString('base64') }, { 'x-replaces': copy?.version_id ?? '' });
  const newest = await readCopy();
  const openedV2 = newest.ok ? JSON.parse(s.to_string(s.crypto_box_seal_open(new Uint8Array(await newest.arrayBuffer()), patientKey.publicKey, patientKey.privateKey))) : null;
  const versions = await (await fetch(`${base}/api/backbone/copies/${copy?.id}/versions`)).json().catch(() => ({}));
  check(saved.ok && openedV2?.teeth?.['37'] === 'filling' && versions.versions?.length === 2, `the next save is a new version the patient reads, and the earlier one is kept (${saved.status})`);
  // A later visit: the page asks for the key alone (`prompt=unlock`) and gets the same one, sealed to its new key; nothing the patient allowed changes.
  // The patient's tab is at the app's address, which nothing serves here: back on Spine before asking it anything.
  await pat.p.goto(`${base}/robots.txt`);
  const grantsAtChart = await pat.p.evaluate(async () => (await (await fetch('/api/app-grants')).json()).grants.map(g => `${g.id}:${g.state}:${g.inbox_id}`).join());
  const later = await pageSignIn({ prompt: 'unlock' });
  const laterKey = later.seed ? s.crypto_box_seed_keypair(later.seed) : null;
  const reopened = laterKey ? JSON.parse(s.to_string(s.crypto_box_seal_open(new Uint8Array(await (await readCopy()).arrayBuffer()), laterKey.publicKey, laterKey.privateKey))) : null;
  await pat.p.goto(`${base}/robots.txt`);
  const grantsAfter = await pat.p.evaluate(async () => (await (await fetch('/api/app-grants')).json()).grants.map(g => `${g.id}:${g.state}:${g.inbox_id}`).join());
  check(!!later.landed?.searchParams.get('code') && reopened?.teeth?.['37'] === 'filling' && later.told?.page_key === later.pageKey && grantsAfter === grantsAtChart, 'prompt=unlock gives the same key, sealed to the page’s new key, with no window, and the approval and its inbox stay as they were');
  // A page key the app's key did not sign (a server that names one of its own): the key is not given, and the app is told consent_required.
  const stranger64 = s.crypto_sign_keypair();
  const forged = await pageSignIn({ prompt: 'unlock', page_key_sig: to64(s.crypto_sign_detached(s.from_string('spine-page-key:v1'), stranger64.privateKey)) });
  check(forged.landed?.searchParams.get('error') === 'consent_required' && !forged.landed?.searchParams.get('code') && !forged.seed, 'a page key the app’s pinned key did not sign gets no key, and the app is told consent_required');
  // What the app's server would sign for someone who opened its page as anyone else: its own signature, but not for this patient's key. No key either.
  const unboundPage = s.crypto_box_keypair();
  const unboundVer = randomBytes(48).toString('base64url');
  const unboundChallenge = createHash('sha256').update(unboundVer).digest('base64url');
  const unbound = await pageSignIn({ prompt: 'unlock', page_key: to64(unboundPage.publicKey), code_challenge: unboundChallenge, page_key_sig: to64(s.crypto_sign_detached(s.from_string(`spine-page-key:v1\n${app.id}\n${BACK}\n${to64(unboundPage.publicKey)}\n${unboundChallenge}`), b64(keyFile.sign.private))) });
  check(unbound.landed?.searchParams.get('error') === 'consent_required' && !unbound.landed?.searchParams.get('code'), 'a page key the app signed for nobody in particular, as it would for anyone who opens its page, gets no key');
  // The patient is counted for the app: on file (their care file) and treated this month (written to), on the developer's page.
  await dev.p.goto(`${base}/clinic-apps`); await dev.unlock(); await dev.go('/clinic-apps');
  await dev.press('What it used'); await wait(1500);
  const counted = await dev.p.evaluate(() => { const t = document.body.innerText; const n = (label) => Number(new RegExp(`${label}\\s+(\\d+)`).exec(t)?.[1] ?? -1); return { on: n('Patients on file'), treated: n('Patients treated this month') }; });
  check(counted.on >= 1 && counted.treated >= 1, `the developer’s page counts the clinics’ patients on file and treated this month (${counted.on}, ${counted.treated})`);
  // A patient with no Spine account (step 10): the app signed them in its own way, its server opened a session for their page, and the page makes their key with a passkey, in a browser of
  // their own. The clinic's page files an X-ray for them in pieces under a key of its own and shares it with their copy, as what is attached to a visit is.
  const { spineApp } = await import('@omn-edge/spine-client');
  const appServer = spineApp({ url: base, clientId: app.id, redirectUri: BACK, name: 'Clinica Exemplu', keys: keyFile, sodium: s });
  const patientCtx = await browser.createBrowserContext(), patientTab = await patientCtx.newPage();
  const phone = await patientTab.createCDPSession();
  await phone.send('WebAuthn.enable');
  await phone.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, hasPrf: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const patientPage = async (given, run, ...args) => {
    await patientTab.goto(BACK, { waitUntil: 'load' });
    return patientTab.evaluate(async (url, clientId, given, run, args) => {
      const sodium = (await import('libsodium-wrappers-sumo')).default; await sodium.ready;
      const c = await import('spine-client');
      const page = { url, clientId, patient: given.patient, session: given.session };
      if (run === 'begin') { const me = await c.beginPatient(sodium, page, { kind: 'passkey' }, 'maria@example.com'); return { publicKey: me.keys.publicKey, version: me.version }; }
      if (run === 'staff') { try { await c.signInWithPasskey(sodium, { url, clientId }, await c.pageKey()); return { code: 'in' }; } catch (e) { return { code: e.code ?? String(e) }; } }
      const [place] = args, me = await c.openWithPasskey(sodium, page), reader = { server: url };
      const body = c.openCopy(sodium, me.keys, place, (await c.readCopy(reader, place.copy)).bytes);
      const item = body?.items?.[0] && await c.openCopyItem(sodium, reader, place, body.items[0]);
      const bytes = item && await item.read(0, item.header.size);
      return { publicKey: me.keys.publicKey, chart: body?.teeth?.['11'], name: item?.header.name, hex: bytes ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('') : null };
    }, base, app.id, given, run, args).catch(e => ({ error: String(e) }));
  };
  const visit1 = await appServer.patientSession(), madeKey = await patientPage(visit1, 'begin');
  check(visit1.version === 0 && madeKey.version === 1 && /^[A-Za-z0-9_-]{43}$/.test(madeKey.publicKey ?? ''), `a patient with no Spine account makes their key with a passkey in the app (${madeKey.error ?? madeKey.version})`);
  const shared = await memberTab.evaluate(async (base, clinic, patientPublic) => {
    const sodium = (await import('libsodium-wrappers-sumo')).default, c = await import('spine-client');
    const send = async (method, route, body) => {
      const full = `${base}/api/backbone/clinics/${clinic}${route}`, binary = body instanceof Uint8Array;
      const res = await fetch(full, { method, headers: { authorization: `DPoP ${window.member.session}`, dpop: await window.member.proof(method, full, window.member.session), ...(body === undefined ? {} : { 'content-type': binary ? 'application/octet-stream' : 'application/json' }) }, body: body === undefined ? undefined : binary ? body : JSON.stringify(body) });
      const out = await res.json(); if (!res.ok) throw new Error(`${route}: ${JSON.stringify(out)}`); return out;
    };
    const view = await send('GET', ''), me = { id: view.me.id ?? view.me.member_id, public_key: view.me.public_key };
    const care = c.newCareFile(sodium, [me.id], [me], { [me.id]: me.public_key }, { publicKey: view.clinic.recovery_key, kept: view.clinic.recovery_key });
    const file = (await send('POST', '/files', care.body)).file.file_id;
    const xray = crypto.getRandomValues(new Uint8Array(60_000)), name = 'panoramic.dcm', type = 'application/dicom';
    const up = (await send('POST', `/files/${file}/uploads`, { size: c.sealedSize(xray.length), key_version: 1 })).upload;
    await c.sendPieces(up, c.sealedSource(sodium, c.itemKey(sodium, care.f, up.record_id), sodium.randombytes_buf(16), new Blob([xray]), { clinic, file, record: up.record_id, name, type }));
    await send('POST', `/uploads/${up.id}/finish`);
    const items = c.visitItems(sodium, [{ record: up.record_id, version: 1, name, type }], () => care.f);
    const copy = (await send('POST', `/files/${file}/copies`, c.sealCopy(sodium, patientPublic, { clinic, file }, { teeth: { 11: 'filling' }, items }))).copy.id;
    await send('PUT', `/files/${file}/copies/${copy}/items`, { records: items.map(i => i.record), replaces: 0 });
    return { place: { clinic, file, copy }, record: up.record_id, hex: [...new Uint8Array(await crypto.subtle.digest('SHA-256', xray))].map(b => b.toString(16).padStart(2, '0')).join('') };
  }, base, made.clinic.id, madeKey.publicKey).catch(e => ({ error: String(e) }));
  // Another day: the page is loaded again with a new session and holds nothing; the passkey opens the same key.
  const visit2 = await appServer.patientSession(visit1.patient), onDay2 = await patientPage(visit2, 'read', shared.place);
  check(visit2.version === 1 && onDay2.publicKey === madeKey.publicKey && onDay2.chart === 'filling' && onDay2.name === 'panoramic.dcm' && !!shared.hex && onDay2.hex === shared.hex, `on another day the passkey opens their chart and the visit’s X-ray, byte for byte (${shared.error ?? onDay2.error ?? onDay2.name})`);
  const asStaff = await patientPage(visit2, 'staff');
  check(asStaff.code === 'patient', `a patient’s passkey does not sign in at the door of the clinic’s people (${asStaff.code})`);
  await patientCtx.close();
  const clinicLog = (await (await member('GET', `${clinicPath}/log`)).json()).log ?? [];
  check(clinicLog.some(e => e.action === 'copy_read' && e.member_id === 'patient' && e.target_id === copy?.id), 'the clinic’s log says the copy was read, by “patient”: Spine does not know whom');

  // Signing in again without the window (docs/integrations.md): the patient is signed in to Spine and allowed the app before.
  const subOf = idToken => JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString()).sub;
  const verifier2 = randomBytes(48).toString('base64url');
  const challenge2 = createHash('sha256').update(verifier2).digest('base64url');
  const ask = (over = {}) => new URLSearchParams({ response_type: 'code', client_id: app.id, redirect_uri: BACK, scope: 'openid email', prompt: 'none', state: 'st-s', nonce: 'n-s', code_challenge: challenge2, code_challenge_method: 'S256', ...over });
  const exchange2 = async code => (await fetch(`${base}/api/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: app.id, redirect_uri: BACK, code_verifier: verifier2, ...(secret ? { client_secret: secret } : {}) }) })).json().catch(() => ({}));
  const grantsOf = page => page.evaluate(async () => (await (await fetch('/api/app-grants')).json()).grants.map(g => ({ id: g.id, state: g.state, inbox: g.inbox_id ?? g.inbox?.id ?? null })));
  const requested = [];
  pat.p.on('request', r => requested.push(r.url()));
  const comeBack = async (page, url) => {
    // Whichever page is asked, its request to the app's address is the answer.
    const onRequest = r => { if (r.url().startsWith(BACK)) back = new URL(r.url()); };
    page.on('request', onRequest);
    back = null;
    await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    for (let t = 0; t < 15000 && !back; t += 250) await wait(250);
    page.off('request', onRequest);
    return back;
  };
  await pat.p.goto(base, { waitUntil: 'networkidle0' });
  const grantsBefore = await grantsOf(pat.p);
  const silentBack = await comeBack(pat.p, `${base}/connect-app?${ask()}`);
  check(!!silentBack?.searchParams.get('code') && !silentBack.searchParams.get('error') && silentBack.searchParams.get('state') === 'st-s' && !!silentBack.searchParams.get('iss'), 'prompt=none: a patient signed in to Spine who allowed the app comes back with a code and the state, and was shown nothing');
  const silentTokens = await exchange2(silentBack?.searchParams.get('code') ?? '');
  check(silentTokens.spine_sealed === null && silentTokens.spine_page_sealed === null && silentTokens.scope === 'openid email' && subOf(silentTokens.id_token) === subOf(tokens.id_token), 'the silent code gives an ID token with the same sub, the scopes asked, and no sealed part');
  await pat.p.goto(base, { waitUntil: 'networkidle0' });
  check(JSON.stringify(await grantsOf(pat.p)) === JSON.stringify(grantsBefore), 'the grant and its inbox are as they were');
  const needsWindow = await comeBack(pat.p, `${base}/connect-app?${ask({ scope: 'openid email visits' })}`);
  check(needsWindow?.searchParams.get('error') === 'consent_required' && !needsWindow.searchParams.get('code'), 'prompt=none for visits, which the device must seal, goes back with consent_required');
  // No session at all: the same answer an app that was never allowed would get.
  const stranger = await person();
  const strangerBack = await comeBack(stranger.p, `${base}/connect-app?${ask()}`);
  check(strangerBack?.searchParams.get('error') === 'login_required' && !strangerBack.searchParams.get('code'), 'prompt=none with no session goes back with login_required');
  await stranger.ctx.close();

  // The same patient at the window's address, asking only who they are: continued without the window, and Cancel goes back declined.
  requested.length = 0;
  const interactive = ask({ prompt: '' });
  interactive.delete('prompt');
  const remembered = await (async () => { await pat.p.goto(`${base}/connect-app?${interactive}`, { waitUntil: 'networkidle0' }); back = null; await pat.unlock(); for (let t = 0; t < 15000 && !back; t += 250) await wait(250); return back; })();
  check(!!remembered?.searchParams.get('code') && remembered.searchParams.get('state') === 'st-s', 'a returning patient who asks only who they are is taken back with a code at the window\'s address');
  check(requested.some(u => u.includes('/api/oauth/silent')) && !requested.some(u => u.includes('/api/oauth/consent')), 'and no approval was made: the window was not used');
  await pat.p.goto(base, { waitUntil: 'networkidle0' });
  check(JSON.stringify(await grantsOf(pat.p)) === JSON.stringify(grantsBefore), 'and the grant and its inbox are still as they were');
  await pat.p.goto(base, { waitUntil: 'networkidle0' });
  let held = null;
  const intercept = r => { if (r.url().includes('/api/oauth/silent')) { held = r; return; } if (r.url().startsWith(BACK)) { r.abort().catch(() => undefined); return; } r.continue().catch(() => undefined); };
  await pat.p.setRequestInterception(true);
  pat.p.on('request', intercept);
  back = null;
  await pat.p.goto(`${base}/connect-app?${interactive}`, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
  await pat.unlock();
  check(await pat.waitFor('Continuing to Clinica Exemplu', 15000), 'the patient sees "Continuing to" the app, not the window, while it is answered');
  await pat.press('Cancel');
  for (let t = 0; t < 15000 && !back; t += 250) await wait(250);
  check(back?.searchParams.get('error') === 'access_denied' && back.searchParams.get('state') === 'st-s' && !back.searchParams.get('code'), 'Cancel goes back to the app with access_denied, as declining does');
  pat.p.off('request', intercept);
  await pat.p.setRequestInterception(false);
  held?.continue().catch(() => undefined);
  // A request that asks for more is the window, as ever.
  await pat.p.goto(`${base}/connect-app?${ask({ prompt: '', scope: 'openid email visits' })}`, { waitUntil: 'networkidle0' });
  await pat.unlock();
  check(await pat.waitFor('Allow', 15000) && await pat.waitFor('Tick what it may have'), 'a request for visits shows the window');
  // An app that asks for the window in so many words gets it, though the patient allowed it before.
  await pat.p.goto(`${base}/connect-app?${ask({ prompt: 'consent' })}`, { waitUntil: 'networkidle0' });
  await pat.unlock();
  check(await pat.waitFor('Tick what it may have', 15000), 'prompt=consent shows the window, though the patient allowed the app before');
  // The route's limit, or the network: the person gets the window, not a dead end.
  const limited = r => {
    if (r.url().includes('/api/oauth/silent')) { r.respond({ status: 429, contentType: 'application/json', body: '{"error":"too many requests"}' }).catch(() => undefined); return; }
    if (r.url().startsWith(BACK)) { r.abort().catch(() => undefined); return; }
    r.continue().catch(() => undefined);
  };
  await pat.p.setRequestInterception(true);
  pat.p.on('request', limited);
  await pat.p.goto(`${base}/connect-app?${ask({ scope: 'openid email visits' })}`, { waitUntil: 'networkidle0' });
  await pat.unlock();
  check(await pat.waitFor('Tick what it may have', 15000) && !(await pat.text()).includes('This request is not complete'), 'prompt=none that the route limits falls back to the window, not to a dead end');
  pat.p.off('request', limited);
  await pat.p.setRequestInterception(false);
  // She narrows what she allowed, on the window and without her email address: the next prompt=none for it is sent back to the window.
  // `prompt=consent` asks for the window in so many words: a request the approval already covers would otherwise be answered without it.
  // A link for an appointment (docs/integrations.md, step 5): the patient lets the app ask for links, the app sends them to /app-link, and the link's address comes back sealed
  // to the app's box key, which the patient's device checks is the one it pinned when they allowed the app.
  const linksAllowed = await consentWith(pat, 'openid email visits links', 'st-links', { prompt: 'consent' });
  const startsAt = new Date(Date.now() + 26 * 3600_000), endsAt = new Date(startsAt.getTime() + 3600_000);
  const linkAsk = new URLSearchParams({ client_id: app.id, redirect_uri: BACK, clinic: made.clinic.id, starts_at: startsAt.toISOString(), ends_at: endsAt.toISOString(), state: 'st-link', note: 'Control' });
  let linkBack = null;
  const answerBack = r => { if (r.url().startsWith(BACK)) { r.respond({ status: 200, contentType: 'text/html', body: '<p>back at the app</p>' }).catch(() => undefined); return; } r.continue().catch(() => undefined); };
  await pat.p.setRequestInterception(true);
  pat.p.on('request', answerBack);
  await pat.p.goto(`${base}/app-link?${linkAsk}`, { waitUntil: 'networkidle0' });
  await pat.unlock();
  await pat.go(`/app-link?${linkAsk}`);
  const linkOffered = await pat.waitFor('Give the link', 15000);
  if (linkOffered) await pat.press('Give the link');
  for (let t = 0; t < 15000 && !linkBack; t += 250) { await wait(250); if (pat.p.url().startsWith(BACK)) linkBack = new URL(pat.p.url()); }
  pat.p.off('request', answerBack);
  await pat.p.setRequestInterception(false);
  const linkHash = new URLSearchParams(linkBack?.hash.slice(1) ?? '');
  check(linkOffered && /^[A-Za-z0-9_-]{60,}$/.test(linkHash.get('spine_link') ?? '') && linkHash.get('state') === 'st-link', 'a link for an appointment goes back to the app sealed to its pinned box key, after the #, with the state');
  // The app's server opens the reply with the inbox's key and its own, as the guide says (step 5), and finds the clinic and a sealed address, not the address.
  let linkReply = null;
  try {
    const bytes = b64(linkHash.get('spine_link'));
    linkReply = JSON.parse(s.to_string(s.crypto_box_open_easy(bytes.slice(s.crypto_box_NONCEBYTES), bytes.slice(0, s.crypto_box_NONCEBYTES), b64(linksAllowed.sealed?.inbox?.key ?? ''), b64(keyFile.box.private))));
  } catch { /* checked below */ }
  check(linkReply?.v === 2 && linkReply.kind === 'link' && linkReply.clinic === made.clinic.id && linkReply.dropbox_version === 1 && !JSON.stringify(linkReply).includes('/share/') && linkReply.appointment === startsAt.toISOString(),
    'the app’s server opens the reply and finds the clinic, the drop box version and the times, and no address');
  let linkAddress = null;
  try { linkAddress = s.to_string(s.crypto_box_seal_open(b64(linkReply.sealed_address), dropKeys.publicKey, dropKeys.privateKey)); } catch { /* checked below */ }
  let appOpens = false;
  try { s.crypto_box_seal_open(b64(linkReply.sealed_address), b64(keyFile.box.public), b64(keyFile.box.private)); appOpens = true; } catch { /* as it should */ }
  check(!!linkAddress && new URL(linkAddress).pathname.startsWith('/share/') && new URL(linkAddress).hash.length > 1 && !appOpens, 'the clinic’s reviewer opens the address with the drop box’s key, and the app’s own key opens nothing');
  // A clinic the app does not have is refused before the page asks anything, and the app is told so.
  const strayAsk = new URLSearchParams({ client_id: app.id, redirect_uri: BACK, clinic: 'clinic-not-of-this-app', starts_at: startsAt.toISOString(), ends_at: endsAt.toISOString(), state: 'st-stray' });
  await pat.p.goto(`${base}/app-link?${strayAsk}`, { waitUntil: 'networkidle0' });
  await pat.unlock();
  await pat.go(`/app-link?${strayAsk}`);
  const strayRefused = await pat.waitFor('a clinic it does not have on Spine', 15000);
  check(strayRefused, 'a link asked for a clinic that is not the app’s is refused before the page asks anything');
  await consentWith(pat, 'openid', 'st-narrow', { prompt: 'consent' });
  await pat.p.goto(base, { waitUntil: 'networkidle0' });
  const narrowed = await comeBack(pat.p, `${base}/connect-app?${ask()}`);
  check(narrowed?.searchParams.get('error') === 'consent_required' && !narrowed.searchParams.get('code'), 'after the patient narrows what they allowed, prompt=none for their email address goes back with consent_required');
  await pat.p.goto(base, { waitUntil: 'networkidle0' });
  const grantsNow = await grantsOf(pat.p);
  // She ends the app under Account: the next silent request is answered as for a stranger.
  const ended = await pat.p.evaluate(async id => (await fetch(`/api/app-grants/${id}/end`, { method: 'POST' })).ok, grantsNow[0]?.id);
  check(ended, 'the patient ends the app under Account');
  const afterEnd = await comeBack(pat.p, `${base}/connect-app?${ask()}`);
  check(afterEnd?.searchParams.get('error') === 'login_required' && !afterEnd.searchParams.get('code'), 'after that, prompt=none goes back with login_required');

  // What the outbox holds: the mail a test copy would have sent, readable by its owner alone.
  // A mail, sent as the server would send it: on a test copy it is a line in the outbox file, which only its owner reads.
  const asked = await fetch(`${base}/api/auth/forgot`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email: 'mihai@example.test' }) });
  let mail = null;
  for (let t = 0; t < 10000 && !mail; t += 250) { mail = fs.existsSync(outbox) ? fs.readFileSync(outbox, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).find(m => m.to === 'mihai@example.test') : null; if (!mail) await wait(250); }
  check(asked.ok && !!mail && mail.text.includes(`localhost:${front}/`) && (fs.statSync(outbox).mode & 0o777) === 0o600, `a mail is written to the outbox, with its link to this copy, readable by its owner alone (${mail?.subject ?? asked.status})`);
  await dev.ctx.close(); await pat.ctx.close();
} catch (err) {
  check(false, `the run stopped: ${err.stack?.split('\n').slice(0, 3).join(' ')}`);
}
console.log(failed ? 'clinic app check: FAILED' : 'clinic app check: ok');
end(failed ? 1 : 0);
