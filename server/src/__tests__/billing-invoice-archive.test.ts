import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { UblDocument } from 'spine-anaf/index.js';
import type { ArchiveRow } from '../billing/invoicing/archive.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { TEST_PASSWORD, createTestUser, giveJob } from './helpers/seed.js';

/** Billing › Invoices, all of them: Spine's own documents and a service's, found by number, buyer, month and ANAF's answer, each with its PDF, for the billing job alone. */
const BILLING = 'billing-archive@spine.test';
const at = '2026-11-20T10:00:00.000Z';
const doc = (over: Partial<UblDocument>): UblDocument => ({
  kind: 'invoice', id: 'SPN-00001', issueDate: '2026-11-20', currency: 'EUR', seller: { name: 'Exemplu SRL', cif: '12345678', registerNo: 'J40/1/2020', street: 'Strada Unu 1', city: 'Cluj-Napoca', county: 'CJ', postalCode: '400000' },
  buyer: { name: 'Ștefan Popa', email: 'stefan@spine.test', country: 'RO', city: 'Iași', county: 'IS', street: 'Strada Doi 2' },
  lines: [{ name: 'Spine Premium', quantity: 1, netMinor: 3120, vatPercent: 0 }], zeroVat: { category: 'O', note: 'Scutit', noteEn: 'Exempt' }, paid: true, ...over,
});

describe('the archive of invoices', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let cookie = '';
  const billing = () => getAccountsStore().billing;
  const get = async (query = '', who = cookie) => app.inject({ method: 'GET', url: `/api/admin/invoices/archive${query}`, headers: who ? { cookie: who } : {} });
  const rows = async (query = '') => (await get(query)).json().invoices as ArchiveRow[];
  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set(), secondStep: false } });
    await createTestUser(BILLING);
    await giveJob(BILLING, { billing: 'look' }, false);
    cookie = await loginAs(app, BILLING, TEST_PASSWORD);
    const own = async (id: string, kind: 'invoice' | 'credit', date: string, input: UblDocument | null, state: 'ok' | 'nok' | null, reverses: string | null = null) => {
      const d = await billing().efacturaReserve(id, kind, 'SPN', date, at, reverses);
      await billing().efacturaUpdateDocument(id, { ...(input ? { input: JSON.stringify({ ...input, id: `SPN-${String(d.number).padStart(5, '0')}` }) } : {}), anaf_state: state, anaf_message: state === 'nok' ? 'cumpărător lipsă' : null }, at);
    };
    await own('cs_1', 'invoice', '2026-11-20', doc({}), 'ok');
    await own('cs_2', 'invoice', '2026-12-02', doc({ buyer: { ...doc({}).buyer, name: 'Anna Test' } }), 'nok');
    await own('storno:cs_1', 'credit', '2026-12-03', doc({ kind: 'credit', reverses: 'SPN-00001' }), null, 'cs_1');
    await own('cs_3', 'invoice', '2026-12-04', null, null); // numbered, and waiting for a seller
    // The queue's own line for the first one, one a service numbered with a copy, one with none, and a refund settled by hand, which carries its invoice's number.
    const queued = async (ref: string, issuer_ref: string, series: string, number: string) => { await billing().queueInvoice(ref, null, at); await billing().updateInvoice(ref, { state: 'done', issuer_ref, series, number }, at); };
    await queued('cs_1', 'cs_1', 'SPN', '00001');
    await queued('cs_b1', 'b-1', 'BLU', '7');
    await billing().keepInvoiceDocument('cs_b1', JSON.stringify(doc({ id: 'BLU-7', issueDate: '2026-11-05' })), at);
    await queued('cs_b2', 'b-2', 'BLU', '8');
    await queued('storno:cs_b2', 'b-2', 'BLU', '8');
  });
  afterAll(async () => { await app.close(); });

  it('lists each document once, newest first, with its buyer, its total and the document it belongs with', async () => {
    const all = await rows();
    expect(all.map(r => r.number)).toEqual(['SPN-00004', 'SPN-00003', 'SPN-00002', 'BLU-8', 'SPN-00001', 'BLU-7']);
    expect(all.find(r => r.number === 'SPN-00001')).toMatchObject({ buyer: 'Ștefan Popa', what: 'Spine Premium', total_minor: 3120, currency: 'EUR', anaf: 'ok', reversed_by: ['SPN-00003'], pdf: true });
    expect(all.find(r => r.number === 'SPN-00003')).toMatchObject({ kind: 'credit', reverses: 'SPN-00001', total_minor: -3120, anaf: 'waiting' });
    expect(all.find(r => r.number === 'SPN-00004')).toMatchObject({ buyer: null, pdf: false });
    expect(all.find(r => r.number === 'BLU-8')).toMatchObject({ buyer: null, anaf: null, pdf: false });
  });

  it('is searched by number and by the buyer’s name as it is typed, and narrowed to a month or to what ANAF said', async () => {
    expect((await rows('?search=stefan')).map(r => r.number)).toEqual(['SPN-00003', 'SPN-00001', 'BLU-7']);
    // A number finds the document and the credit note for it.
    expect((await rows('?search=spn-00001')).map(r => r.number)).toEqual(['SPN-00003', 'SPN-00001']);
    expect((await rows('?month=2026-12')).map(r => r.number)).toEqual(['SPN-00004', 'SPN-00003', 'SPN-00002']);
    expect(await rows('?anaf=nok')).toEqual([expect.objectContaining({ number: 'SPN-00002', message: 'cumpărător lipsă' })]);
    expect((await get('?month=2026-12&limit=1')).json()).toMatchObject({ total: 3, months: ['2026-12', '2026-11'] });
  });

  it('opens the PDF of one that was kept, and is for the billing job alone', async () => {
    for (const id of ['cs_1', 'storno:cs_1', 'cs_b1']) {
      const res = await get(`/${encodeURIComponent(id)}/pdf`);
      expect([res.statusCode, res.headers['content-type'], res.rawPayload.subarray(0, 5).toString()], id).toEqual([200, 'application/pdf', '%PDF-']);
    }
    expect((await get('/cs_b1/pdf')).headers['content-disposition']).toBe('inline; filename="BLU-7.pdf"');
    for (const id of ['cs_3', 'cs_b2', 'cs_none']) expect((await get(`/${id}/pdf`)).statusCode, id).toBe(404);
    const other = await createTestUser('other-archive@spine.test');
    const them = await loginAs(app, other.email, other.password);
    for (const path of ['', '/cs_1/pdf']) {
      expect((await get(path, '')).statusCode).toBe(401);
      expect((await get(path, them)).statusCode).toBe(403);
    }
  });
});
