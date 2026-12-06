import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { UblDocument } from 'billing-service/plugins/tax/anaf/index.js';
import type { ArchiveRow } from 'billing-service/domain/invoices/archive.js';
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
  const find = async (body: object = {}, who = cookie) => app.inject({ method: 'POST', url: '/api/admin/invoices/find', headers: who ? { cookie: who } : {}, payload: body });
  const rows = async (body: object = {}) => (await find(body)).json().invoices as ArchiveRow[];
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
    // ANAF's signed answer to it, as ANAF sends it: a ZIP (here only its first bytes and a name).
    await billing().efacturaUpdateDocument('cs_1', { signed: Buffer.from('PK\u0003\u0004 signed by ANAF').toString('base64') }, at);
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
    // One a service numbered and ANAF then refused: stopped, and an invoice all the same.
    await queued('cs_b3', 'b-3', 'BLU', '9');
    await billing().updateInvoice('cs_b3', { state: 'failed', resume: 'issued' }, at);
  });
  afterAll(async () => { await app.close(); });

  it('lists each document once, newest first, with its buyer, its total and the document it belongs with', async () => {
    const all = await rows();
    expect(all.map(r => r.number)).toEqual(['SPN-00004', 'SPN-00003', 'SPN-00002', 'BLU-9', 'BLU-8', 'SPN-00001', 'BLU-7']);
    expect(all.find(r => r.number === 'SPN-00001')).toMatchObject({ buyer: 'Ștefan Popa', what: 'Spine Premium', total_minor: 3120, currency: 'EUR', anaf: 'ok', reversed_by: ['SPN-00003'], pdf: true });
    expect(all.find(r => r.number === 'SPN-00003')).toMatchObject({ kind: 'credit', reverses: 'SPN-00001', total_minor: -3120, anaf: 'waiting' });
    expect(all.find(r => r.number === 'SPN-00004')).toMatchObject({ buyer: null, pdf: false });
    expect(all.find(r => r.number === 'BLU-8')).toMatchObject({ buyer: null, anaf: null, pdf: false });
  });

  it('is searched by number and by the buyer’s name as it is typed, and narrowed to a month or to what ANAF said', async () => {
    expect((await rows({ search: 'stefan' })).map(r => r.number)).toEqual(['SPN-00003', 'SPN-00001', 'BLU-7']);
    // A number finds the document and the credit note for it.
    expect((await rows({ search: 'spn-00001' })).map(r => r.number)).toEqual(['SPN-00003', 'SPN-00001']);
    expect((await rows({ month: '2026-12' })).map(r => r.number)).toEqual(['SPN-00004', 'SPN-00003', 'SPN-00002']);
    expect(await rows({ anaf: 'nok' })).toEqual([expect.objectContaining({ number: 'SPN-00002', message: 'cumpărător lipsă' })]);
    expect((await find({ month: '2026-12', limit: 1 })).json()).toMatchObject({ total: 3, months: ['2026-12', '2026-11'] });
  });

  it('downloads ANAF’s signed copy of one ANAF accepted, as ANAF gave it, and is for the billing job alone', async () => {
    const all = await rows();
    expect(all.filter(r => r.signed).map(r => r.number)).toEqual(['SPN-00001']);
    const res = await get('/cs_1/anaf.zip');
    expect([res.statusCode, res.headers['content-type'], res.headers['content-disposition'], res.rawPayload.toString()]).toEqual([200, 'application/zip', 'attachment; filename="SPN-00001-ANAF.zip"', 'PK\u0003\u0004 signed by ANAF']);
    // Refused, not sent, a service's, unknown: nothing signed to give.
    for (const id of ['cs_2', 'storno:cs_1', 'cs_b1', 'cs_none']) expect((await get(`/${encodeURIComponent(id)}/anaf.zip`)).statusCode, id).toBe(404);
    const other = await createTestUser('other-signed@spine.test');
    expect([(await get('/cs_1/anaf.zip', '')).statusCode, (await get('/cs_1/anaf.zip', await loginAs(app, other.email, other.password))).statusCode]).toEqual([401, 403]);
  });

  it('opens the PDF of one that was kept, and is for the billing job alone', async () => {
    // A credit note of part of a payment: its id is two of Stripe's, a hundred letters and more.
    const part = `credit:cs_test_${'a'.repeat(58)}:re_${'3'.repeat(24)}`;
    await billing().efacturaReserve(part, 'credit', 'PRT', '2026-01-01', at, 'cs_1');
    await billing().efacturaUpdateDocument(part, { input: JSON.stringify(doc({ kind: 'credit', reverses: 'SPN-00001' })) }, at);
    for (const id of ['cs_1', 'storno:cs_1', 'cs_b1', part]) {
      const res = await get(`/${encodeURIComponent(id)}/pdf`);
      expect([res.statusCode, res.headers['content-type'], res.rawPayload.subarray(0, 5).toString()], id).toEqual([200, 'application/pdf', '%PDF-']);
    }
    expect((await get('/cs_b1/pdf')).headers['content-disposition']).toBe('inline; filename="BLU-7.pdf"');
    for (const id of ['cs_3', 'cs_b2', 'cs_none']) expect((await get(`/${id}/pdf`)).statusCode, id).toBe(404);
    const other = await createTestUser('other-archive@spine.test');
    const them = await loginAs(app, other.email, other.password);
    expect([(await find({}, '')).statusCode, (await find({}, them)).statusCode, (await get('/cs_1/pdf', '')).statusCode, (await get('/cs_1/pdf', them)).statusCode]).toEqual([401, 403, 401, 403]);
  });
});
