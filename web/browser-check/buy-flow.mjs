// The buy flow in a browser against the stand-in billing service: `npm run check:buy-flow` in web/ (needs `npm run build` and Google Chrome). A buyer goes from the pricing page to the
// plans, to the page to pay on in the same tab and back without paying; pays, and the plan is theirs once the service's signed event came; reads the invoice; stops the plan and keeps it;
// moves up; buys a top-up; withdraws, and is told when it is paid back. The app is served with the production content security policy, so a step it would block fails here. No provider
// is called and nothing is paid. Screenshots, desktop and phone, to <outdir> (default .workspace/ux/<today>/buy), which git does not track. No record here is a real person's.
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { startBilling } from './billing.mjs';
import { answerWhenServerGone } from './proxy-error.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(process.argv[2] ?? path.join(root, '.workspace', 'ux', new Date().toISOString().slice(0, 10), 'buy'));
fs.mkdirSync(out, { recursive: true });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-buy-check-'));
const UNSAFE = new Set([3659, 4045, 4190]);
let port;
do { port = 3300 + Math.floor(Math.random() * 500); } while ([port, port + 1000].some(n => UNSAFE.has(n)));
const front = port + 1000;
const base = `http://localhost:${front}`;
const BUYER = 'buyer@example.com';
const MASTER = 'quartz-meadow-5Rk-lantern-ferry-27';

const billing = await startBilling({ origin: base, eventsTo: `http://127.0.0.1:${port}` });
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, DATA_DIR: data, SESSION_SECRET: 'buy-flow-check-secret-buy-flow-check-1234', PORT: String(port), SPINE_DOMAIN: `localhost:${front}`, SPINE_PARSER: 'text', ...billing.env,
};
const password = execFileSync('node', ['dist/cli.js', 'create-user', BUYER], { cwd: path.join(root, 'server'), env, encoding: 'utf8' }).match(/password \(shown once\): (\S+)/)[1];
const CSP = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8').match(/Content-Security-Policy "([^"]+)"/)[1].replace('{$SPINE_RELAY_URL:}', '');
const proxy = http.createServer((req, res) => {
  const up = http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers }, r => { res.writeHead(r.statusCode, { ...r.headers, 'content-security-policy': CSP }); r.pipe(res); });
  answerWhenServerGone(up, res);
  req.pipe(up);
}).listen(front);
const server = spawn('node', ['dist/index.js'], { cwd: path.join(root, 'server'), env, stdio: ['ignore', 'ignore', 'inherit'] });
for (let w = 0; ; w += 250) { if (w > 30000) throw new Error('the server did not start'); try { await fetch(`http://127.0.0.1:${port}/`); break; } catch { await new Promise(r => setTimeout(r, 250)); } }

const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: (process.env.CHROME_FLAGS ?? '').split(/\s+/).filter(Boolean), defaultViewport: { width: 1280, height: 900 } });
const p = await browser.newPage();
const blocked = [];
p.on('console', m => { if (/Content.Security.Policy/i.test(m.text())) blocked.push(m.text().slice(0, 200)); });
await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: process.env.THEME ?? 'light' }]);
const wait = ms => new Promise(r => setTimeout(r, ms));
// A page that is being left has no text yet: the next look finds it.
const text = () => p.evaluate(() => document.body?.innerText ?? '').catch(() => '');
const waitFor = async (s, ms = 20000) => { for (let t = 0; t < ms; t += 250) { if ((await text()).includes(s)) return true; await wait(250); } return false; };
let failed = false;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed = true; };
const shot = async (name, fullPage = true) => { await p.screenshot({ path: path.join(out, `${name}.png`), fullPage }); };
const phone = async name => { await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 }); await wait(400); const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); if (over > 0) console.log(`     ${name}: ${over}px too wide, past the edge:`, JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('body *')].map(e => [e, e.getBoundingClientRect()]).filter(([, r]) => r.right > window.innerWidth + 1 && r.width > 0).map(([e, r]) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 60)} ${Math.round(r.left)}-${Math.round(r.right)}`).slice(0, 8)))); await shot(name); await p.setViewport({ width: 1280, height: 900 }); return over; };
const clickText = async (label, within = 'button, a') => {
  const el = (await p.evaluateHandle((label, within) => [...document.querySelectorAll(within)].find(b => b.textContent.trim() === label && !b.disabled), label, within)).asElement();
  if (!el) throw new Error(`nothing enabled says "${label}"`);
  await el.click();
};
/** Types the password where the page asks for it: a page loaded afresh opens with the records locked, since the key is not kept across a load. */
const unlock = async () => {
  if (!(await text()).includes('Open your records') || !(await p.$('input[type=password]'))) return;
  await p.type('input[type=password]', MASTER);
  await clickText('Open');
  for (let t = 0; t < 30000 && (await text()).includes('Open your records'); t += 250) await wait(250);
  await wait(500);
};
const go = async route => { await p.goto(`${base}${route}`, { waitUntil: 'networkidle0' }); await unlock(); };
/** Waits for the tab to be at an address that holds `part`. */
const arrivesAt = async (part, ms = 20000) => { for (let t = 0; t < ms; t += 100) { if (p.url().includes(part)) return true; await wait(100); } return false; };
const billingNow = () => p.evaluate(async () => (await fetch('/api/billing')).json());

try {
  // Signed out, the prices are the service's.
  await p.goto(`${base}/pricing`, { waitUntil: 'networkidle0' });
  check(await waitFor('€49') && (await text()).includes('Sold by Exemplu Software SRL'), 'the pricing page has the service’s prices and names the seller');
  await shot('pricing-d');
  check((await phone('pricing-m')) <= 0, 'the pricing page has no sideways scroll on a phone');

  // Sign in, agree, make the vault: the account's pages need the records open.
  await p.goto(`${base}/login`, { waitUntil: 'networkidle0' });
  await p.type('input[type=email]', BUYER); await p.type('input[type=password]', password); await clickText('Sign in');
  check(await waitFor('Before you start'), 'signed in');
  for (const c of await p.$$('input[type=checkbox]')) await c.click();
  await clickText('Agree and continue');
  check(await waitFor('Protect your records'), 'agreed to the terms');
  const pw = await p.$$('input[type=password]'); await pw[0].type(MASTER); await pw[1].type(MASTER); await clickText('Continue');
  check(await waitFor('recovery kit', 30000), 'made the vault');
  await (await p.$('input[type=checkbox]')).click(); await clickText('Continue');
  check(await waitFor('Timeline', 30000), 'the records are open');

  // The plans, and to the payment page and back without paying.
  await go('/plans?interval=month');
  check(await waitFor('Choose Premium') && (await text()).includes('€4.99'), 'the plans page opens on the period in its address');
  await go('/plans');
  check(await waitFor('Choose Premium') && (await text()).includes('€39'), 'the plans page offers Premium at the founding price');
  await shot('plans-d');
  check((await phone('plans-m')) <= 0, 'the plans page has no sideways scroll on a phone');
  const tabs = (await browser.pages()).length;
  await clickText('Choose Premium');
  check(await arrivesAt('/pay/') && (await browser.pages()).length === tabs, '“Choose” goes to the payment page in the same tab');
  check((await text()).includes('Pay 39 EUR') && (await text()).includes(BUYER), 'which charges the founding price that was shown');
  await clickText('Leave');
  check(await waitFor('You left the payment page. Nothing was charged.'), 'left unpaid, the password box says nothing was charged');
  await shot('left-d');
  await unlock();
  check(await waitFor('Choose Premium') && p.url().includes('/plans'), 'and the person is back at the plans');
  check((await billingNow()).plan === 'trial', 'with no plan bought');

  // The address alone gives nothing.
  await p.goto(`${base}/checkout/done?onorat=done&bought=premium`, { waitUntil: 'networkidle0' });
  check(await waitFor('Confirming your payment…') && (await billingNow()).plan === 'trial', 'the address a buyer returns to gives no plan by itself');

  // Paid.
  await go('/plans');
  await waitFor('Choose Premium');
  await clickText('Choose Premium');
  await arrivesAt('/pay/');
  await clickText('Pay');
  check(await arrivesAt('/checkout/done') && await waitFor('Confirming your payment…', 5000), 'after paying, the page waits for the payment to be confirmed, before the password is asked');
  await shot('done-d-1-waiting');
  check(await waitFor('Premium is active.', 20000), 'and says the plan is active once it is');
  check(await waitFor('Invoice TST-0001 is on your account page.', 20000) && (await text()).includes('You paid €39 today.'), 'with what was paid and the invoice');
  await shot('done-d-2-active');
  check((await phone('done-m')) <= 0, 'the page after paying has no sideways scroll on a phone');

  // The account: the plan, the invoice's PDF, stopping and keeping.
  await go('/account');
  check(await waitFor('Your plan: Premium') && (await text()).includes('TST-0001'), 'the account has the plan and its invoice');
  await shot('account-d-1');
  check((await phone('account-m')) <= 0, 'the account page has no sideways scroll on a phone');
  const pdf = await p.evaluate(async () => {
    const { invoices } = await (await fetch('/api/billing/invoices')).json();
    const link = await (await fetch('/api/billing/invoices/pdf', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref: invoices[0].ref }) })).json();
    const file = await fetch(link.url);
    return { status: file.status, type: file.headers.get('content-type'), start: (await file.text()).slice(0, 5) };
  });
  check(pdf.status === 200 && pdf.start === '%PDF-', `the invoice opens as a PDF (${pdf.status}, ${pdf.type})`);
  await clickText('Cancel plan');
  check(await waitFor('Your subscription ends on'), 'cancelling is one press, and says until when the plan stays');
  await shot('account-d-2-ending', false);
  await clickText('Keep Premium');
  check(await waitFor('Renews on'), 'and so is keeping it');

  // A higher plan, with its price before it.
  await go('/plans');
  await waitFor('Change to Family');
  await clickText('Change to Family');
  check(await waitFor('today', 20000), 'a higher plan says what it costs today first');
  await wait(800);
  await shot('upgrade-d');
  await clickText('Change to Family', '[role=dialog] button, dialog button');
  check(await waitFor('You now have Family'), 'and is the account’s at once');

  // A top-up, once.
  await go('/plans');
  await waitFor('100 more pages');
  await p.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('Add 100 pages for'))?.click());
  check(await arrivesAt('/pay/'), 'a top-up goes to the payment page too');
  await clickText('Pay');
  check(await waitFor('100 pages added.', 25000), 'and its pages are added once it is paid');
  await go('/plans');
  await waitFor('100 more pages');
  await p.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('Add 100 pages for'))?.click());
  await arrivesAt('/pay/');
  await clickText('Pay');
  check(await arrivesAt('/checkout/done') && await waitFor('Confirming your payment…', 5000), 'a second one is waited for, though pages of the first are left');
  check(await waitFor('100 pages added.', 25000), 'and said once it is paid');

  // The renewal fails: the service's word reaches the card. The service knows the account by its id, as the checkouts name it.
  const { checkouts } = await billing.order({ do: 'state', ref: 'none' });
  const ref = checkouts[0].ref;
  await billing.order({ do: 'fail', ref });
  await go('/account');
  check(await waitFor('Try the payment again'), 'a renewal that failed is said on the plan card');
  await shot('account-d-3-failed', false);
  await clickText('Try the payment again');
  check(await waitFor('The payment went through.'), 'and is paid again from there');
  await billing.order({ do: 'fail', ref });
  await go('/account');
  await waitFor('Try the payment again');
  await billing.order({ do: 'settle', ref });
  await clickText('Try the payment again');
  check(await waitFor('Nothing is owed, so nothing was charged.') && !(await text()).includes('The payment went through.'), 'one that was settled meanwhile is said to be owed no more, and not to have been paid now');

  // Withdrawing.
  await go('/account');
  await waitFor('Withdraw from this purchase');
  await clickText('Withdraw from this purchase');
  await waitFor('Withdraw and end my plan');
  await shot('account-d-4-withdraw', false);
  await clickText('Withdraw and end my plan');
  check(await waitFor('You have withdrawn from this purchase.'), 'a purchase is withdrawn from in the app');
  check((await billingNow()).plan !== 'family', 'and the plan has ended');
  await shot('account-d-5-withdrawn', false);
  await billing.order({ do: 'refund', ref });
  await go('/plans');
  check(await waitFor('Choose Premium'), 'once it is paid back, a plan can be chosen again');
  check(blocked.length === 0, `nothing on the way was blocked by the content security policy${blocked.length ? `: ${blocked[0]}` : ''}`);
} catch (err) {
  failed = true;
  console.log(`FAIL ${err instanceof Error ? err.message : String(err)}`);
  await shot('failure').catch(() => undefined);
} finally {
  await browser.close();
  server.kill();
  proxy.close();
  billing.close();
  fs.rmSync(data, { recursive: true, force: true });
}
console.log(`screenshots in ${out}`);
process.exit(failed ? 1 : 0);
