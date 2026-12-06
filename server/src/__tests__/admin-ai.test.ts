import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { getAccountsStore } from 'spine-core/store/index.js';
import { forgetRates } from 'billing-service/domain/bnr.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, TEST_PASSWORD } from './helpers/seed.js';
import { testSecret } from './helpers/secrets.js';
import { pricesOf, resetFairUse, syncFairUse } from '../plans/fair-use.js';
import { changeModelPrice } from '../plans/fair-use-admin.js';

const alerts: Array<{ subject: string; lines: string[] }> = [];
vi.mock('../staff/notices.js', async importOriginal => ({ ...(await importOriginal<typeof import('../staff/notices.js')>()), alertBilling: async (subject: string, lines: string[]) => { alerts.push({ subject, lines }); } }));
const { watchPrices, watchPricesDaily, differing, lastFetch } = await import('../plans/price-watch.js');

/** The operator's AI page: which model each provider answers with (saved only once the relay says the provider is configured and answers), and what each model costs (read from the providers' pages, applied by an administrator). */
const ADMIN = 'admin-ai@spine.test';
const SECRET = testSecret('admin-ai');
const RELAY = 'https://relay.example.run.app';
const bank = (usd: string, eur: string) => `<?xml version="1.0"?><DataSet xmlns="http://www.bnr.ro/xsd"><Body><Cube date="2026-11-23"><Rate currency="USD">${usd}</Rate><Rate currency="EUR">${eur}</Rate></Cube></Body></DataSet>`;
const row = (name: string, inN: string, outN: string) => `<tr><td>${name}</td></tr><tr><td>Input (text)</td></tr><tr><td>Global</td><td>$1.00</td></tr><tr><td>Non-global</td><td>${inN}</td></tr><tr><td>Text output</td></tr><tr><td>Global</td><td>$5.00</td></tr><tr><td>Non-global</td><td>${outN}</td></tr>`;
const GOOGLE = `<table>${row('Gemini 3.5 Flash', '$1.65', '$9.90')}${row('Gemini 3.7 Flash', '$0.825', '$4.125')}</table>`;
const ANTHROPIC = '## Model pricing\n\n| Model | Base input tokens | Output tokens |\n| --- | --- | --- |\n| Claude Sonnet 5.5 | $3 / MTok | $15 / MTok |\n';

describe('the AI page', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const dir = mkdtempSync(path.join(tmpdir(), 'spine-ai-'));
  const saved = { ...process.env };
  const store = () => getAccountsStore();
  /** What the relay answers the page, set by each test; null is a relay that does not answer. */
  let relay: ((body: { provider?: string; model?: string; prices?: unknown }) => Record<string, unknown>) | null = null;
  const asked: unknown[] = [];
  let pages: { google: string; anthropic: string } = { google: GOOGLE, anthropic: ANTHROPIC };

  beforeAll(async () => {
    process.env.DATA_DIR = dir;
    app = await buildTestApp({ accounts: { registration: 'approval' }, admin: { admins: () => new Set([ADMIN]) } });
    await createTestUser(ADMIN);
    await createTestUser('reader-ai@spine.test');
  });
  afterAll(async () => { process.env = { ...saved }; resetFairUse(); await app.close(); rmSync(dir, { recursive: true, force: true }); });
  beforeEach(() => {
    Object.assign(process.env, { SPINE_RELAY_URL: RELAY, SPINE_RELAY_SECRET: SECRET });
    alerts.length = 0; asked.length = 0; resetFairUse(); forgetRates();
    relay = body => (body.provider ? { provider: body.provider, model: body.model, configured: true, problems: [], reached: true, note: null } : { provider: 'vertex', model: 'gemini-3.5-flash', environment_model: 'gemini-3.5-flash', chosen: false });
    pages = { google: GOOGLE, anthropic: ANTHROPIC };
    // `inject` is the app's own; everything else the page reaches (the relay, the providers' pages, the bank) is this stand-in.
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith(`${RELAY}/v1/check`)) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        asked.push(body);
        if (!relay) throw new Error('ECONNREFUSED');
        return new Response(JSON.stringify(relay(body)), { status: 200 });
      }
      if (u.includes('cloud.google.com')) return new Response(pages.google, { status: 200 });
      if (u.includes('platform.claude.com')) return new Response(pages.anthropic, { status: 200 });
      if (u.includes('curs.bnr.ro')) return new Response(bank('4.50', '5.00'), { status: 200 });
      return new Response('missing', { status: 404 });
    }));
  });
  afterEach(async () => { vi.unstubAllGlobals(); await store().settings.clear('llm.model.vertex'); await store().settings.clear('llm.model.anthropic'); await store().settings.clear('ai.price_fetch'); await store().settings.clear('ai.price_alerted'); await store().settings.clear('fair_use'); });
  const as = (email: string) => loginAs(app, email, TEST_PASSWORD);
  const get = (cookie: string) => app.inject({ method: 'GET', url: '/api/admin/ai', headers: { cookie } });
  // The routes are limited by address; each call is from its own, so the limit is not what a test meets.
  let n = 0;
  const call = (method: 'PUT' | 'POST', url: string, cookie: string, payload: unknown) => app.inject({ method, url, headers: { cookie }, payload: payload as object, remoteAddress: `198.51.100.${++n % 250}` });

  it('is for an administrator: not for anyone signed out, nor the marketing role that only reads', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/admin/ai' })).statusCode).toBe(401);
    const reader = await as('reader-ai@spine.test');
    expect((await get(reader)).statusCode).toBe(403);
    expect((await call('PUT', '/api/admin/ai/model', reader, { provider: 'vertex', model: 'gemini-3.7-flash' })).statusCode).toBe(403);
    expect((await call('POST', '/api/admin/ai/prices/fetch', reader, {})).statusCode).toBe(403);
    expect((await call('POST', '/api/admin/ai/prices/apply', reader, { model: 'x' })).statusCode).toBe(403);
  });

  it('lists the providers, the model chosen for each, and what the relay runs and where it runs it', async () => {
    const admin = await as(ADMIN);
    const shown = (await get(admin)).json();
    expect(shown.providers.map((p: { id: string }) => p.id)).toEqual(['vertex', 'anthropic']);
    expect(shown.providers[0]).toMatchObject({ id: 'vertex', model: null, running: true });
    expect(shown.providers[1]).toMatchObject({ id: 'anthropic', model: null, running: false });
    expect(shown.relay).toEqual({ provider: 'vertex', model: 'gemini-3.5-flash', environment_model: 'gemini-3.5-flash', chosen: false });
    relay = null;
    expect((await get(admin)).json().relay).toBeNull();
  });

  describe('choosing a model', () => {
    it('is saved once the relay says the provider is configured and answers, and shown at once', async () => {
      const admin = await as(ADMIN);
      const done = await call('PUT', '/api/admin/ai/model', admin, { provider: 'vertex', model: 'gemini-3.7-flash' });
      expect(done.statusCode).toBe(200);
      expect(done.json().check).toMatchObject({ configured: true, reached: true });
      expect(done.json().providers[0].model).toBe('gemini-3.7-flash');
      expect(asked).toContainEqual({ provider: 'vertex', model: 'gemini-3.7-flash' });
      expect((await store().settings.all()).find(r => r.key === 'llm.model.vertex')?.value).toBe('gemini-3.7-flash');
    });

    it('is not saved where the provider is not configured on the relay, and says what is missing', async () => {
      const admin = await as(ADMIN);
      relay = body => ({ provider: body.provider, model: body.model, configured: false, problems: ['SPINE_LLM_PROVIDER=anthropic requires ANTHROPIC_API_KEY'], reached: null, note: null });
      const refused = await call('PUT', '/api/admin/ai/model', admin, { provider: 'anthropic', model: 'claude-sonnet-5-5' });
      expect(refused.statusCode).toBe(422);
      expect(refused.json()).toMatchObject({ code: 'not_configured', error: 'this provider is not configured on the relay: SPINE_LLM_PROVIDER=anthropic requires ANTHROPIC_API_KEY', check: { problems: ['SPINE_LLM_PROVIDER=anthropic requires ANTHROPIC_API_KEY'] } });
      expect((await store().settings.all()).some(r => r.key === 'llm.model.anthropic')).toBe(false);
    });

    it('is not saved where the provider refuses the model, and the reason is the relay’s, not the provider’s words', async () => {
      const admin = await as(ADMIN);
      relay = body => ({ provider: body.provider, model: body.model, configured: true, problems: [], reached: false, note: 'the provider refused the call (status 404): the credential or the model id is not accepted' });
      const refused = await call('PUT', '/api/admin/ai/model', admin, { provider: 'vertex', model: 'nope-1' });
      expect(refused.statusCode).toBe(422);
      expect(refused.json()).toMatchObject({ code: 'not_reached', error: expect.stringContaining('status 404') });
      expect((await store().settings.all()).some(r => r.key === 'llm.model.vertex')).toBe(false);
    });

    it('is not saved when the relay cannot be asked, and a provider or an id that is not one is refused before it is asked', async () => {
      const admin = await as(ADMIN);
      relay = null;
      const down = await call('PUT', '/api/admin/ai/model', admin, { provider: 'vertex', model: 'gemini-3.7-flash' });
      expect(down.statusCode).toBe(502);
      expect(down.json().code).toBe('relay_unreachable');
      asked.length = 0;
      expect((await call('PUT', '/api/admin/ai/model', admin, { provider: 'openai', model: 'gpt' })).statusCode).toBe(400);
      expect((await call('PUT', '/api/admin/ai/model', admin, { provider: 'vertex', model: 'a b;c' })).statusCode).toBe(400);
      expect((await call('PUT', '/api/admin/ai/model', admin, { provider: 'vertex' })).statusCode).toBe(400);
      expect(asked).toEqual([]);
    });

    it('goes back to the environment’s model when it is cleared', async () => {
      const admin = await as(ADMIN);
      await call('PUT', '/api/admin/ai/model', admin, { provider: 'vertex', model: 'gemini-3.7-flash' });
      const cleared = await call('PUT', '/api/admin/ai/model', admin, { provider: 'vertex', model: null });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json().providers[0].model).toBeNull();
      expect((await store().settings.all()).some(r => r.key === 'llm.model.vertex')).toBe(false);
    });
  });

  describe('prices', () => {
    it('are read from the pages for the models in use, shown beside the ones the estimate uses, and applied one at a time by an administrator', async () => {
      const admin = await as(ADMIN);
      const chose = await call('PUT', '/api/admin/ai/model', admin, { provider: 'anthropic', model: 'claude-sonnet-5-5' });
      expect(chose.statusCode, chose.body).toBe(200);
      const fetched = await call('POST', '/api/admin/ai/prices/fetch', admin, {});
      expect(fetched.statusCode).toBe(200);
      const { proposals, problems } = fetched.json().prices;
      expect(problems).toEqual([]);
      // 4,50 lei a dollar and 5,00 a euro: 0,9 euro a dollar. 3.5 Flash is the relay's: 1,65 and 9,90 dollars in euros.
      expect(proposals.map((p: { model: string }) => p.model).sort()).toEqual(['claude-sonnet-5-5', 'gemini-3.5-flash']);
      expect(proposals.find((p: { model: string }) => p.model === 'gemini-3.5-flash')).toMatchObject({ inputPerMillionEur: 1.485, outputPerMillionEur: 8.91, current: { input: 1.51, output: 9.03, own: false } });
      // Nothing is applied by reading.
      await syncFairUse(store());
      expect(pricesOf('gemini-3.5-flash')).toMatchObject({ inputPerMillionEur: 1.51, outputPerMillionEur: 9.03 });
      const applied = await call('POST', '/api/admin/ai/prices/apply', admin, { model: 'gemini-3.5-flash' });
      expect(applied.statusCode).toBe(200);
      expect(pricesOf('gemini-3.5-flash')).toEqual({ inputPerMillionEur: 1.485, outputPerMillionEur: 8.91 });
      expect(pricesOf('claude-sonnet-5-5')).toMatchObject({ inputPerMillionEur: 1.51 });
      expect(applied.json().prices.proposals.map((p: { model: string }) => p.model)).toEqual(['claude-sonnet-5-5']);
      expect(applied.json().prices.models).toEqual([{ model: 'gemini-3.5-flash', input: 1.485, output: 8.91 }]);
    });

    it('say which page could not be read and why, and apply nothing that was not proposed', async () => {
      const admin = await as(ADMIN);
      pages.google = '<html>a new layout</html>';
      const fetched = (await call('POST', '/api/admin/ai/prices/fetch', admin, {})).json();
      expect(fetched.prices.problems).toEqual(expect.arrayContaining([expect.stringContaining('vertex: the price page was read but no price was found'), expect.stringContaining('gemini-3.5-flash: no price for it was found')]));
      expect(fetched.prices.proposals).toEqual([]);
      expect((await call('POST', '/api/admin/ai/prices/apply', admin, { model: 'gemini-3.5-flash' })).statusCode).toBe(404);
    });

    it('are read by the relay’s model where the page’s layout gives the parser nothing, and proposed only where both numbers are on the page next to the model', async () => {
      const admin = await as(ADMIN);
      // A page laid out anew: the parser finds no row it knows.
      pages.google = '<div><p>Gemini 3.5 Flash</p><p>Standard input: $1.65 per million · output: $9.90 per million (regional)</p></div>';
      const asked: unknown[] = [];
      relay = body => {
        if ('prices' in body) { asked.push((body as { prices: unknown }).prices); return { prices: [{ model: 'gemini-3.5-flash', inputUsd: 1.65, outputUsd: 9.9 }] }; }
        return body.provider ? { configured: true, reached: true } : { provider: 'vertex', model: 'gemini-3.5-flash', environment_model: 'gemini-3.5-flash', chosen: false };
      };
      const fetched = (await call('POST', '/api/admin/ai/prices/fetch', admin, {})).json();
      expect(asked).toEqual([{ provider: 'vertex', models: ['gemini-3.5-flash'], excerpt: expect.stringContaining('$9.90'), today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }]);
      expect(fetched.prices.proposals).toMatchObject([{ model: 'gemini-3.5-flash', inputPerMillionEur: 1.485, outputPerMillionEur: 8.91, source: 'model' }]);
      expect(fetched.prices.problems).not.toEqual(expect.arrayContaining([expect.stringContaining('gemini-3.5-flash: no price')]));
      // A number the page does not say there is the model’s, not the page’s: said, and nothing proposed.
      relay = body => ('prices' in body ? { prices: [{ model: 'gemini-3.5-flash', inputUsd: 1.65, outputUsd: 8.25 }] } : { provider: 'vertex', model: 'gemini-3.5-flash', environment_model: 'gemini-3.5-flash', chosen: false });
      const made = (await call('POST', '/api/admin/ai/prices/fetch', admin, {})).json();
      expect(made.prices.proposals).toEqual([]);
      expect(made.prices.problems).toEqual(expect.arrayContaining([expect.stringContaining('the model read 1.65 / 8.25 dollars, which the page does not say next to the model')]));
    });

    it('can be set by hand for a model and forgotten, within the bounds', async () => {
      const admin = await as(ADMIN);
      expect((await call('PUT', '/api/admin/ai/prices', admin, { model: 'gemini-3.7-flash', input: 0.8, output: 4 })).statusCode).toBe(200);
      expect(pricesOf('gemini-3.7-flash')).toEqual({ inputPerMillionEur: 0.8, outputPerMillionEur: 4 });
      expect((await call('PUT', '/api/admin/ai/prices', admin, { model: 'gemini-3.7-flash', input: -1, output: 4 })).statusCode).toBe(400);
      expect((await call('PUT', '/api/admin/ai/prices', admin, { model: 'gemini-3.7-flash', input: 5000, output: 4 })).statusCode).toBe(400);
      expect((await call('PUT', '/api/admin/ai/prices', admin, { model: 'a b', input: 1, output: 1 })).statusCode).toBe(400);
      expect((await call('PUT', '/api/admin/ai/prices', admin, { model: 'gemini-3.7-flash', input: null })).statusCode).toBe(200);
      expect(pricesOf('gemini-3.7-flash')).toMatchObject({ inputPerMillionEur: 1.51 });
    });

    it('are watched daily: the operator is told once of the differences, nothing is changed, and told again only when they are others', async () => {
      const now = new Date('2026-11-23T05:00:00Z');
      expect(await watchPrices(store(), now)).toBe(1);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.lines.join('\n')).toContain('gemini-3.5-flash');
      expect(alerts[0]!.lines.join('\n')).toContain('Nothing was changed');
      expect(pricesOf('gemini-3.5-flash')).toMatchObject({ inputPerMillionEur: 1.51 });
      expect(await watchPrices(store(), now)).toBe(0);
      expect(alerts).toHaveLength(1);
      // The provider changes a price: another set, another mail.
      pages.google = `<table>${row('Gemini 3.5 Flash', '$2.00', '$9.90')}</table>`;
      expect(await watchPrices(store(), now)).toBe(1);
      // Once the price in use is the page's, there is nothing to tell.
      await changeModelPrice(store(), 'gemini-3.5-flash', { input: 1.8, output: 8.91 }, now.toISOString());
      expect(differing((await lastFetch(store()))!.proposals)).toEqual([]);
      alerts.length = 0;
      expect(await watchPrices(store(), now)).toBe(0);
      expect(alerts).toEqual([]);
      // As the hourly work runs it, the pages are read once a day: nothing more that day, whatever they say, and again the next.
      pages.google = `<table>${row('Gemini 3.5 Flash', '$3.00', '$9.90')}</table>`;
      expect(await watchPricesDaily(store(), new Date('2026-11-23T09:00:00Z'))).toBe(0);
      expect(await watchPricesDaily(store(), new Date('2026-11-24T05:00:00Z'))).toBe(1);
    });
  });
});
