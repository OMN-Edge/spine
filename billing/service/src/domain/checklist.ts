import type { ChecklistPart } from 'billing-client/index.js';
import type { BillingContext } from '../context.js';
import { paymentProvider } from '../plugins/payments/index.js';
import { reasonOf } from '../reason.js';
import { taxLinkOf } from './invoicing.js';
import { drift, loadCatalog } from './products.js';
import { euSalesTotals } from './threshold.js';
import { CEILING_LEI_MINOR, romaniaTurnover } from './invoices/ceiling.js';
import { sellerOf } from './invoices/seller.js';
import { vatChosen, vatOf } from './invoices/vat.js';

/**
 * Billing's part of the operator's checklist (the app's admin Overview): the setup steps left before the app sells and invoices, and what waits for the operator, as ids and numbers
 * (the page holds the words). A check that fails is an item of its own (`check_failed`). The two that ask the provider or walk the year's invoices (the prices at the provider, the
 * turnover against the VAT ceiling) are kept ten minutes and forgotten when a change answers them (a publish, the VAT saved); a bad answer is kept only for seconds.
 */
/** Days before the end of ANAF's authorisation at which renewing it becomes an issue. */
export const EFACTURA_WARN_DAYS = 30;
/** The share of the VAT ceiling, and of the EU threshold, from which they are shown: the first alert's. */
export const NEAR = 0.7;
const KEEP_MS = 10 * 60_000;
const KEEP_BAD_MS = 15_000;

const kept = new Map<string, { until: number; value: Promise<unknown> }>();
function remembered<T>(key: string, work: () => Promise<T>, good: (value: T) => boolean = () => true): Promise<T> {
  const hit = kept.get(key);
  if (hit && Date.now() < hit.until) return hit.value as Promise<T>;
  const value = work();
  const entry = { until: Date.now() + KEEP_MS, value };
  kept.set(key, entry);
  value.then(v => { if (!good(v)) entry.until = Date.now() + KEEP_BAD_MS; }, () => { if (kept.get(key) === entry) kept.delete(key); });
  return value;
}
/** Forgets the kept answers, all of them or one: after a publish, or the VAT saved. */
export function forgetChecks(key?: 'prices' | 'turnover'): void { if (key) kept.delete(key); else kept.clear(); }

export async function checklistOf(ctx: BillingContext, now: Date = new Date()): Promise<ChecklistPart> {
  const steps: ChecklistPart['steps'] = [];
  const setup: ChecklistPart['setup'] = [];
  const waiting: ChecklistPart['waiting'] = [];
  let issues = setup;
  const at = now.getTime();
  const check = async (name: string, work: () => Promise<void>) => {
    try { await work(); } catch (err) { issues.push({ id: 'check_failed', detail: `${name}: ${reasonOf(err)}` }); }
  };
  const settings = ctx.settings;
  if (!settings.enabled) return { steps, setup, waiting };
  const { store, app } = ctx;
  const invoicing = settings.invoicing.enabled;
  // Invoicing whose settings cannot be read is off: the operator is told why.
  if (!settings.invoicing.enabled && settings.invoicing.problems?.length) issues.push({ id: 'settings', detail: settings.invoicing.problems.join('; ') });

  // Setup: what has to be in place once, each ticked from what its page keeps.
  if (invoicing) await check('the seller', async () => { steps.push({ id: 'seller', done: (await sellerOf(store)) !== null }); });
  if (invoicing) await check('the VAT settings', async () => { steps.push({ id: 'vat', done: await vatChosen(store) }); });
  const link = taxLinkOf(ctx);
  if (link) {
    await check('e-Factura', async () => {
      const status = await link.link.status();
      steps.push({ id: 'efactura', done: status.authorised });
      const left = status.refreshExpiresAt ? Math.floor((Date.parse(status.refreshExpiresAt) - at) / 86_400_000) : null;
      if (status.authorised && left !== null && left < EFACTURA_WARN_DAYS) issues.push({ id: 'efactura_expiring', count: left });
      const from = new Date(at - 30 * 86_400_000).toISOString().slice(0, 10);
      const rejected = (await store.billing.efacturaDocumentsDatedBetween(from, now.toISOString().slice(0, 10))).filter(d => d.anaf_state === 'nok').length;
      if (rejected > 0) issues.push({ id: 'efactura_rejected', count: rejected });
    });
  }
  const provider = paymentProvider(settings.payment, app.presentation);
  await check('the products', async () => {
    const products = await loadCatalog(store, app.products, provider, now);
    const sold = products.filter(p => p.on_sale === 1);
    const required = app.products.filter(t => t.required).every(t => sold.some(p => p.id === t.id));
    const unsent = sold.some(p => p.prices.length === 0 || p.prices.some(v => v.providerPriceId === null));
    steps.push({ id: 'catalog', done: required && !unsent });
  });
  steps.push({ id: 'live_payments', done: settings.payment.environment === 'production' });
  await check('the prices at the payment provider', async () => {
    const differences = await remembered('prices', () => drift(store, app.products, provider), d => d.length === 0);
    if (differences.length > 0) issues.push({ id: 'prices_differ', count: differences.length });
  });

  // Now: what is waiting for the operator, shown whenever it is there.
  issues = waiting;
  if (invoicing) await check('the invoices', async () => {
    const counts = await store.billing.invoiceCounts();
    if (counts.failed + counts.check > 0) issues.push({ id: 'invoices_stopped', count: counts.failed + counts.check });
  });
  if (invoicing) await check('the VAT ceiling', async () => {
    const vat = await vatOf(store);
    if (vat.registered && (!vat.from || vat.from <= now.toISOString().slice(0, 10))) return;
    const turnover = await remembered('turnover', () => romaniaTurnover(ctx, now.getUTCFullYear()));
    const share = turnover.minor / CEILING_LEI_MINOR;
    if (share >= NEAR) issues.push({ id: 'vat_ceiling', count: Math.floor(share * 100) });
  });
  if (invoicing) await check('the EU threshold', async () => {
    const eu = await euSalesTotals(store, now);
    const share = Math.max(eu.thisYear, eu.lastYear) / eu.limit;
    if (share >= NEAR) issues.push({ id: 'eu_threshold', count: Math.floor(share * 100) });
  });
  await check('the withdrawals', async () => {
    const open = await store.billing.withdrawalCount('requested');
    if (open > 0) issues.push({ id: 'withdrawals', count: open });
  });
  return { steps, setup, waiting };
}
