// The AI page of the admin, in a browser, against the real relay: `npm run check:admin-ai` in web/ (needs `npm run build`, Google Chrome, and the model settings of the
// repository's .env, as `SPINE_CHECK_REAL=1` of check:app does). The relay is started as it is deployed (dist/relay/main.js) with the .env's provider and credential, and shares the
// server's database, as it does where plans are on. "Check and save" makes one small real call to the provider ("Answer with one word: ok.", nothing of a person's), so this costs a
// fraction of a cent. "Fetch prices now" reads the providers' public price pages and the National Bank's rates. It saves screenshots, desktop and phone, to <outdir> (default
// .workspace/ux/<today>/ai), which git does not track. No record here is a real person's.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(process.argv[2] ?? path.join(root, '.workspace', 'ux', new Date().toISOString().slice(0, 10), 'ai'));
fs.mkdirSync(out, { recursive: true });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-ai-check-'));
const UNSAFE = new Set([3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697]);
let port;
do { port = 3300 + Math.floor(Math.random() * 500); } while (UNSAFE.has(port));
const relayPort = 4600 + Math.floor(Math.random() * 300);
const RELAY_SECRET = 'admin-ai-check-relay-secret-admin-ai-check';
const ADMIN = 'admin@example.com';

const dotenv = Object.fromEntries(fs.readFileSync(path.join(root, '.env'), 'utf8').split('\n').map(l => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2].replace(/^"(.*)"$/, '$1')]));
const keep = ['SPINE_LLM_PROVIDER', 'SPINE_LLM_MODEL', 'SPINE_LLM_ENDPOINT', 'SPINE_LLM_REGION', 'SPINE_LLM_PROJECT', 'GOOGLE_APPLICATION_CREDENTIALS'];
const modelEnv = Object.fromEntries(keep.filter(k => dotenv[k] !== undefined).map(k => [k, dotenv[k]]));
if (modelEnv.GOOGLE_APPLICATION_CREDENTIALS && !path.isAbsolute(modelEnv.GOOGLE_APPLICATION_CREDENTIALS)) modelEnv.GOOGLE_APPLICATION_CREDENTIALS = path.join(root, modelEnv.GOOGLE_APPLICATION_CREDENTIALS);
if (modelEnv.SPINE_LLM_PROVIDER !== 'vertex') throw new Error('this check expects the .env to name Vertex, as the live relay does');

const base = { PATH: process.env.PATH, HOME: process.env.HOME, DATA_DIR: data };
const relayProcess = spawn('node', ['dist/relay/main.js'], {
  cwd: path.join(root, 'server'),
  env: { ...base, ...modelEnv, SPINE_RELAY_SECRET: RELAY_SECRET, SPINE_RELAY_ORIGIN: `http://localhost:${port}`, SPINE_RELAY_PORT: String(relayPort), SPINE_RELAY_HOST: '127.0.0.1' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
const relayUrl = `http://127.0.0.1:${relayPort}`;
for (let w = 0; ; w += 250) { if (w > 30000) throw new Error('the relay did not start'); try { await fetch(relayUrl + '/healthz'); break; } catch { await new Promise(r => setTimeout(r, 250)); } }

const env = {
  ...base, SESSION_SECRET: 'admin-ai-check-secret-admin-ai-check-1234', PORT: String(port), SPINE_DOMAIN: `localhost:${port}`, SPINE_PARSER: 'text',
  SPINE_LLM_PROVIDER: 'vertex', SPINE_LLM_MODEL: modelEnv.SPINE_LLM_MODEL, SPINE_LLM_ENDPOINT: modelEnv.SPINE_LLM_ENDPOINT, SPINE_LLM_REGION: modelEnv.SPINE_LLM_REGION, SPINE_LLM_PROJECT: modelEnv.SPINE_LLM_PROJECT,
  SPINE_RELAY_URL: relayUrl, SPINE_RELAY_SECRET: RELAY_SECRET, SPINE_ADMIN_EMAILS: ADMIN,
};
const password = execFileSync('node', ['dist/cli.js', 'create-user', ADMIN], { cwd: path.join(root, 'server'), env, encoding: 'utf8' }).match(/password \(shown once\): (\S+)/)[1];
const server = spawn('node', ['dist/index.js'], { cwd: path.join(root, 'server'), env, stdio: ['ignore', 'ignore', 'inherit'] });
for (let w = 0; ; w += 250) { if (w > 30000) throw new Error('the server did not start'); try { await fetch(`http://localhost:${port}/`); break; } catch { await new Promise(r => setTimeout(r, 250)); } }

const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: (process.env.CHROME_FLAGS ?? '').split(/\s+/).filter(Boolean), defaultViewport: { width: 1280, height: 900 } });
const p = await browser.newPage();
const wait = ms => new Promise(r => setTimeout(r, ms));
const text = () => p.evaluate(() => document.body.innerText);
const waitFor = async (s, ms = 15000) => { for (let t = 0; t < ms; t += 250) { if ((await text()).includes(s)) return true; await wait(250); } return false; };
let failed = false;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed = true; };
const shot = async name => { await p.screenshot({ path: path.join(out, `${name}.png`), fullPage: true }); };
const clickText = async (label, within = 'button') => {
  const handle = await p.evaluateHandle((label, within) => [...document.querySelectorAll(within)].find(b => b.textContent.trim() === label && !b.disabled), label, within);
  const el = handle.asElement();
  if (!el) throw new Error(`no enabled ${within} says "${label}"`);
  await el.click();
};
/**
 * Types into the model field of a provider (its id), presses its button, waits for the check to finish (the button says "Checking…" while the relay is asked, and the
 * message of the attempt before is cleared at once), and answers what the provider's row then says, or null if nothing came.
 */
const save = async (provider, model, ms = 90000) => {
  const sel = `#ai-model-${provider}`;
  const row = () => p.evaluate(sel => { const li = document.querySelector(sel).closest('form').parentElement; return { busy: li.textContent.includes('Checking…'), said: li.querySelector('[role=status]')?.textContent ?? null, value: document.querySelector(sel).value }; }, sel);
  // The whole field is selected and typed over (a triple click selects one word of an id, not all of it).
  await p.focus(sel);
  await p.$eval(sel, el => el.select());
  await p.keyboard.press('Backspace');
  await p.type(sel, model);
  if ((await row()).value !== model) throw new Error(`the field of ${provider} holds ${(await row()).value}, not ${model}`);
  await p.evaluate(sel => document.querySelector(sel).closest('form').querySelector('button[type=submit]').click(), sel);
  let started = false;
  for (let t = 0; t < ms; t += 250) {
    const now = await row();
    if (now.busy) started = true;
    if (started && !now.busy && now.said) return now.said;
    if (!started && t > 3000) started = true; // a check that ended before it was seen
    await wait(250);
  }
  return null;
};

try {
  await p.goto(`http://localhost:${port}/login`, { waitUntil: 'networkidle0' });
  await p.type('input[type=email]', ADMIN);
  await p.type('input[type=password]', password);
  await clickText('Sign in');
  check(await waitFor('Before you start'), 'the administrator is signed in');
  // Nothing past sign-in answers before the terms are agreed to, the operator's pages included.
  for (const c of await p.$$('input[type=checkbox]')) await c.click();
  await clickText('Agree and continue');
  check(await waitFor('Protect your records'), 'and agrees to the terms');
  await p.goto(`http://localhost:${port}/admin/ai`, { waitUntil: 'networkidle0' });
  check(await waitFor('The model the relay answers with'), 'the AI page opens from the menu’s address');
  check((await text()).includes(`Answers with ${modelEnv.SPINE_LLM_MODEL}, from the environment.`), `it says Vertex answers with ${modelEnv.SPINE_LLM_MODEL}, from the environment`);
  check(await p.evaluate(() => [...document.querySelectorAll('nav a')].some(a => a.textContent === 'AI' && a.getAttribute('aria-current') === 'page')), 'the AI tab is the current one in the admin menu');
  await shot('ai-d-1-start');

  // Only the provider the relay runs is shown: a model kept for another would change nothing.
  check(!(await text()).includes('Anthropic'), 'only the provider the relay runs is shown');

  // A model that does not exist at the provider: refused by the provider, and nothing saved.
  const nope = await save('vertex', 'gemini-nope-0');
  check(!!nope?.includes('the provider refused the call'), `a model the provider does not have is refused, with the status and not the provider’s words (${nope})`);
  await shot('ai-d-3-refused');

  // Another real model: whether the region the relay is set to serves it (the provider's answer, said as such; not a failure of the page).
  const other = await save('vertex', 'gemini-3.7-flash');
  console.log(`     gemini-3.7-flash at ${modelEnv.SPINE_LLM_ENDPOINT}: ${other}`);
  check((await text()).includes('Switching to gemini-3.7-flash: the relay takes it up within half a minute.'), 'after a save the page says the relay is switching to it');
  await shot('ai-d-4-other-model');

  // The environment's own model, chosen here: configured, answers, saved.
  const own = await save('vertex', modelEnv.SPINE_LLM_MODEL);
  check(own === 'Saved: the provider is configured and answered.', `${modelEnv.SPINE_LLM_MODEL} is checked with a real call and saved (${own})`);
  // gemini-3.7-flash was saved just before: the relay may still run it, and the page says it is switching until it does not.
  await shot('ai-d-5-saved');

  // The relay reads the choice within half a minute.
  let running = false;
  // No reload: the page asks again by itself while it is switching.
  for (let t = 0; t < 50000 && !running; t += 2000) { await wait(2000); running = (await text()).includes(`Answers with ${modelEnv.SPINE_LLM_MODEL}, set here.`); }
  check(running, 'within half a minute the relay runs the chosen model, and the page, which asks again by itself, says it was set here');

  // Prices from the providers' pages: proposed, then one applied.
  await clickText('Fetch prices now');
  const read = await waitFor('Read the providers’ price pages.', 60000);
  check(read, 'the price pages are read');
  const shown = await text();
  check(shown.includes('Nothing is changed until you apply one.'), 'what the pages say is proposed beside the price in use');
  console.log(shown.split('\n').filter(l => /dollars at|now .* in|could not|no price/.test(l)).map(l => `     ${l}`).join('\n'));
  await shot('ai-d-6-proposals');
  if (shown.includes('Apply')) {
    await clickText('Apply');
    check(await waitFor('Applied.', 20000), 'a proposal is applied, and the model has a price of its own');
    await shot('ai-d-7-applied');
  }

  // The phone.
  await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await p.reload({ waitUntil: 'networkidle0' });
  await wait(500);
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `no sideways scroll on a phone (${overflow}px over)`);
  await shot('ai-m-1');
  await p.setViewport({ width: 1280, height: 900 });

  // Back to the environment's model.
  await p.reload({ waitUntil: 'networkidle0' });
  await clickText('Use the environment’s model');
  check(await waitFor('Back to the environment’s model.', 20000), 'the choice is cleared, and the environment’s model stands again');
} catch (err) {
  failed = true;
  console.log(`FAIL ${err instanceof Error ? err.message : String(err)}`);
  await shot('ai-failure').catch(() => undefined);
} finally {
  await browser.close();
  server.kill();
  relayProcess.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
console.log(`screenshots in ${out}`);
process.exit(failed ? 1 : 0);
