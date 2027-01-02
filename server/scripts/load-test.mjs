#!/usr/bin/env node
// A load test of a TEST COPY of Spine, with invented accounts: what the routes take when many people sign in and many clinics' apps are at work.
//
//   BASE_URL=http://localhost:3000 OUTBOX=/path/to/outbox.jsonl node server/scripts/load-test.mjs --accounts 20 --seconds 30
//
// The copy must be started as the guide's "Testing an app" says: a name for this machine (SPINE_DOMAIN localhost or *.test), SPINE_REGISTRATION=open, and
// SPINE_MAILER=outbox (the mail, and so the link that confirms each invented address, is written to a file: OUTBOX). The script makes --accounts people
// through the real sign-up, confirmation and sign-in routes, registers one clinic app and opens none of what it does not need, then runs a mix for
// --seconds: sign-ins, the vault listing, writes and reads of the clinic backbone, visits sent to inboxes and the events feed asked about once a minute
// for each app. A clinic app waits for review, as a real one does: give OPEN_APP_CMD, the command that opens one on this copy (for example
// "node dist/cli.js open-app", run in server/ with the copy's DATA_DIR), and the script opens its own; without it only the account routes run. It reports each route's p50, p95 and p99 in milliseconds and its errors.
//
// It REFUSES any address that is not this machine or a name under .test or .localhost, and any that names a real Spine by its domain: it is never to be
// pointed at spinevault.eu, at a Pi's public address or at any server someone runs. What it measures is NOT production: the machine here, a database
// that is SQLite unless the copy was started on Postgres, a single process, and traffic from one address. Use it to find what breaks first, and for a
// comparison before and after a change, not as a number to promise.
import sodium from 'libsodium-wrappers-sumo';
import { askCode, backboneCall, beginAs, memberKey, newClinic, newKeySlot, pageKey, recordReader } from '@omn-edge/spine-client';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const FORBIDDEN = /(^|\.)(spinevault\.eu|cocinda\.net)$/i;

/** Whether a URL is a test copy on this machine: localhost, 127.0.0.1, [::1], a name under .localhost or .test. Nothing else, whatever it is called. */
export function checkTarget(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error(`BASE_URL is not an address: ${raw}`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('BASE_URL must be http or https');
  if (url.username || url.password) throw new Error('BASE_URL must not carry a user or a password');
  const host = url.hostname.toLowerCase();
  if (FORBIDDEN.test(host)) throw new Error(`refusing ${host}: this is a real Spine`);
  const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost') || host.endsWith('.test');
  if (!local) throw new Error(`refusing ${host}: a load test is for a test copy on this machine (localhost, 127.0.0.1, or a name under .test or .localhost)`);
  return url.origin;
}

/**
 * Whether what answers at the address is a test copy, from what it says of itself, before anything is sent to it: it must not redirect (a redirect is never
 * followed), and its issuer (`/.well-known/openid-configuration`, which every Spine answers) must pass `checkTarget` too. An address on this machine that
 * is a tunnel to a real server answers with the real server's issuer, and is refused here, before the first sign-up.
 */
export async function verifyTarget(base) {
  let res;
  try { res = await fetch(`${base}/.well-known/openid-configuration`, { redirect: 'manual' }); } catch (err) { throw new Error(`${base} did not answer: ${err.message}`); }
  if (res.status >= 300 && res.status < 400) throw new Error(`refusing ${base}: it redirected (${res.status}), and a load test follows no redirect`);
  if (!res.ok) throw new Error(`${base} did not describe itself (${res.status}): is it a Spine?`);
  let doc;
  try { doc = await res.json(); } catch { throw new Error(`${base} did not describe itself: is it a Spine?`); }
  if (typeof doc?.issuer !== 'string') throw new Error(`${base} did not name its issuer: is it a Spine?`);
  checkTarget(doc.issuer);
  return doc.issuer;
}

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);
const b64 = n => randomBytes(n).toString('base64url');

async function main() {
  const base = checkTarget(process.env.BASE_URL ?? 'http://localhost:3000');
  // Before any sign-up: what answers there says it is a test copy too.
  const issuer = await verifyTarget(base);
  const accounts = Number(arg('accounts', '10'));
  const seconds = Number(arg('seconds', '20'));
  const outbox = process.env.OUTBOX;
  if (!Number.isInteger(accounts) || accounts < 1 || accounts > 500) throw new Error('--accounts: 1 to 500');
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 3600) throw new Error('--seconds: 1 to 3600');
  if (!outbox) throw new Error('OUTBOX: the file the test copy writes its mail to (SPINE_MAILER=outbox)');

  const stats = new Map();
  const note = (route, ms, ok) => { const s = stats.get(route) ?? { times: [], errors: 0 }; s.times.push(ms); if (!ok) s.errors++; stats.set(route, s); };
  const call = async (route, url, init = {}) => {
    const t = performance.now();
    let res;
    try { res = await fetch(`${base}${url}`, { ...init, redirect: 'manual' }); } catch { note(route, performance.now() - t, false); return null; }
    // A redirect is never followed, and ends the run: it is the address saying that it is not where it seemed.
    if (res.status >= 300 && res.status < 400) throw new Error(`${base}${url} redirected (${res.status}): a load test follows no redirect`);
    note(route, performance.now() - t, res.status < 400);
    return res;
  };
  /** The client package's `fetch`, through the same count: its addresses are whole ones of this copy. */
  const timed = route => async (url, init) => (await call(route, String(url).slice(base.length), init)) ?? new Response('{}', { status: 599 });
  await sodium.ready;
  const json = (cookie, method, body, extra = {}) => ({ method, headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });

  // The invented people: signed up, confirmed by the link in the outbox, signed in, as the guide's flow has them.
  const run = randomBytes(3).toString('hex');
  const people = [];
  const password = `Load-test-${b64(9)}-pw`;
  for (let i = 0; i < accounts; i++) {
    const email = `load-${run}-${i}@example.test`;
    const reg = await call('sign-up', '/api/auth/register', json(null, 'POST', { email, password, consent_health_data: true, accept_terms: true }));
    if (!reg?.ok) throw new Error(`sign-up failed (${reg?.status}); the copy needs SPINE_REGISTRATION=open and SPINE_MAILER=outbox`);
    people.push({ email });
  }
  await new Promise(r => setTimeout(r, 500));
  if (!fs.existsSync(outbox)) throw new Error(`no mail was written to ${outbox}: the copy needs SPINE_MAILER=outbox`);
  const mails = fs.readFileSync(outbox, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  for (const p of people) {
    const mail = mails.find(m => m.to === p.email);
    const token = mail && /\/verify#([A-Za-z0-9_-]+)/.exec(mail.text)?.[1];
    if (!token) throw new Error(`no confirmation link was written for ${p.email}`);
    const v = await call('confirm address', '/api/auth/verify', json(null, 'POST', { token }));
    if (!v?.ok) throw new Error(`confirming ${p.email} failed (${v?.status})`);
  }
  const signIn = async p => {
    const res = await call('sign-in', '/api/auth/login', json(null, 'POST', { email: p.email, password }));
    if (!res?.ok) return false;
    p.cookie = res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    return true;
  };
  for (const p of people) if (!(await signIn(p))) throw new Error(`signing in ${p.email} failed`);
  console.log(`${people.length} invented people signed up, confirmed and signed in on ${base}`);

  // One clinic app, registered by the first person, opened with OPEN_APP_CMD; every person then allows it (visits), which gives each an inbox, and begins as a person of a clinic
  // inside it (a code from the outbox and a password), with a clinic of their own, and the app's feed is asked about once a minute with an assertion signed by its own key.
  const owner = people[0];
  const appKeys = generateKeyPairSync('ed25519');
  const appSignKey = appKeys.publicKey.export({ format: 'jwk' }).x;
  const REDIRECT = 'http://localhost:4000/after-spine';
  const made = await call('register app', '/api/clinic-apps', json(owner.cookie, 'POST', { name: `Load ${run}`, redirect_uris: [REDIRECT], sign_key: appSignKey, box_key: b64(32) }));
  const appId = made?.ok ? (await made.json()).app?.id : null;
  let clinicOn = false;
  if (appId && process.env.OPEN_APP_CMD) {
    const [cmd, ...cmdArgs] = process.env.OPEN_APP_CMD.split(/\s+/);
    try { execFileSync(cmd, [...cmdArgs, appId], { cwd: process.env.OPEN_APP_DIR ?? process.cwd(), stdio: 'pipe' }); clinicOn = true; } catch (err) { console.log(`the app could not be opened (${err.message.split('\n')[0]}): the clinic parts are skipped`); }
  } else console.log(appId ? `one clinic app registered (${appId}) and not opened: set OPEN_APP_CMD to open it; the clinic parts are skipped` : 'the clinic app could not be registered: the clinic parts are skipped');
  if (clinicOn) {
    // The version of the app the consent page shows goes with each approval, as the page sends it.
    const shown = await call('the app as the window shows it', `/api/oauth/apps/${appId}?${new URLSearchParams({ redirect_uri: REDIRECT })}`, json(people[0]?.cookie, 'GET'));
    const version = shown?.ok ? (await shown.json()).app?.version ?? 0 : 0;
    for (const p of people) {
      const verifier = b64(48);
      const inboxToken = b64(32);
      p.inbox = { id: b64(18), token: inboxToken };
      const consent = await call('allow app', '/api/oauth/consent', json(p.cookie, 'POST', {
        client_id: appId, version, redirect_uri: REDIRECT, scope: ['openid', 'visits'], code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null,
        inbox: { id: p.inbox.id, profile_id: 'profile-1', public_key: b64(32), sealed_private_key: b64(40), token_hash: createHash('sha256').update(inboxToken).digest('hex'), clinic_pin: b64(32) },
      }));
      if (!consent?.ok) p.inbox = null;
      const page = { url: base, clientId: appId, fetch: timed('clinic sign-in') }, key = await pageKey();
      try {
        const codeId = await askCode(page, key, p.email, 'en');
        const code = () => fs.readFileSync(outbox, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(m => m.to === p.email).map(m => /\b(\d{6})\b/.exec(m.subject)?.[1]).filter(Boolean).at(-1);
        for (let n = 0; n < 50 && !code(); n++) await new Promise(r => setTimeout(r, 100));
        const me = await beginAs(sodium, page, key, { codeId, code: code() ?? '', email: p.email, name: 'Ana Exemplu', way: { kind: 'password', password }, language: 'en' });
        const slot = newKeySlot(sodium), made = newClinic(sodium, 'Clinica Exemplu', { slot, keys: memberKey(sodium, appId, me.secret, slot) });
        p.at = route => ({ server: base, session: me.session, key, fetch: timed(route) });
        const clinic = await backboneCall(p.at('make clinic'), 'POST', '/clinics', made.body);
        p.clinic = clinic.status === 200 ? clinic.body.clinic.id : null;
      } catch (err) { console.log(`${p.email} did not begin at the clinic: ${err.message}`); }
    }
    console.log(`${people.filter(p => p.clinic).length} of ${people.length} cabinets set up on the backbone, ${people.filter(p => p.inbox).length} inboxes made`);
  }
  const feed = async () => {
    const part = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const head = `${part({ alg: 'EdDSA', typ: 'JWT' })}.${part({ iss: appId, sub: appId, aud: `${issuer}/api/apps/events`, iat: now, exp: now + 120, jti: b64(18) })}`;
    await call('events feed', '/api/apps/events', { headers: { authorization: `Bearer ${head}.${sign(null, Buffer.from(head), appKeys.privateKey).toString('base64url')}` } });
  };

  // The mix: every person does one thing at a time, chosen at random, for the time given; the app's feed is asked about once a minute.
  const until = Date.now() + seconds * 1000;
  const doing = async (p, first) => {
    let lastFeed = 0;
    let record = null;
    while (Date.now() < until) {
      if (clinicOn && first && Date.now() - lastFeed > 60_000) { lastFeed = Date.now(); await feed(); }
      const pick = Math.random();
      if (pick < 0.03) await signIn(p);
      else if (pick < 0.32) await call('vault listing', '/api/vault/objects', { headers: { cookie: p.cookie } });
      else if (pick < 0.42) await call('account', '/api/auth/me', { headers: { cookie: p.cookie } });
      else if (pick < 0.52) await call('inbox list', '/api/inboxes', { headers: { cookie: p.cookie } });
      else if (clinicOn && p.clinic && pick < 0.72) {
        const res = await backboneCall(p.at('backbone record write'), 'POST', `/clinics/${p.clinic}/files/chart-${(Math.random() * 20) | 0}/records`, new Uint8Array(randomBytes(2000 + ((Math.random() * 48_000) | 0))), { 'x-key-version': '1', 'idempotency-key': b64(18) });
        if (res.status === 200) record = res.body.record.id;
      } else if (clinicOn && p.clinic && record && pick < 0.85) await recordReader(p.at('backbone record read'), p.clinic, record).read(0, 1999);
      else if (clinicOn && p.inbox) await call('inbox delivery', `/api/inbox/${p.inbox.id}/deliveries`, json(null, 'POST', { body: b64(3000) }, { authorization: `Bearer ${p.inbox.token}` }));
      else await call('account', '/api/auth/me', { headers: { cookie: p.cookie } });
      await new Promise(r => setTimeout(r, 20 + Math.random() * 80));
    }
  };
  const started = performance.now();
  await Promise.all(people.map((p, i) => doing(p, i === 0)));
  const took = (performance.now() - started) / 1000;

  console.log(`\nroute                         calls   errors     p50     p95     p99   (ms; ${took.toFixed(1)} s, ${people.length} people)`);
  let total = 0;
  for (const [route, s] of [...stats.entries()].sort()) {
    const sorted = s.times.slice().sort((a, b) => a - b);
    total += sorted.length;
    console.log(`${route.padEnd(28)} ${String(sorted.length).padStart(6)} ${String(s.errors).padStart(8)} ${percentile(sorted, 50).toFixed(0).padStart(7)} ${percentile(sorted, 95).toFixed(0).padStart(7)} ${percentile(sorted, 99).toFixed(0).padStart(7)}`);
  }
  console.log(`\n${total} calls, ${(total / took).toFixed(1)} a second. Not production: this machine, one process, one address.`);
  // A digest of what was asked, so two runs can be told apart.
  console.log(`run ${run}, ${createHash('sha256').update([...stats.keys()].join()).digest('hex').slice(0, 8)}`);
}

// Run only as a script: the test imports `checkTarget`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => { console.error(`load-test: ${err.message}`); process.exit(1); });
}
