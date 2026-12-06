import { describe, expect, it } from 'vitest';
import type { BillingStore } from '../store/port.js';
import type { InvoicingSettings } from '../settings.js';
import { INVOICING, invoicingPlugins, type PluginNeeds } from '../plugins/invoicing/index.js';
import { describeInvoicingContract, type InvoicingHarness, type OutsideService } from '../plugins/invoicing/contract.js';
import { documentOfDraft, type AnafStore, type AnafTokens, type DocumentPatch, type StoredDocument, type UblSeller, type ZeroVat } from '../plugins/tax/anaf/index.js';
import { sealText } from '../plugins/tax/anaf/seal.js';

/**
 * The invoicing contract (`plugins/invoicing/contract.ts`) run against every plugin the registry names, each made through the registry with a scripted stand-in of the service
 * outside it: the company's own numbering with its documents in memory and a scripted ANAF behind it, and Billyou with a scripted Billyou API. Invented company, buyers and keys.
 */
type Active = Extract<InvoicingSettings, { enabled: true }>;
type Verdict = 'accept' | 'refuse';

const SELLER: UblSeller = { name: 'Exemplu Software SRL', cif: '12345678', street: 'Strada Exemplu 10', city: 'Cluj-Napoca', county: 'CJ', postalCode: '400001', email: 'billing@example.test' };
const ZERO: ZeroVat = { category: 'O', note: 'Neplătitor de TVA' };
const KEY = Buffer.alloc(32, 7);

/** The lost answer of a request, as `fetch` gives it when the wait runs out. */
const timeout = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const xml = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/xml' } });

/** What both stand-ins share: the requests counted, an answer to lose, and the tax authority's verdict. */
function outsideOf(documents: () => number) {
  let calls = 0;
  let lose = false;
  let lost = false;
  let verdict: Verdict = 'accept';
  const outside: OutsideService = {
    calls: () => calls, documents,
    loseNextAnswer: () => { lose = true; lost = false; },
    keepAnswers: () => { const was = lost; lose = false; lost = false; return was; },
    taxAuthority: v => { verdict = v; },
  };
  /** Runs a request: counted, done, and its answer lost where one was asked to be and the request is for the document itself. */
  const serve = async (forTheDocument: boolean, done: () => Response | Promise<Response>): Promise<Response> => {
    calls++;
    const answer = await done();
    if (forTheDocument && lose) { lose = false; lost = true; throw timeout(); }
    return answer;
  };
  return { outside, serve, verdict: () => verdict };
}

// ---- The company's own numbering, its documents in memory, and ANAF scripted -------------------------------------------------------------------------------------------

function memoryAnafStore(): AnafStore & { count(): number } {
  const docs = new Map<string, StoredDocument>();
  const series = new Map<string, number>();
  const tokens: AnafTokens = { sealed: sealText(KEY, JSON.stringify({ access: 'access-token', refresh: 'refresh-token' })), access_expires_at: '2099-01-01T00:00:00.000Z', refresh_expires_at: '2099-06-01T00:00:00.000Z', authorised_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z' };
  return {
    count: () => docs.size,
    efacturaTokens: async () => tokens,
    efacturaSaveTokens: async () => {},
    efacturaBeginAuthorisation: async () => {},
    efacturaFinishAuthorisation: async () => false,
    async efacturaReserve(draftId, kind, s, issueDate, at, reverses) {
      const had = docs.get(draftId);
      if (had) return { ...had };
      const number = (series.get(s) ?? 0) + 1;
      series.set(s, number);
      const doc: StoredDocument = { draft_id: draftId, kind, series: s, number, issue_date: issueDate, reverses, xml: null, input: null, anaf_index: null, anaf_state: null, anaf_message: null, signed: null, created_at: at, updated_at: at };
      docs.set(draftId, doc);
      return { ...doc };
    },
    efacturaDocument: async id => (docs.has(id) ? { ...docs.get(id)! } : null),
    async efacturaUpdateDocument(id: string, patch: DocumentPatch, at: string) { const d = docs.get(id); if (d) docs.set(id, { ...d, ...patch, updated_at: at }); },
  };
}

async function ownNumbering(): Promise<InvoicingHarness> {
  const store = memoryAnafStore();
  const { outside, serve, verdict } = outsideOf(() => store.count());
  /** ANAF's uploads by index, each with the verdict it was given when sent. */
  const uploads = new Map<string, Verdict>();
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/validare/FACT1') || url.pathname.endsWith('/validare/FCN')) return serve(false, () => json(200, { stare: 'ok' }));
    if (/\/(upload|uploadb2c)$/.test(url.pathname) && init?.method === 'POST') {
      return serve(true, () => {
        const index = String(5000 + uploads.size);
        uploads.set(index, verdict());
        return xml(`<header xmlns="mfp:anaf:dgti:spv:respUploadFisier:v1" dateResponse="202611201000" ExecutionStatus="0" index_incarcare="${index}"/>`);
      });
    }
    if (url.pathname.endsWith('/stareMesaj')) {
      return serve(true, () => {
        const was = uploads.get(url.searchParams.get('id_incarcare') ?? '');
        return xml(`<header xmlns="mfp:anaf:dgti:efactura:stareMesajFactura:v1" stare="${was === 'refuse' ? 'nok' : 'ok'}"/>`);
      });
    }
    throw new Error(`the scripted ANAF has no ${init?.method ?? 'GET'} ${url.pathname}`);
  };
  const settings: Active = {
    enabled: true, issuer: 'spine', vatPercent: 0, efactura: true,
    direct: { mode: 'test', clientId: 'client', clientSecret: 'secret', redirectUri: 'https://billing.example.test/anaf/callback', key: KEY, series: 'EXM', zeroVat: ZERO, publicUrl: 'https://billing.example.test' },
  };
  const needs: PluginNeeds = { seller: async () => SELLER, vat: async () => ({ percent: 0, zeroVat: ZERO }), brand: { name: 'Exemplu', mark: [] }, fetcher };
  const { issuer } = invoicingPlugins({ billing: store } as unknown as Pick<BillingStore, 'billing'>, settings, needs);
  return {
    plugin: issuer, outside,
    keptCopy: (draft, printed) => JSON.stringify(documentOfDraft({ draft, id: printed, issueDate: draft.paidAt.slice(0, 10), seller: SELLER, zeroVat: ZERO })),
  };
}

// ---- Billyou, its API scripted -----------------------------------------------------------------------------------------------------------------------------------------

async function billyou(): Promise<InvoicingHarness> {
  const clients: Array<{ _id: string; name: string; taxId: string; country: string; contactEmails: Array<{ email: string }> }> = [];
  /** Invoices and stornos by Billyou's id; an invoice by its idempotency key; payments by invoice; e-Factura submissions by invoice. */
  const invoices = new Map<string, { serialNumber: string; clientId: string; storno: boolean; reversedBy: string | null }>();
  const byKey = new Map<string, string>();
  const payments = new Map<string, Array<{ reference: string }>>();
  const submissions = new Map<string, Verdict>();
  const { outside, serve, verdict } = outsideOf(() => invoices.size);
  let numbered = 0;
  const make = (clientId: string, storno: boolean) => {
    const id = `inv_${(++numbered).toString().padStart(4, '0')}`;
    invoices.set(id, { serialNumber: `BY-${String(numbered).padStart(5, '0')}`, clientId, storno, reversedBy: null });
    return id;
  };
  const answer = (id: string) => ({ success: true, data: { invoiceId: id, serialNumber: invoices.get(id)!.serialNumber } });
  const missing = () => json(404, { success: false, errorCode: 'NOT_FOUND', message: 'Invoice not found' });

  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api/, '');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    const headers = new Headers(init?.headers);
    if (headers.get('x-api-key') !== 'billyou-test-key') return json(401, { success: false, message: 'Unauthorized' });
    let m: RegExpMatchArray | null;
    if (path === '/clients' && method === 'GET') return serve(false, () => json(200, { success: true, data: clients }));
    if (path === '/clients' && method === 'POST') {
      return serve(false, () => {
        const made = { _id: `cli_${clients.length + 1}`, name: String(body.name), taxId: String(body.taxId), country: String((body.address as { country: string }).country), contactEmails: (body.contactEmails as string[]).map(email => ({ email })) };
        clients.push(made);
        return json(201, { success: true, data: { _id: made._id } });
      });
    }
    if (path === '/invoices' && method === 'POST') {
      return serve(true, () => {
        const key = headers.get('idempotency-key') ?? '';
        const id = byKey.get(key) ?? make(String(body.clientId), false);
        byKey.set(key, id);
        return json(201, answer(id));
      });
    }
    if ((m = /^\/invoices\/([^/]+)\/payments$/.exec(path))) {
      const id = decodeURIComponent(m[1]!);
      if (method === 'GET') return serve(false, () => json(200, { success: true, data: { data: payments.get(id) ?? [] } }));
      return serve(false, () => { payments.set(id, [...(payments.get(id) ?? []), { reference: String(body.reference) }]); return json(201, { success: true, data: {} }); });
    }
    if ((m = /^\/invoices\/([^/]+)\/pdf$/.exec(path))) {
      const id = decodeURIComponent(m[1]!);
      return serve(true, () => (invoices.has(id) ? json(200, { success: true, data: { downloadUrl: `https://files.billyou.example.test/${id}.pdf?sig=abc` } }) : missing()));
    }
    if ((m = /^\/invoices\/([^/]+)\/storno$/.exec(path))) {
      const id = decodeURIComponent(m[1]!);
      return serve(true, () => {
        const invoice = invoices.get(id);
        if (!invoice) return missing();
        if (invoice.reversedBy) return json(409, { success: false, errorCode: 'ALREADY_REVERSED', message: 'The invoice has already been reversed' });
        invoice.reversedBy = make(invoice.clientId, true);
        return json(201, answer(invoice.reversedBy));
      });
    }
    if ((m = /^\/invoices\/([^/]+)\/efactura\/submissions$/.exec(path)) && method === 'POST') {
      const id = decodeURIComponent(m[1]!);
      return serve(true, () => {
        const invoice = invoices.get(id);
        if (!invoice) return missing();
        if (clients.find(c => c._id === invoice.clientId)?.country !== 'RO') return json(400, { success: false, errorCode: 'NON_ROMANIAN_CLIENT', message: 'e-Factura is only for Romanian clients' });
        submissions.set(id, verdict());
        return json(201, { success: true, data: { status: 'pending' } });
      });
    }
    if ((m = /^\/efactura\/submissions\/([^/]+)$/.exec(path)) && method === 'GET') {
      const id = decodeURIComponent(m[1]!);
      return serve(true, () => {
        const was = submissions.get(id);
        if (!was) return json(404, { success: false, errorCode: 'NOT_FOUND', message: 'No submission' });
        return json(200, { success: true, data: was === 'accept' ? { status: 'validated' } : { status: 'rejected', error: { message: 'BR-RO-100: the buyer’s address is incomplete' } } });
      });
    }
    throw new Error(`the scripted Billyou has no ${method} ${path}`);
  };
  const settings: Active = { enabled: true, issuer: 'billyou', vatPercent: 0, efactura: true, billyou: { apiKey: 'billyou-test-key', seriesId: 'series_1', zeroVat: { taxCategory: 'O' } } };
  const needs: PluginNeeds = { seller: async () => SELLER, vat: async () => ({ percent: 0, zeroVat: ZERO }), brand: { name: 'Exemplu', mark: [] }, fetcher };
  const { issuer } = invoicingPlugins({ billing: memoryAnafStore() } as unknown as Pick<BillingStore, 'billing'>, settings, needs);
  return { plugin: issuer, outside, keptCopy: (draft, printed) => JSON.stringify({ id: printed, draft: draft.id }) };
}

const HARNESSES: Record<keyof typeof INVOICING, () => Promise<InvoicingHarness>> = { spine: ownNumbering, billyou };

for (const [id, harness] of Object.entries(HARNESSES)) describeInvoicingContract(id, harness);

describe('the invoicing registry', () => {
  it('has a stand-in, and so a run of the contract, for every plugin it names', () => {
    expect(Object.keys(HARNESSES).sort()).toEqual(Object.keys(INVOICING).sort());
  });
});
