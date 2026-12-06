import { describe, expect, it } from 'vitest';
import { readSettings } from 'billing-service/settings.js';
import { invoiceMailOn, settingsNow } from '../billing/settings.js';
import { loadConfig } from '../config.js';
import { bnrRate, forgetRates, parseRates } from 'billing-service/domain/bnr.js';

/**
 * The operator's invoicing settings (billing's, `billing-service/settings.ts`): with billing on, billing always issues the invoice. What is chosen is who numbers it and sends it to ANAF (`spine` or `billyou`) and whether it is sent
 * (`SPINE_EFACTURA`); whether Spine tells the buyer (`SPINE_INVOICING_MAIL`) is Spine's own (`billing/settings.ts`). Only with Stripe, every setting of the one chosen named, the VAT said and never assumed.
 */
const STRIPE = { SPINE_BILLING: 'on', SPINE_PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x', SPINE_DOMAIN: 'spine.test', SESSION_SECRET: 's'.repeat(40) };
const KEY = () => Buffer.alloc(32, 1);
/** Billing's settings and Spine's mail switch read together, as the start-up check reads them. */
const read = (env: Record<string, string>) => {
  const problems: string[] = [];
  const all = { ...STRIPE, ...env } as never;
  const settings = readSettings(all, { instance: 'public', linksKey: KEY }, problems);
  invoiceMailOn(all, problems);
  return { invoicing: settings.enabled ? settings.invoicing : { enabled: false }, problems };
};
const paymentProblems = (env: Record<string, string>) => { const problems: string[] = []; readSettings(env as never, { instance: 'public', linksKey: KEY }, problems); return problems; };
const BILLYOU = { SPINE_INVOICING_PROVIDER: 'billyou', BILLYOU_API_KEY: 'k', BILLYOU_SERIES_ID: 's1' };
const ANAF = { SPINE_EFACTURA: 'on', SPINE_EFACTURA_KEY: Buffer.alloc(32, 7).toString('base64'), SPINE_EFACTURA_REDIRECT_URI: 'https://spine.test/api/admin/efactura/callback', ANAF_CLIENT_ID: 'id', ANAF_CLIENT_SECRET: 'secret' };

describe('the invoicing settings', () => {
  it('are none with billing off, and Spine’s own provider with e-Factura off and the buyer told, when billing is on and nothing is said', () => {
    expect(readSettings({} as never, { instance: 'public', linksKey: KEY }, [])).toEqual({ enabled: false });
    const { invoicing, problems } = read({});
    expect(problems).toEqual([]);
    expect(invoicing).toMatchObject({ enabled: true, issuer: 'spine', efactura: false, vatPercent: 0, direct: { series: 'SPN', publicUrl: 'https://spine.test', clientId: '' } });
    expect(invoiceMailOn(STRIPE as never)).toBe(true);
  });

  it('read Spine’s own provider with its own series, and ask for the ANAF settings only where e-Factura is on', () => {
    expect(read({ SPINE_INVOICING_SERIES: 'fct' }).invoicing).toMatchObject({ direct: { series: 'FCT' } });
    // Off: none of ANAF's settings, and a key to sign the links to a PDF that is not a constant (it comes from the session secret).
    const own = (env: Record<string, string>) => { const s = settingsNow(env as never); return (s.enabled && s.invoicing.enabled && 'direct' in s.invoicing ? s.invoicing.direct : null)!; };
    const off = own(STRIPE);
    const other = own({ ...STRIPE, SESSION_SECRET: 'z'.repeat(40) });
    expect(off.key).toHaveLength(32);
    expect(off.key.equals(other.key)).toBe(false);
    expect(off.key.equals(Buffer.alloc(32))).toBe(false);
    // On: all of them, or the process does not start.
    expect(read(ANAF)).toMatchObject({ problems: [], invoicing: { issuer: 'spine', efactura: true, direct: { mode: 'test', clientId: 'id', redirectUri: 'https://spine.test/api/admin/efactura/callback' } } });
    expect(read({ SPINE_EFACTURA: 'on' }).problems.join()).toMatch(/SPINE_EFACTURA_KEY[\s\S]*SPINE_EFACTURA_REDIRECT_URI[\s\S]*ANAF_CLIENT_ID[\s\S]*ANAF_CLIENT_SECRET/);
    expect(read({ SPINE_DOMAIN: '' }).problems.join()).toContain('SPINE_DOMAIN');
  });

  it('read a Billyou account: it numbers the invoices and, with e-Factura on, sends them; the buyer is told by Spine, and no VAT of their own: the buyer’s is decided when an invoice is made', () => {
    const { invoicing, problems } = read(BILLYOU);
    expect(problems).toEqual([]);
    expect(invoicing).toMatchObject({ enabled: true, issuer: 'billyou', vatPercent: 0, efactura: false, billyou: { apiKey: 'k', seriesId: 's1', zeroVat: { taxCategory: 'O' } } });
    expect(read({ ...BILLYOU, SPINE_EFACTURA: 'on', SPINE_INVOICING_MAIL: 'off' })).toMatchObject({ problems: [], invoicing: { efactura: true } });
    expect(invoiceMailOn({ ...STRIPE, SPINE_INVOICING_MAIL: 'off' } as never)).toBe(false);
    // It has no ANAF setting of Spine's to ask for, and the series is its own, not Spine's.
    expect(read({ ...BILLYOU, SPINE_EFACTURA: 'on' }).problems).toEqual([]);
    expect(read({ ...BILLYOU, SPINE_INVOICING_SERIES: 'SPN' }).problems.join()).toContain('BILLYOU_SERIES_ID');
  });

  it('say on or off for each switch, and stop the start otherwise', () => {
    expect(read({ SPINE_EFACTURA: 'maybe' }).problems.join()).toContain('SPINE_EFACTURA is "maybe"; expected on or off');
    expect(read({ SPINE_INVOICING_MAIL: 'yes' }).problems.join()).toContain('SPINE_INVOICING_MAIL is "yes"; expected on or off');
  });

  it('stop the start while a setting still has its old name or value, rather than do something else than was written', () => {
    expect(read({ SPINE_INVOICING: 'billyou' }).problems).toEqual(expect.arrayContaining([expect.stringContaining('SPINE_INVOICING is now SPINE_INVOICING_PROVIDER')]));
    expect(read({ SPINE_INVOICING_EFACTURA: 'on' }).problems).toEqual(expect.arrayContaining([expect.stringContaining('SPINE_INVOICING_EFACTURA is now SPINE_EFACTURA')]));
    expect(read({ SPINE_EFACTURA_SERIES: 'SPN' }).problems).toEqual(expect.arrayContaining([expect.stringContaining('SPINE_EFACTURA_SERIES is now SPINE_INVOICING_SERIES')]));
    expect(read({ SPINE_INVOICING_PROVIDER: 'efactura' }).problems.join()).toContain('expected spine or billyou');
    expect(read({ SPINE_INVOICING_PROVIDER: 'none' }).problems.join()).toContain('expected spine or billyou');
    expect(() => paymentProblems({ ...STRIPE, SPINE_BILLING_PROVIDER: 'stripe' })).not.toThrow();
    expect(paymentProblems({ ...STRIPE, SPINE_BILLING_PROVIDER: 'stripe' })).toEqual(['SPINE_BILLING_PROVIDER is now SPINE_PAYMENT_PROVIDER (stripe)']);
    expect(paymentProblems({ ...STRIPE, SPINE_PAYMENT_PROVIDER: 'paddle' })).toEqual(['SPINE_PAYMENT_PROVIDER is "paddle"; the only provider is stripe']);
  });

  it('stop the start with a live Stripe key and nothing sent to e-Factura, and let a test key run without it', () => {
    expect(read({}).problems).toEqual([]);
    expect(read({ STRIPE_SECRET_KEY: 'sk_live_not_real' }).problems).toEqual([expect.stringContaining('live Stripe key needs SPINE_EFACTURA=on')]);
    expect(read({ STRIPE_SECRET_KEY: 'sk_live_not_real', ...ANAF }).problems).toEqual([]);
    expect(read({ STRIPE_SECRET_KEY: 'sk_live_not_real', ...BILLYOU, SPINE_EFACTURA: 'on' }).problems).toEqual([]);
    expect(read({ STRIPE_SECRET_KEY: 'sk_live_not_real', ...BILLYOU }).problems).toEqual([expect.stringContaining('live Stripe key needs SPINE_EFACTURA=on')]);
  });

  // Taking payments is being the seller: every payment is invoiced, so with billing on a process always has an invoicing provider (Spine's own unless said).
  it('start a process that takes payments with Spine’s own invoices by default, and with none when billing is off', () => {
    const base = { ...STRIPE, SESSION_SECRET: 'x'.repeat(40) };
    expect(loadConfig(base).billing).toEqual({ enabled: true });
    expect(settingsNow(base as never)).toMatchObject({ enabled: true, invoicing: { enabled: true, issuer: 'spine', efactura: false } });
    expect(settingsNow({ ...base, ...BILLYOU } as never)).toMatchObject({ invoicing: { enabled: true, issuer: 'billyou' } });
    expect(loadConfig({ SESSION_SECRET: 'x'.repeat(40) }).billing).toEqual({ enabled: false });
    // At start-up a problem of the invoicing's stops the process; read later, it turns the invoicing off and leaves the plans on.
    expect(() => loadConfig({ ...base, SPINE_EFACTURA: 'on' })).toThrow(/SPINE_EFACTURA_KEY/);
    expect(settingsNow({ ...base, SPINE_EFACTURA: 'on' } as never)).toMatchObject({ enabled: true, invoicing: { enabled: false, problems: expect.arrayContaining([expect.stringContaining('SPINE_EFACTURA_KEY')]) } });
  });

  it('stop the start without a service’s settings, and with a provider named while billing is off', () => {
    expect(read({ SPINE_INVOICING_PROVIDER: 'billyou' }).problems).toEqual(expect.arrayContaining([expect.stringContaining('BILLYOU_API_KEY'), expect.stringContaining('BILLYOU_SERIES_ID')]));
    expect(read({ SPINE_INVOICING_PROVIDER: 'nobody' }).problems.join()).toContain('expected spine or billyou');
    expect(paymentProblems({ ...BILLYOU }).join()).toContain('SPINE_INVOICING_PROVIDER needs SPINE_BILLING=on');
  });

  it('read no VAT percentage, tax class or exemption code: the VAT follows the buyer’s country and the company’s registration, and only the wording of the art. 310 mention is set', () => {
    // The old settings are ignored, not an error.
    expect(read({ ...BILLYOU, SPINE_INVOICING_VAT_PERCENT: 'abc', SPINE_INVOICING_ZERO_VAT: 'E' })).toMatchObject({ problems: [], invoicing: { vatPercent: 0, billyou: { zeroVat: { taxCategory: 'O' } } } });
    expect((read(BILLYOU).invoicing as { exemptNote?: string }).exemptNote).toBeUndefined();
    expect((read({ ...BILLYOU, SPINE_INVOICING_VAT_NOTE: 'off' }).invoicing as { exemptNote?: string }).exemptNote).toBe('');
    expect((read({ ...BILLYOU, SPINE_INVOICING_VAT_NOTE: 'Scutit de TVA' }).invoicing as { exemptNote?: string }).exemptNote).toBe('Scutit de TVA');
    // The same mention in English, for the page of a buyer abroad: the operator's where the Romanian is the operator's.
    expect((read(BILLYOU).invoicing as { exemptNoteEn?: string }).exemptNoteEn).toBeUndefined();
    expect((read({ ...BILLYOU, SPINE_INVOICING_VAT_NOTE: 'Scutit de TVA', SPINE_INVOICING_VAT_NOTE_EN: ' Exempt from VAT ' }).invoicing as { exemptNoteEn?: string }).exemptNoteEn).toBe('Exempt from VAT');
  });
});

const FILE = '<?xml version="1.0" encoding="utf-8"?><DataSet xmlns="https://www.bnr.ro/xsd"><Header><Publisher>National Bank of Romania</Publisher></Header><Body><Cube date="2026-11-13"><Rate currency="EUR">5.3498</Rate><Rate currency="HUF" multiplier="100">1.4619</Rate></Cube></Body></DataSet>';

describe('the National Bank’s rates', () => {
  it('are asked of the file where the bank keeps it now, once an hour, and RON needs none', async () => {
    forgetRates();
    const urls: string[] = [];
    const fetcher = (async (url: string) => { urls.push(String(url)); return new Response(FILE); }) as unknown as typeof fetch;
    expect(await bnrRate('eur', fetcher, 1_000)).toBe(5.3498);
    expect(await bnrRate('EUR', fetcher, 2_000)).toBe(5.3498);
    expect(await bnrRate('RON', fetcher)).toBe(1);
    expect(urls).toEqual(['https://curs.bnr.ro/nbrfxrates.xml']);
    await expect(bnrRate('XXX', fetcher, 3_000)).rejects.toThrow(/no rate for XXX/);
    forgetRates();
  });

  it('are the rate of the day the invoice is dated: the newest published on or before it, from that year\u2019s file, and the latest for a day not before the latest', async () => {
    forgetRates();
    const cube = (date: string, eur: string) => `<Cube date="${date}"><Rate currency="EUR">${eur}</Rate></Cube>`;
    const year = (...cubes: string[]) => `<?xml version="1.0"?><DataSet xmlns="http://www.bnr.ro/xsd"><Body>${cubes.join('')}</Body></DataSet>`;
    const urls: string[] = [];
    const files: Record<string, string> = {
      'https://curs.bnr.ro/nbrfxrates.xml': year(cube('2026-11-19', '5.1000')),
      'https://curs.bnr.ro/files/xml/years/nbrfxrates2026.xml': year(cube('2026-01-02', '4.9000'), cube('2026-11-13', '5.3498'), cube('2026-11-16', '5.2000'), cube('2026-11-19', '5.1000')),
      'https://curs.bnr.ro/files/xml/years/nbrfxrates2025.xml': year(cube('2025-12-30', '4.8500'), cube('2025-12-31', '4.8600')),
    };
    const fetcher = (async (url: string) => { urls.push(String(url)); return new Response(files[String(url)] ?? 'missing', { status: files[String(url)] ? 200 : 404 }); }) as unknown as typeof fetch;
    // Today's and a later day: the latest file alone.
    expect(await bnrRate('EUR', fetcher, 1_000, '2026-11-19')).toBe(5.1);
    expect(urls).toEqual(['https://curs.bnr.ro/nbrfxrates.xml']);
    // A Saturday takes Friday's; a day with its own rate, its own; the year's file is read once.
    expect(await bnrRate('EUR', fetcher, 2_000, '2026-11-14')).toBe(5.3498);
    expect(await bnrRate('EUR', fetcher, 3_000, '2026-11-16')).toBe(5.2);
    expect(urls.filter(u => u.includes('2026.xml'))).toHaveLength(1);
    // The first days of a year before its first publication take the year before's last.
    files['https://curs.bnr.ro/files/xml/years/nbrfxrates2026.xml'] = year(cube('2026-01-05', '4.9500'), cube('2026-11-19', '5.1000'));
    forgetRates();
    expect(await bnrRate('EUR', fetcher, 4_000, '2026-01-01')).toBe(4.86);
    forgetRates();
  });

  it('say that the file has moved, not that a rate is missing, when the bank answers with its web page', async () => {
    forgetRates();
    const page = (async () => new Response('<!doctype html><html><title>BNR</title></html>')) as unknown as typeof fetch;
    await expect(bnrRate('EUR', page)).rejects.toThrow(/not at the address/);
    forgetRates();
  });

  it('are read from its file, a quote for a hundred units as one', () => {
    const rates = parseRates('<Cube date="2026-11-13"><Rate currency="EUR">4.9772</Rate><Rate currency="HUF" multiplier="100">1.2500</Rate></Cube>');
    expect(rates.get('EUR')).toBe(4.9772);
    expect(rates.get('HUF')).toBe(0.0125);
  });
});
