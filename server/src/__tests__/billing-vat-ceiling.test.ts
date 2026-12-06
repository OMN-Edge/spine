import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { getAccountsStore } from 'spine-core/store/index.js';
import { VAT_CEILING_LEI, type UblDocument } from 'billing-service/plugins/tax/anaf/index.js';
import { buildTestApp } from './helpers/app.js';
import { changeSeller } from 'billing-service/domain/invoices/seller.js';
import { changeVat } from 'billing-service/domain/invoices/vat.js';

const alerts: Array<{ subject: string; lines: string[] }> = [];
vi.mock('../staff/notices.js', async importOriginal => ({ ...(await importOriginal<typeof import('../staff/notices.js')>()), alertBilling: async (subject: string, lines: string[]) => { alerts.push({ subject, lines }); } }));
const { romaniaTurnover, watchVatCeiling } = await import('billing-service/domain/invoices/ceiling.js');
const { testCore } = await import('./helpers/billing-context.js');

/** The ceiling of art. 310 (395,000 lei) that makes the company a VAT payer: what counts toward it, and that the operator is told at 70%, 90% and when it is reached, once each, and not once registered. */
const SELLER = { name: 'Omni Edge SRL', cif: '12345678', registerNo: 'J40/1234/2020', street: 'Str. Exemplului 1', city: 'Sector 1', county: 'B', sector: '1', postalCode: '010101' };
const YEAR = 2031;
const NOW = () => new Date(`${YEAR}-09-15T10:00:00Z`);
const rate5 = (async () => 5) as never; // 5 lei for a euro, on any day
const doc = (id: string, issueDate: string, over: Partial<UblDocument> = {}): UblDocument => ({
  kind: 'invoice', id, issueDate, currency: 'RON', seller: SELLER, buyer: { name: 'Ion Popescu', country: 'RO', street: 'Str. Mare 5', city: 'Cluj-Napoca', county: 'CJ' },
  lines: [{ name: 'Spine Premium', quantity: 1, netMinor: 0, vatPercent: 0 }], zeroVat: { category: 'O', note: 'Scutit de TVA' }, paid: true, ...over,
});
/** An invoice for `lei` lei without VAT (or `eur` euros), dated in the year. */
const lei = (id: string, amount: number, date = `${YEAR}-02-10`, over: Partial<UblDocument> = {}) => doc(id, date, { lines: [{ name: 'Spine Premium', quantity: 1, netMinor: amount * 100, vatPercent: 0 }], ...over });

describe('the ceiling for VAT registration', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const dir = mkdtempSync(path.join(tmpdir(), 'spine-ceiling-'));
  const store = () => getAccountsStore();
  let n = 0;
  const keep = async (input: UblDocument) => {
    const draft = `cs_ceiling_${++n}`;
    await store().billing.efacturaReserve(draft, input.kind, 'SPN', input.issueDate, `${input.issueDate}T08:00:00.000Z`, input.reverses ?? null);
    await store().billing.efacturaUpdateDocument(draft, { input: JSON.stringify(input), xml: '<Invoice/>', anaf_state: 'ok' }, `${input.issueDate}T08:00:00.000Z`);
  };
  beforeAll(async () => {
    process.env.DATA_DIR = dir;
    app = await buildTestApp();
    expect(await changeSeller(store(), SELLER, `${YEAR}-01-01T00:00:00.000Z`)).toBeNull();
  });
  afterAll(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  beforeEach(() => { alerts.length = 0; });

  it('is 395,000 lei', () => {
    expect(VAT_CEILING_LEI).toBe(395_000);
  });

  it('counts the year’s invoices to persons in Romania and in other EU countries, in lei, less the credit notes, and nothing else', async () => {
    await keep(lei('SPN-1', 1000)); // a person in Romania, in lei
    await keep(doc('SPN-2', `${YEAR}-03-01`, { currency: 'EUR', buyer: { name: 'Anna', country: 'DE', city: 'Berlin' }, lines: [{ name: 'Plan', quantity: 1, netMinor: 2000, vatPercent: 0 }] })); // 20 EUR at 5: 100 lei
    await keep(lei('SPN-3', 5000, `${YEAR}-03-02`, { buyer: { name: 'Muster GmbH', country: 'DE', taxId: 'DE123456789' } })); // a company abroad: no
    await keep(lei('SPN-4', 7000, `${YEAR}-03-03`, { buyer: { name: 'Sam', country: 'US' } })); // outside the EU: no
    await keep(lei('SPN-5', 9000, `${YEAR - 1}-12-31`)); // last year: no
    await keep(lei('SPN-6', 300, `${YEAR}-04-01`, { kind: 'credit', reverses: 'SPN-1' })); // a credit note takes it off
    const turnover = await romaniaTurnover(testCore(), YEAR, NOW, rate5);
    expect(turnover).toEqual({ year: YEAR, minor: (1000 + 100 - 300) * 100, unconverted: 0 });
  });

  it('says nothing under 70%, then once at 70%, once at 90%, and once when it is reached, whatever number of times it looks', async () => {
    const total = async () => (await romaniaTurnover(testCore(), YEAR, NOW, rate5)).minor / 100;
    const have = await total();
    await keep(lei('SPN-10', 0.5 * VAT_CEILING_LEI - have, `${YEAR}-05-01`));
    expect(await watchVatCeiling(testCore(), NOW, rate5)).toBe(0);
    await keep(lei('SPN-11', 0.25 * VAT_CEILING_LEI, `${YEAR}-05-02`)); // 75%
    expect(await watchVatCeiling(testCore(), NOW, rate5)).toBe(1);
    expect(alerts.at(-1)!.subject).toBe('the ceiling for VAT registration');
    expect(alerts.at(-1)!.lines.join()).toContain('70%');
    expect(await watchVatCeiling(testCore(), NOW, rate5)).toBe(0);
    await keep(lei('SPN-12', 0.17 * VAT_CEILING_LEI, `${YEAR}-06-01`)); // 92%
    expect(await watchVatCeiling(testCore(), NOW, rate5)).toBe(1);
    expect(alerts.at(-1)!.lines.join()).toContain('90%');
    expect(await watchVatCeiling(testCore(), NOW, rate5)).toBe(0);
    await keep(lei('SPN-13', 0.1 * VAT_CEILING_LEI, `${YEAR}-07-01`)); // 102%
    expect(await watchVatCeiling(testCore(), NOW, rate5)).toBe(1);
    const reached = alerts.at(-1)!.lines.join('\n');
    expect(reached).toContain('has been reached');
    expect(reached).toContain('art. 310 alin. (6)');
    expect(reached).toContain('VAT-inclusive');
    expect(await watchVatCeiling(testCore(), NOW, rate5)).toBe(0);
    expect(alerts).toHaveLength(3);
  });

  it('starts over in a new year: the invoices of the one before do not count', async () => {
    expect(await watchVatCeiling(testCore(), () => new Date(`${YEAR + 1}-02-01T10:00:00Z`), rate5)).toBe(0);
  });

  it('tells how many invoices could not be counted because the bank’s rate was not to be had', async () => {
    await keep(doc('SPN-20', `${YEAR}-08-01`, { currency: 'EUR', buyer: { name: 'Anna', country: 'DE', city: 'Berlin' }, lines: [{ name: 'Plan', quantity: 1, netMinor: 2000, vatPercent: 0 }] }));
    const failing = (async () => { throw new Error('no rate'); }) as never;
    const turnover = await romaniaTurnover(testCore(), YEAR, NOW, failing);
    expect(turnover.unconverted).toBeGreaterThanOrEqual(2); // the two in euro of the year
  });

  it('is not told of once the company is registered from a day that has begun, though the turnover is over it, and is when it is not', async () => {
    const next = YEAR + 1;
    const later = () => new Date(`${next}-06-01T10:00:00Z`);
    await keep(lei('SPN-30', VAT_CEILING_LEI + 1000, `${next}-02-01`));
    await changeSeller(store(), { ...SELLER, vatId: 'RO12345678' }, later().toISOString());
    expect(await changeVat(store(), { registered: true, from: `${next}-05-01`, oss: false }, later().toISOString())).toBeNull();
    expect(await watchVatCeiling(testCore(), later, rate5)).toBe(0);
    expect(alerts).toEqual([]);
    // Registered from a day still to come, it is still the ceiling that matters.
    expect(await changeVat(store(), { registered: true, from: `${next}-07-01`, oss: false }, later().toISOString())).toBeNull();
    expect(await watchVatCeiling(testCore(), later, rate5)).toBe(1);
    expect(alerts.at(-1)!.lines.join()).toContain('has been reached');
  });
});
