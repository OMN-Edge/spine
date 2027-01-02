// The buy flow in a browser against the stand-in billing service: `npm run check:buy-flow` in web/ (needs `npm run build` and Google Chrome). A buyer goes from the pricing page to the
// plans, and the page to pay on opens over them; closes it, by its own button and with Escape; is sent to the page itself where it cannot be framed, and comes back without paying; pays, with
// the records still open, and the plan is theirs once the service's signed event came; reads the invoice; stops the plan and keeps it;
// moves up; buys a top-up; withdraws, and is told when it is paid back. Then the same account as a clinic app's developer: what its clinics cost, billing set up with a maximum, a month above it agreed to and invoiced. The app is served with the production content security policy and permissions policy, so a step it would block fails here. No provider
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
const CSP = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8').match(/Content-Security-Policy "([^"]+)"/)[1].replace('{$SPINE_RELAY_URL:}', '').replace('{$SPINE_BILLING_URL:}', billing.url);
const PERMISSIONS = fs.readFileSync(path.join(root, 'Caddyfile'), 'utf8').match(/Permissions-Policy "([^"]+)"/)[1];
const proxy = http.createServer((req, res) => {
  const up = http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers }, r => { res.writeHead(r.statusCode, { ...r.headers, 'content-security-policy': CSP, 'permissions-policy': PERMISSIONS }); r.pipe(res); });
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
/** A page of the billing service's, once it is open over ours and drawn: the one to pay on, or to withdraw on. */
const over = async (part, ms = 20000) => { for (let t = 0; t < ms; t += 100) { const f = p.frames().find(f => f !== p.mainFrame() && f.url().includes(part)); if (f && await f.$('button').catch(() => null)) return f; await wait(100); } throw new Error(`the page ${part} did not open over the app`); };
const payment = ms => over('/pay/', ms);
const press = async (frame, label) => { for (const b of await frame.$$('button')) if (await b.evaluate(e => e.textContent.trim()) === label) return b.click(); throw new Error(`the payment page has no "${label}"`); };
const closed = async (ms = 5000) => { for (let t = 0; t < ms; t += 100) { if (p.frames().length === 1) return true; await wait(100); } return false; };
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
  let pay = await payment();
  check(p.url().startsWith(`${base}/plans`) && (await browser.pages()).length === tabs, '“Choose” opens the payment page over the plans, at the app’s own address');
  const asked = await pay.evaluate(() => document.body.innerText);
  check(asked.includes('Pay 39 EUR') && asked.includes(BUYER), 'which charges the founding price that was shown');
  check(await pay.evaluate(() => document.featurePolicy.allowsFeature('payment')), 'and may offer Apple Pay and Google Pay');
  await shot('pay-d', false);
  await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 }); await wait(300); await shot('pay-m', false); await p.setViewport({ width: 1280, height: 900 });
  await press(pay, 'Leave');
  check(await closed() && p.url().startsWith(`${base}/plans`) && !(await text()).includes('Open your records'), 'left unpaid, the plans are there as they were, with the records open');
  await clickText('Choose Premium');
  await payment();
  await p.keyboard.press('Escape');
  check(await closed(), 'Escape closes it too, and “Choose” can be pressed again');

  // Where the service does not let its page be framed, the tab goes to the page itself, and back.
  await billing.order({ do: 'state', ref: 'none', frame: false });
  await clickText('Choose Premium');
  check(await arrivesAt('/pay/') && (await text()).includes('Pay 39 EUR'), 'a payment page that cannot be framed is gone to in this tab');
  // The refusal asked for here is the service's own policy (`frame-ancestors`), not the app's: it is taken off the list of what was blocked.
  blocked.splice(0, blocked.length, ...blocked.filter(b => !b.includes('frame-ancestors')));
  await clickText('Leave');
  check(await waitFor('You left the payment page. Nothing was charged.'), 'left unpaid, the password box says nothing was charged');
  await shot('left-d');
  await unlock();
  check(await waitFor('Choose Premium') && p.url().includes('/plans'), 'and the person is back at the plans');
  check((await billingNow()).plan === 'trial', 'with no plan bought');
  await billing.order({ do: 'state', ref: 'none', frame: true });

  // The address alone gives nothing.
  await p.goto(`${base}/checkout/done?onorat=done&bought=premium`, { waitUntil: 'networkidle0' });
  check(await waitFor('Confirming your payment…') && (await billingNow()).plan === 'trial', 'the address a buyer returns to gives no plan by itself');

  // Paid.
  await go('/plans');
  await waitFor('Choose Premium');
  // From the box a limit opens, over which the payment page opens: both are gone once it is paid.
  await p.evaluate(() => window.dispatchEvent(new CustomEvent('spine:upgrade', { detail: { plan: 'premium', interval: 'year' } })));
  check(await waitFor('Choose Premium yearly'), 'the box a limit opens offers the plan');
  await clickText('Choose Premium yearly');
  await press(await payment(), 'Pay');
  check(await arrivesAt('/checkout/done') && await waitFor('Confirming your payment…', 5000), 'after paying, the page waits for the payment to be confirmed');
  check(await closed() && !(await p.$('dialog')) && !(await text()).includes('Your password is asked next'), 'with the payment page and the box gone and the records still open');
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
  await press(await payment(), 'Pay');
  check(await waitFor('100 pages added.', 25000), 'a top-up is paid the same way, and its pages are added once it is');
  await go('/plans');
  await waitFor('100 more pages');
  await p.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('Add 100 pages for'))?.click());
  await press(await payment(), 'Pay');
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
  check(await waitFor('Withdraw from contract here') && (await text()).includes('You can withdraw from the extra pages you bought until'), 'the account page offers withdrawing from the plan and from the extra pages');
  await p.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent === 'Withdraw from contract here')?.scrollIntoView({ block: 'center' }));
  await shot('account-d-4-withdraw', false);
  await p.setViewport({ width: 390, height: 844 });
  await p.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent === 'Withdraw from contract here')?.scrollIntoView({ block: 'center' }));
  await shot('account-m-4-withdraw', false);
  await p.setViewport({ width: 1280, height: 900 });
  // Closed without confirming, nothing has changed.
  const pagesLeft = async () => (await billingNow()).addons.page_topup.pages_left;
  await clickText('Withdraw from contract here');
  await press(await over('/withdraw/'), 'Close');
  check(await closed() && (await billingNow()).plan === 'family' && await pagesLeft() === 200, 'the page to withdraw on opens over the account, and closing it changes nothing');
  // From one of the two top-ups: its pages go, the plan stays.
  await waitFor('Withdraw from contract here');
  await wait(1500);
  await clickText('Withdraw from contract here');
  await press(await over('/withdraw/'), 'Confirm withdrawal: pages');
  await wait(1500);
  await press(await over('/withdraw/'), 'Close');
  for (let t = 0; t < 10000 && await pagesLeft() !== 100; t += 250) await wait(250);
  check(await pagesLeft() === 100 && (await billingNow()).plan === 'family', 'extra pages are withdrawn from by themselves: they are taken back and the plan goes on');
  check(await waitFor('Extra pages: 350 left', 5000), 'and the card shows what is left without being loaded again');
  await wait(1500);
  await clickText('Withdraw from contract here');
  await press(await over('/withdraw/'), 'Confirm withdrawal: plan');
  await wait(1500);
  await press(await over('/withdraw/'), 'Close');
  check(await waitFor('You have withdrawn from this purchase.'), 'a plan is withdrawn from in the app');
  check((await billingNow()).plan !== 'family', 'and the plan has ended');
  await shot('account-d-5-withdrawn', false);
  await billing.order({ do: 'refund', ref });
  await go('/plans');
  check(await waitFor('Choose Premium'), 'once it is paid back, a plan can be chosen again');
  // The same account registered a clinic app: what its clinics cost, in the free months and after.
  const appId = execFileSync('node', [path.join(import.meta.dirname, 'seed-clinics.mjs'), BUYER], { cwd: path.join(root, 'server'), env, encoding: 'utf8' }).trim().split('\n').at(-1);
  await p.goto(`${base}/developers`, { waitUntil: 'networkidle0' });
  check(await waitFor('What it costs') && (await text()).includes('up to 1,200') && (await text()).includes('€99'), 'the developers’ page says what a clinic costs');
  await shot('developers-d');
  check((await phone('developers-m')) <= 0, 'and has no sideways scroll on a phone');
  await go('/clinic-apps');
  check(await waitFor('What its clinics cost') && (await text()).includes('Free until') && (await text()).includes('would come to €53 a month'), 'an app’s card says what its clinics would cost, and until when they are free');
  await shot('clinics-d-1-free');
  check((await phone('clinics-m-1-free')) <= 0, 'and has no sideways scroll on a phone');
  const most = async value => { const field = await p.$('input[type=number]'); await field.click({ count: 3 }); await field.type(String(value)); };
  check(await p.$eval('input[type=number]', e => e.value) === '110', 'it suggests a maximum of twice that');
  await most(20);
  await clickText('Set up billing');
  check((await (await payment()).evaluate(() => document.body.innerText)).includes('clinics'), 'setting billing up opens the payment page over it');
  await press(await payment(), 'Pay');
  check(await waitFor('Waiting for the payment page’s answer', 5000), 'paid, it waits for the service’s word');
  check(await waitFor('up to €20', 25000) && p.url().includes('/clinic-apps'), 'and says the maximum once it is set up, where the developer was');
  await shot('clinics-d-2-live');
  check((await phone('clinics-m-2-live')) <= 0, 'with no sideways scroll on a phone');
  const shop = `app_${appId}_1`;
  await billing.order({ do: 'month', ref: shop });
  await go('/clinic-apps');
  check(await waitFor('Invoices') && !(await text()).includes('Last month came to'), 'a month that began in the free ones is not charged');
  // The free months over: set back in the database, as the hour's pass would find them.
  execFileSync('sqlite3', [path.join(data, 'spine.db'), `UPDATE app_billing SET free_until = '2020-01-01T00:00:00.000Z' WHERE app_id = '${appId}'`]);
  await billing.order({ do: 'month', ref: shop });
  await go('/clinic-apps');
  check(await waitFor('Last month came to €53') && (await text()).includes('work as before until'), 'a month above the maximum is not charged, and the card says so and by when');
  await shot('clinics-d-3-over');
  check((await phone('clinics-m-3-over')) <= 0, 'with no sideways scroll on a phone');
  // Every language's words in the narrowest place they have, in the dark theme too.
  const key = await p.evaluate(() => Object.keys(localStorage).find(k => /lang/i.test(k)) ?? 'spine.lang');
  for (const lang of ['ro', 'fr', 'de']) {
    await p.evaluate((k, l) => localStorage.setItem(k, l), key, lang);
    await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: lang === 'de' ? 'dark' : 'light' }]);
    await p.goto(`${base}/clinic-apps`, { waitUntil: 'networkidle0' });
    if (await p.$('input[type=password]')) { await p.type('input[type=password]', MASTER); await p.keyboard.press('Enter'); }
    check(await waitFor('Clinica Nord', 30000) && !(await text()).includes('What its clinics cost'), `the card is written in ${lang}`);
    await shot(`clinics-d-3-over-${lang}`);
    check((await phone(`clinics-m-3-over-${lang}`)) <= 0, `and has no sideways scroll on a phone in ${lang}`);
  }
  await p.evaluate(k => localStorage.setItem(k, 'en'), key);
  await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: process.env.THEME ?? 'light' }]);
  await go('/clinic-apps');
  await waitFor('Agree to the sum');
  await clickText('Agree to the sum');
  const agreeing = await over('/use/');
  await agreeing.$eval('input', e => { e.value = '80'; });
  await press(agreeing, 'Agree');
  await wait(2500);
  await press(await over('/use/'), 'Close');
  check(await waitFor('up to €80', 10000) && !(await text()).includes('Last month came to'), 'agreed to on the service’s page, it is paid and nothing is owed');
  await clickText('Invoices');
  check(await waitFor('Spine for clinics') && (await text()).includes('€53'), 'and its invoice is on the card');
  await clickText('Stop billing');
  check(await waitFor('add none until you set it up again'), 'stopping says what follows before it is done');
  await shot('clinics-d-4-stop');
  await clickText('Stop billing');
  check(await waitFor('Billing stops on'), 'and is done by a second press');
  await clickText('Go on paying each month');
  check(await waitFor('up to €80'), 'and undone by one');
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
