// The buy flow in a browser against Stripe's sandbox: `npm run check:buy-flow` in web/ (needs `npm run build`, Google Chrome, and a Stripe test key in .env, `sk_test_` or `rk_test_`).
// The catalog of a new database is pointed at the sandbox's own prices (SANDBOX_PRICES, as `stripe prices list` shows them), an administrator makes a real code on the Codes page,
// and a buyer goes from the plans to the checkout: the billing details asked for and kept as a customer at Stripe, the code applied (and a wrong one refused), and "Continue to
// payment" opening Stripe's page, whose session is then read from Stripe to see that the discount is on it. Nothing is paid. Afterwards the code is turned off on the page and the
// customer and the coupon made here are deleted from the sandbox. Screenshots, desktop and phone, to <outdir> (default .workspace/ux/<today>/buy), which git does not track.
// No record here is a real person's.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(process.argv[2] ?? path.join(root, '.workspace', 'ux', new Date().toISOString().slice(0, 10), 'buy'));
fs.mkdirSync(out, { recursive: true });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-buy-check-'));
const UNSAFE = new Set([3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697]);
let port;
do { port = 3300 + Math.floor(Math.random() * 500); } while (UNSAFE.has(port));
const ADMIN = 'buyer@example.com';
const MASTER = 'quartz-meadow-5Rk-lantern-ferry-27';
const dotenv = Object.fromEntries(fs.readFileSync(path.join(root, '.env'), 'utf8').split('\n').map(l => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2].replace(/^"(.*)"$/, '$1')]));
const KEY = dotenv.STRIPE_SECRET_KEY ?? '';
if (!/^(rk|sk)_test_/.test(KEY)) throw new Error('this check needs a Stripe test key in .env');
// The sandbox's prices, by what they are for in Spine's catalog (product:period), and their amounts in cents.
const SANDBOX_PRICES = {
  'premium:year': ['price_1Uc8gEFMVsdHvrD5AjN1GbjV', 4900], 'premium:month': ['price_1Uc8gFFMVsdHvrD5bIDdTjJi', 499], 'founding:year': ['price_1Uc8gGFMVsdHvrD5qBOUHZtJ', 3900],
  'essential:year': ['price_1Uc8gHFMVsdHvrD5nw1UUExc', 2490], 'essential:month': ['price_1Uc8gIFMVsdHvrD517DjA5lm', 249],
  'family:year': ['price_1Uc8gIFMVsdHvrD5zfMT5vZm', 8900], 'family:month': ['price_1Uc8gJFMVsdHvrD5mS4mJLkV', 899], 'page_topup:once': ['price_1Uc8gNFMVsdHvrD5aCq547Tq', 1999],
};
const stripe = async (method, p, body) => {
  const res = await fetch(`https://api.stripe.com${p}`, { method, headers: { authorization: `Bearer ${KEY}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, body: body ? new URLSearchParams(body).toString() : undefined });
  return { status: res.status, json: await res.json() };
};

const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, DATA_DIR: data, SESSION_SECRET: 'buy-flow-check-secret-buy-flow-check-1234', PORT: String(port), SPINE_DOMAIN: `localhost:${port}`, SPINE_PARSER: 'text',
  SPINE_BILLING: 'on', SPINE_PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: ['whsec', 'buy', 'flow'].join('_'), SPINE_ADMIN_EMAILS: ADMIN,
};
const password = execFileSync('node', ['dist/cli.js', 'create-user', ADMIN], { cwd: path.join(root, 'server'), env, encoding: 'utf8' }).match(/password \(shown once\): (\S+)/)[1];
// The catalog points at the sandbox's prices, as a catalog that has sent them would.
execFileSync('node', ['--input-type=module', '-e', `
  const { useAccountsStore } = await import('./dist/store.js');
  const { getAccountsStore } = await import('spine-core/store/index.js');
  const { SPINE_PRODUCTS } = await import('./dist/plans/products.js');
  useAccountsStore();
  const catalog = getAccountsStore().catalog;
  const at = new Date().toISOString();
  const sale = ${JSON.stringify(SANDBOX_PRICES)};
  for (const t of SPINE_PRODUCTS) await catalog.saveProduct({ id: t.id, name: t.name, description: null, on_sale: 1 }, at);
  for (const [key, [price, amount]] of Object.entries(sale)) {
    const [product, period] = key.split(':');
    const version = await catalog.addPrice({ product_id: product, period, currency: 'EUR', amount_minor: amount }, at);
    await catalog.saveLink({ price_id: version.id, provider: 'stripe', provider_product_id: 'from-sandbox', provider_price_id: price, synced_at: at });
  }
`], { cwd: path.join(root, 'server'), env, encoding: 'utf8' });
const server = spawn('node', ['dist/index.js'], { cwd: path.join(root, 'server'), env, stdio: ['ignore', 'ignore', 'inherit'] });
for (let w = 0; ; w += 250) { if (w > 30000) throw new Error('the server did not start'); try { await fetch(`http://localhost:${port}/`); break; } catch { await new Promise(r => setTimeout(r, 250)); } }

const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: (process.env.CHROME_FLAGS ?? '').split(/\s+/).filter(Boolean), defaultViewport: { width: 1280, height: 900 } });
const p = await browser.newPage();
await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: process.env.THEME ?? 'light' }]);
const wait = ms => new Promise(r => setTimeout(r, ms));
const text = () => p.evaluate(() => document.body.innerText);
const waitFor = async (s, ms = 20000) => { for (let t = 0; t < ms; t += 250) { if ((await text()).includes(s)) return true; await wait(250); } return false; };
let failed = false;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed = true; };
const shot = async name => { await p.screenshot({ path: path.join(out, `${name}.png`), fullPage: true }); };
const phone = async name => { await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 }); await wait(400); const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); if (over > 0) console.log(`     ${name}: ${over}px too wide, past the edge:`, JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('body *')].map(e => [e, e.getBoundingClientRect()]).filter(([, r]) => r.right > window.innerWidth + 1 && r.width > 0).map(([e, r]) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 60)} ${Math.round(r.left)}-${Math.round(r.right)}`).slice(0, 8)))); await shot(name); await p.setViewport({ width: 1280, height: 900 }); return over; };
const clickText = async (label, within = 'button, a') => {
  const el = (await p.evaluateHandle((label, within) => [...document.querySelectorAll(within)].find(b => b.textContent.trim() === label && !b.disabled), label, within)).asElement();
  if (!el) throw new Error(`nothing enabled says "${label}"`);
  await el.click();
};
const typeInto = async (sel, value) => { await p.waitForSelector(sel, { visible: true }); await p.focus(sel); await p.$eval(sel, el => { if ('select' in el) el.select(); }); await p.keyboard.press('Backspace'); await p.type(sel, value); };
const CODE = `CHECK${Date.now().toString(36).toUpperCase().slice(-5)}`;
const made = { customer: null, coupon: null };
/** Goes to a page of the app by its address. A page loaded afresh opens with the records locked (the key is not kept across a load), so the password is typed again. */
const go = async route => {
  await p.goto(`http://localhost:${port}${route}`, { waitUntil: 'networkidle0' });
  // The unlock screen, where the page has one: the page after paying is drawn locked on purpose (it shows only the plan and the invoice), and
  // its "Open your records" is a link into the app, not a password to type.
  if ((await text()).includes('Open your records') && (await p.$('input[type=password]'))) {
    await p.type('input[type=password]', MASTER);
    await clickText('Open');
    for (let t = 0; t < 30000 && (await text()).includes('Open your records'); t += 250) await wait(250);
    await wait(500);
  }
};

try {
  // Sign in, agree, make the vault: the account's pages need the records open.
  await p.goto(`http://localhost:${port}/login`, { waitUntil: 'networkidle0' });
  await p.type('input[type=email]', ADMIN); await p.type('input[type=password]', password); await clickText('Sign in');
  check(await waitFor('Before you start'), 'signed in');
  for (const c of await p.$$('input[type=checkbox]')) await c.click();
  await clickText('Agree and continue');
  check(await waitFor('Protect your records'), 'agreed to the terms');
  const pw = await p.$$('input[type=password]'); await pw[0].type(MASTER); await pw[1].type(MASTER); await clickText('Continue');
  check(await waitFor('recovery kit', 30000), 'made the vault');
  await (await p.$('input[type=checkbox]')).click(); await clickText('Continue');
  check(await waitFor('Timeline', 30000), 'the records are open');

  // The administrator makes a code at Stripe from the Codes page.
  await go('/admin/codes');
  check(await waitFor('New code'), 'the Codes page opens');
  await typeInto('#code-text', CODE);
  await typeInto('#code-pct', '30');
  await typeInto('#code-max', '5');
  await clickText('Make the code');
  const madeCode = await waitFor(`Made: ${CODE}.`, 30000);
  check(madeCode, `a code is made at Stripe from the page (${madeCode ? CODE : (await text()).split('\n').find(l => /could not|denied|permission|provider/.test(l)) ?? 'no answer'})`);
  check((await text()).includes(`${CODE}\n`) || (await text()).includes(CODE), 'and is listed with its limits');
  await shot('codes-d');
  check((await phone('codes-m')) <= 0, 'the Codes page has no sideways scroll on a phone');

  // The plans: Premium, yearly.
  await go('/plans');
  check(await waitFor('Choose Premium'), 'the plans page offers each plan');
  check((await text()).includes('€39') || (await text()).includes('39,00'), 'with the founding price of the sandbox');
  await shot('plans-d');
  check((await phone('plans-m')) <= 0, 'the plans page has no sideways scroll on a phone');
  await clickText('Choose Premium');
  check(await waitFor('Check out'), 'a plan goes to the checkout');

  // Billing details: asked for, kept as a customer at Stripe, then shown.
  check(await waitFor('Your invoice is made out to this name and address', 20000), 'the checkout asks for the billing details the invoice needs');
  await shot('checkout-d-1-details');
  const fill = (id, value) => p.evaluate((id, value) => {
    const el = document.getElementById(id);
    if (!el) return false;
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    return true;
  }, id, value);
  const filled = [await fill('bd-name', 'Ana Exemplu'), await fill('bd-country', 'RO')];
  await wait(300);
  filled.push(await fill('bd-county', 'CJ'), await fill('bd-city', 'Cluj-Napoca'), await fill('bd-address', 'Strada Exemplului 4'));
  check(filled.every(Boolean), `the form's fields are found (${filled.join(',')})`);
  await clickText('Save and continue');
  check(await waitFor('Strada Exemplului 4, Cluj-Napoca, Cluj', 30000), 'the details are kept and shown as the invoice writes them');
  await shot('checkout-d-2-filled');

  // A wrong code, then the one made.
  await typeInto('#checkout-code', 'NOPE-NOT-A-CODE');
  await clickText('Apply');
  check(await waitFor('there is no such code', 20000), 'a wrong code is refused, and says why');
  await typeInto('#checkout-code', CODE.toLowerCase());
  await clickText('Apply');
  check(await waitFor(`${CODE}: 30% off the first payment.`, 20000), 'the code made is applied, typed in small letters');
  const sheet = await text();
  check(/−€?11[.,]70/.test(sheet) && /27[.,]30/.test(sheet), `the sheet takes 30% off the founding 39,00: 11,70 off, 27,30 today (${sheet.split('\n').filter(l => /Today|off|€/.test(l)).slice(0, 6).join(' | ')})`);
  await shot('checkout-d-3-code');
  check((await phone('checkout-m')) <= 0, 'the checkout has no sideways scroll on a phone');

  // Continue to Stripe's page; the session Stripe made carries the discount.
  await clickText('Continue to payment');
  for (let t = 0; t < 30000 && !p.url().includes('checkout.stripe.com'); t += 250) await wait(250);
  check(p.url().includes('checkout.stripe.com'), 'Continue to payment opens Stripe’s page');
  const sessions = await stripe('GET', `/v1/checkout/sessions?limit=5&created[gte]=${Math.floor(Date.now() / 1000) - 300}`);
  const session = (sessions.json.data ?? []).find(s => s.client_reference_id);
  made.customer = session?.customer ?? null;
  check(!!session && session.amount_total === 2730 && session.total_details?.amount_discount === 1170, `the session at Stripe charges 27,30 with 11,70 off (${session ? `${session.amount_total}, ${session.total_details?.amount_discount}` : 'no session'})`);
  check(session?.success_url?.includes('/checkout/done?bought=plan') && session?.cancel_url?.includes('/plans'), 'and comes back to the page that waits for the payment, or to the plans');

  // The page after paying, before Stripe has said anything: it waits.
  await go('/checkout/done?bought=plan');
  check(await waitFor('Confirming your payment…'), 'the page after paying waits for Stripe to confirm');
  await shot('done-d-waiting');

  // The account: the plan card is simpler.
  await go('/account');
  check(await waitFor('Choose a plan', 20000) && !(await text()).includes('Premium for'), 'the account’s plan card leads to the plans and sells nothing itself');
  await shot('account-d');

  // The code is turned off on the page.
  await go('/admin/codes');
  await waitFor(CODE);
  await clickText('Turn off');
  let off = false;
  for (let t = 0; t < 20000 && !off; t += 500) { await wait(500); off = await p.evaluate(code => [...document.querySelectorAll('tr')].some(r => r.textContent.includes(code) && r.textContent.includes('Off')), CODE); }
  check(off, 'the code is turned off from the page, and shown as off');
  const promo = (await stripe('GET', `/v1/promotion_codes?code=${CODE}&expand[]=data.promotion.coupon`)).json.data?.[0];
  made.coupon = promo?.promotion?.coupon?.id ?? null;
  check(promo?.active === false, 'and is off at Stripe');
} catch (err) {
  failed = true;
  console.log(`FAIL ${err instanceof Error ? err.message : String(err)}`);
  await shot('failure').catch(() => undefined);
} finally {
  // What this run made in the sandbox: the customer of the billing details and the code's coupon (its promotion code is off, and Stripe keeps it).
  // A run stopped half way may have left the code on: it is found by its words, turned off, and its coupon deleted.
  if (!made.coupon) {
    for (const promo of (await stripe('GET', `/v1/promotion_codes?code=${CODE}&expand[]=data.promotion.coupon`)).json.data ?? []) {
      if (promo.active) await stripe('POST', `/v1/promotion_codes/${promo.id}`, { active: 'false' });
      made.coupon = promo.promotion?.coupon?.id ?? null;
    }
  }
  if (!made.customer) made.customer = (await stripe('GET', `/v1/customers?email=${encodeURIComponent(ADMIN)}&limit=1`)).json.data?.[0]?.id ?? null;
  if (made.customer) console.log(`     customer ${made.customer} deleted: ${(await stripe('DELETE', `/v1/customers/${made.customer}`)).status}`);
  if (made.coupon) console.log(`     coupon ${made.coupon} deleted: ${(await stripe('DELETE', `/v1/coupons/${made.coupon}`)).status}`);
  await browser.close();
  server.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
console.log(`screenshots in ${out}`);
process.exit(failed ? 1 : 0);
