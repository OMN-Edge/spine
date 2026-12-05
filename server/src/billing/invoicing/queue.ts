import { getAccountsStore } from 'spine-core/store/index.js';
import { logger } from 'spine-core/logger.js';
import { billyouIssuer } from 'spine-billing/invoicing/billyou.js';
import { bnrRate } from 'spine-billing/invoicing/bnr.js';
import { openEfactura, type EfacturaForBilling as Efactura } from 'spine-billing/invoicing/efactura.js';
import { InvoiceError, type InvoiceIssuer } from 'spine-billing/invoicing/issuer.js';
import { processInvoice, reverseRefunded as reverse, type InvoicingContext, type RefundParts } from 'spine-billing/invoicing/queue.js';
import { billingProvider, type Enabled } from '../provider.js';
import { loadBillingConfig } from '../config.js';
import '../host.js';
import { invoiceBrand } from './brand.js';
import { invoiceReadyMail } from '../invoice-mail.js';
import { invoiceSummary } from './summary.js';
import type { SaleReason } from 'spine-billing/provider.js';
import { getMailer } from '../../mail/index.js';
import { loadInvoicingConfig, type InvoicingConfig } from './config.js';
import { keepDocument } from './own-pdf.js';
import { sellerOf } from './seller.js';
import { vatOf } from './vat.js';
import { vatTreatment } from 'spine-anaf/index.js';

/**
 * The queue of invoices (`spine-billing`, `invoicing/queue.ts`) with Spine's settings: which provider the operator named, made once for the process, the context a pass runs in, and the
 * entry points the payment route and the hourly job call. What the queue does with an invoice is the package's.
 */
export * from 'spine-billing/invoicing/queue.js';
type Active = Extract<InvoicingConfig, { enabled: true }>;

/** The service the operator named, made once for the process (a token is kept between calls). */
let made: { key: string; issuer: InvoiceIssuer; efactura: Efactura | null } | null = null;

function build(config: Active): NonNullable<typeof made> {
  const key = JSON.stringify([config.issuer, config.issuer === 'billyou' ? config.billyou : { ...config.direct, key: config.direct.key.toString('base64') }, config.vatPercent]);
  if (made?.key === key) return made;
  if (config.issuer === 'spine') {
    const { exemptNote, exemptNoteEn } = config;
    const efactura = openEfactura({
      ...config.direct, seller: () => sellerOf(getAccountsStore()),
      // The VAT of each invoice: the buyer's country and the company's registration (`vat.ts`), read when it is made.
      vat: async (country, date) => vatTreatment(country, date, await vatOf(getAccountsStore()), { exemptNote, exemptNoteEn }),
    }, getAccountsStore().billing, { brand: invoiceBrand() });
    return (made = { key, issuer: efactura.issuer, efactura });
  }
  const issuer = billyouIssuer({ apiKey: config.billyou.apiKey, seriesId: config.billyou.seriesId, exchangeRate: (currency, date) => bnrRate(currency, fetch, Date.now(), date), ...(config.billyou.zeroVat ? { zeroVat: config.billyou.zeroVat } : {}) });
  return (made = { key, issuer, efactura: null });
}

export function issuerFor(config: Active): InvoiceIssuer { return build(config).issuer; }

/** Spine's own numbering, documents and PDFs, where Spine is the provider (with e-Factura on or off): the PDF route uses it; null where a service numbers the invoices or billing is off. */
export function efacturaFromSettings(env: NodeJS.ProcessEnv = process.env): Efactura | null {
  const billing = loadBillingConfig(env);
  const config = loadInvoicingConfig(billing, env);
  return config.enabled && config.issuer === 'spine' ? build(config).efactura : null;
}

/** Spine's own link to ANAF, where Spine is the provider and sends to e-Factura (`SPINE_EFACTURA=on`): the operator's authorisation page uses it; null otherwise. */
export function anafFromSettings(env: NodeJS.ProcessEnv = process.env): Efactura | null {
  const billing = loadBillingConfig(env);
  const config = loadInvoicingConfig(billing, env);
  return config.enabled && config.issuer === 'spine' && config.efactura ? build(config).efactura : null;
}


/** The context from the settings, or null where invoices are not issued. */
export function contextFromSettings(env: NodeJS.ProcessEnv = process.env): InvoicingContext | null {
  const billing = loadBillingConfig(env);
  const config = loadInvoicingConfig(billing, env);
  if (!billing.enabled || !config.enabled) return null;
  const provider = billingProvider(billing as Enabled);
  // Through a service the VAT is put on the lines here, from the buyer's country and the company's registration, as Spine's own link does when it makes the invoice (`vat.ts`); the service takes only Romania's rates,
  // so the One Stop Shop is not used with it (what a buyer in another EU country is charged is then Romania's).
  // The buyer's document is Spine's own PDF whoever issues the invoice, and it carries the seller: with none saved the invoice waits, as Spine's own link's does, rather than be numbered at the service first.
  const vat = config.issuer === 'billyou' ? async (country: string, date: string) => {
    if (!(await sellerOf(getAccountsStore()))) throw new InvoiceError('no seller is set: an administrator saves it on the invoices page', true);
    return vatTreatment(country, date, { ...(await vatOf(getAccountsStore())), oss: false }, { exemptNote: config.exemptNote, exemptNoteEn: config.exemptNoteEn });
  } : undefined;
  return { issuer: issuerFor(config), issuerNamed: id => issuerNamed(id, config, env), config, readSale: ref => provider.readSale(ref), made: tellOfInvoice, keep: keepDocument(config), ...(vat ? { vat } : {}) };
}

/**
 * A service the settings named once and no longer do, for the invoices it made: their stornos, their e-Factura and their PDFs are its. Billyou, where its key and series
 * are still set; Spine's own numbering is not made again from settings that now name a service, so its invoices are then left to the operator. Null where it is not set up.
 */
let other: { key: string; issuer: InvoiceIssuer } | null = null;
function issuerNamed(id: string, config: Active, env: NodeJS.ProcessEnv): InvoiceIssuer | null {
  if (id === issuerFor(config).id) return issuerFor(config);
  const apiKey = (env.BILLYOU_API_KEY ?? '').trim();
  const seriesId = (env.BILLYOU_SERIES_ID ?? '').trim();
  if (id !== 'billyou' || !apiKey || !seriesId) return null;
  const key = JSON.stringify([apiKey, seriesId]);
  if (other?.key !== key) other = { key, issuer: billyouIssuer({ apiKey, seriesId, exchangeRate: (currency, date) => bnrRate(currency, fetch, Date.now(), date), zeroVat: { taxCategory: 'O' } }) };
  return other.issuer;
}


/** Puts a payment on the queue and tries it once, where the operator issues invoices. Called with the event; never throws, since a payment is acknowledged whatever happens to its invoice (the job tries again). */
export async function invoiceNewPayment(ref: string, userId: string | null): Promise<void> {
  try {
    const ctx = contextFromSettings();
    if (!ctx) return;
    const store = getAccountsStore();
    await store.billing.queueInvoice(ref, userId, new Date().toISOString());
    await processInvoice(ref, ctx);
  } catch (err) {
    logger.error('an invoice could not be queued or tried', { ref, reason: err instanceof Error ? err.message : String(err) });
  }
}


/** Every invoice whose time has come, a few at a time (the hourly job). */
export async function processDueInvoices(limit = 20): Promise<number> {
  const ctx = contextFromSettings();
  if (!ctx) return 0;
  const due = await getAccountsStore().billing.invoicesDue(new Date().toISOString(), limit);
  for (const row of due) await processInvoice(row.ref, ctx);
  return due.length;
}


/** A payment was refunded at the provider: the invoice made for it is reversed (`spine-billing`), in the context from the settings unless one is given. */
export async function reverseRefunded(refs: string[], full: boolean, refundId: string, context?: InvoicingContext | null, parts?: RefundParts): Promise<void> {
  return reverse(refs, full, refundId, context === undefined ? contextFromSettings() : context, parts);
}

/** Whether the account was paid back on a withdrawal in the last two days (the refund's event, and so its credit note, comes after the operator's decision). */
async function withdrawnLately(userId: string): Promise<boolean> {
  const since = Date.now() - 2 * 86_400_000;
  return (await getAccountsStore().billing.withdrawals('refunded', 50)).some(w => w.user_id === userId && !!w.decided_at && Date.parse(w.decided_at) > since);
}

/**
 * Tells the account that an invoice or a credit note is ready, by a short mail with a link and nothing attached (and nothing of the records): what was bought and the sum, from the
 * document just kept, and a plan's next payment as the provider counts it now (the subscription's own row is written after the invoice, so it is not read here). No mail where none is
 * set up or the account is gone; whatever cannot be read is left out of the mail, which is sent all the same.
 */
async function tellOfInvoice(document: { ref: string; issuerRef: string; userId: string | null; number: string; credit: boolean; reason: SaleReason | null; subscriptionId: string | null }): Promise<void> {
  const mailer = getMailer();
  if (!mailer.enabled || !document.userId) return;
  const user = await getAccountsStore().users.findById(document.userId);
  if (!user) return;
  // A withdrawal paid back has had its own mail, which says the sum and that the credit note follows: the credit note's is not sent as a second one.
  if (document.credit && (await withdrawnLately(document.userId))) return;
  const said = await invoiceSummary({ ref: document.ref, issuer_ref: document.issuerRef });
  const config = loadBillingConfig();
  const next = !document.credit && document.subscriptionId && config.enabled
    ? await billingProvider(config).nextPayment(document.subscriptionId).catch(err => { logger.warn('a plan’s next payment could not be read for the mail', { reason: err instanceof Error ? err.message : String(err) }); return null; })
    : null;
  await mailer.send(invoiceReadyMail({ email: user.email, language: user.language, time_zone: user.time_zone, display_name: user.display_name }, {
    number: document.number, credit: document.credit, reason: document.reason,
    what: said?.what ?? null, totalMinor: said?.totalMinor ?? null, currency: said?.currency ?? null,
    renewal: next ? { at: next.at, minor: next.amountMinor, currency: next.currency } : null,
  }));
}
