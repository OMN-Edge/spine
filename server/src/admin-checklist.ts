import type { AccountsStore } from 'spine-core/store/types.js';
import { loadBillingConfig } from './billing/config.js';
import { billingProvider } from './billing/provider.js';
import { loadInvoicingConfig } from './billing/invoicing/config.js';
import { anafFromSettings } from './billing/invoicing/queue.js';
import { sellerOf } from './billing/invoicing/seller.js';
import { vatChosen, vatOf } from './billing/invoicing/vat.js';
import { CEILING_LEI_MINOR, romaniaTurnover } from './billing/invoicing/ceiling.js';
import { drift, loadCatalog } from 'billing-service/domain/products.js';
import { euSalesTotals } from 'billing-service/domain/threshold.js';
import { SPINE_PRODUCTS } from './plans/products.js';
import { syncFairUse } from './plans/fair-use.js';
import { differing, lastFetch } from './plans/price-watch.js';
import { askRelay } from './relay/ask.js';
import { getMailer } from './mail/index.js';
import type { Dashboard } from './dashboard.js';
import { reasonOf } from './failure.js';

/**
 * The admin Overview's checklist (`GET /api/admin/checklist`, `web/src/components/AdminChecklist.tsx`): the setup steps left before Spine sells and invoices, and what needs the operator now.
 * Each item is worked out from what its own admin page reads, so a fact has one source; only ids and numbers go out, and the page holds the words. A check that fails becomes an item
 * of its own (`check_failed`), never an empty list. The three that ask outside services or walk the year's invoices (the prices at Stripe, the relay's call to the model, the turnover
 * against the VAT ceiling) are kept for ten minutes, and forgotten when a change on the admin page answers them (`forgetChecks`). An answer that something is not right is kept only for
 * seconds: each instance keeps its own, so a change made through another one would otherwise stay unseen here. The model may take half a minute to answer, and the rest of the list does not
 * wait for it: its step is `checking` meanwhile, and the page asks again.
 */
export type StepId = 'seller' | 'vat' | 'efactura' | 'catalog' | 'live_payments' | 'mail' | 'ai';
export type IssueId =
  | 'settings' | 'prices_differ' | 'model_prices' | 'invoices_stopped' | 'efactura_rejected' | 'efactura_expiring' | 'withdrawals' | 'approvals'
  | 'vat_ceiling' | 'eu_threshold' | 'ai_above_alert' | 'ai_budget' | 'check_failed';
export interface Step { id: StepId; done: boolean; /** Why it is not done, in a service's or the settings' own words, where there is more to say than the step's name. */ detail?: string | null; /** Not known yet: the service asked has not answered. */ checking?: boolean }
export interface Issue { id: IssueId; /** How many, or the percentage, or the days left: what the page puts in its sentence. */ count?: number; detail?: string | null }
export interface Checklist { steps: Step[]; issues: Issue[] }

/** Days before the end of ANAF's authorisation at which renewing it becomes an issue. */
export const EFACTURA_WARN_DAYS = 30;
/** The share of the VAT ceiling, and of the EU threshold, from which they are shown: the first alert's (`ceiling.ts`). */
export const NEAR = 0.7;
const KEEP_MS = 10 * 60_000;
/** Longer than the page waits before it asks again about a step that is `checking`, so that a slow check's bad answer is seen before it is dropped. */
const KEEP_BAD_MS = 15_000;
/** How long the list waits for the model. */
const WAIT_MS = 4_000;

const kept = new Map<string, { until: number; value: Promise<unknown> }>();
/** A slow check's answer, worked out at most once in ten minutes; one that is not `good` is asked again after some seconds, and one that failed at once. */
function remembered<T>(key: string, work: () => Promise<T>, good: (value: T) => boolean = () => true): Promise<T> {
  const hit = kept.get(key);
  if (hit && Date.now() < hit.until) return hit.value as Promise<T>;
  const value = work();
  const entry = { until: Date.now() + KEEP_MS, value };
  kept.set(key, entry);
  value.then(v => { if (!good(v)) entry.until = Date.now() + KEEP_BAD_MS; }, () => { if (kept.get(key) === entry) kept.delete(key); });
  return value;
}
/** The answer, or null when it takes longer than `ms`; the work goes on. */
async function within<T>(value: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([value, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), ms); })]); } finally { clearTimeout(timer); }
}
/** Forgets the kept answers, all of them or one (`prices`, `ai`, `turnover`): after a publish, a model chosen, or the VAT saved. */
export function forgetChecks(key?: 'prices' | 'ai' | 'turnover'): void { if (key) kept.delete(key); else kept.clear(); }

const message = (err: unknown) => (reasonOf(err));

export async function checklistOf(store: AccountsStore, dashboard: () => Promise<Dashboard>, now: Date = new Date()): Promise<Checklist> {
  const steps: Step[] = [];
  const issues: Issue[] = [];
  const at = now.getTime();
  /** Runs one check; a failure is said as an item of its own and the others go on. */
  const check = async (name: string, work: () => Promise<void>) => {
    try { await work(); } catch (err) { issues.push({ id: 'check_failed', detail: `${name}: ${message(err)}` }); }
  };

  let billing: ReturnType<typeof loadBillingConfig> = { enabled: false };
  let invoicing: ReturnType<typeof loadInvoicingConfig> = { enabled: false };
  try { billing = loadBillingConfig(); } catch (err) { issues.push({ id: 'settings', detail: message(err) }); }
  try { invoicing = loadInvoicingConfig(billing); } catch (err) { issues.push({ id: 'settings', detail: message(err) }); }

  // Setup: what has to be in place once, each ticked from what its page keeps.
  if (invoicing.enabled) {
    await check('the seller', async () => { steps.push({ id: 'seller', done: (await sellerOf(store)) !== null }); });
    await check('the VAT settings', async () => { steps.push({ id: 'vat', done: await vatChosen(store) }); });
    const efactura = invoicing.issuer === 'spine' ? anafFromSettings() : null;
    if (efactura) {
      await check('e-Factura', async () => {
        const status = await efactura.link.status();
        steps.push({ id: 'efactura', done: status.authorised });
        const left = status.refreshExpiresAt ? Math.floor((Date.parse(status.refreshExpiresAt) - at) / 86_400_000) : null;
        if (status.authorised && left !== null && left < EFACTURA_WARN_DAYS) issues.push({ id: 'efactura_expiring', count: left });
        const from = new Date(at - 30 * 86_400_000).toISOString().slice(0, 10);
        const rejected = (await store.billing.efacturaDocumentsDatedBetween(from, now.toISOString().slice(0, 10))).filter(d => d.anaf_state === 'nok').length;
        if (rejected > 0) issues.push({ id: 'efactura_rejected', count: rejected });
      });
    }
  }
  if (billing.enabled) {
    const provider = billingProvider(billing);
    await check('the products', async () => {
      const products = await loadCatalog(SPINE_PRODUCTS, provider, now);
      const sold = products.filter(p => p.on_sale === 1);
      const required = SPINE_PRODUCTS.filter(t => t.required).every(t => sold.some(p => p.id === t.id));
      const unsent = sold.some(p => p.prices.length === 0 || p.prices.some(v => v.providerPriceId === null));
      steps.push({ id: 'catalog', done: required && !unsent });
    });
    steps.push({ id: 'live_payments', done: billing.environment === 'production' });
    await check('the prices at the payment provider', async () => {
      const differences = await remembered('prices', () => drift(SPINE_PRODUCTS, provider), d => d.length === 0);
      if (differences.length > 0) issues.push({ id: 'prices_differ', count: differences.length });
    });
  }
  steps.push({ id: 'mail', done: getMailer().enabled });
  await check('the model', async () => {
    const running = await within(remembered('ai', async () => {
      const info = await askRelay(null);
      if (!info || typeof info.provider !== 'string' || typeof info.model !== 'string') return { ok: false, detail: 'the relay did not answer' };
      const tried = await askRelay({ provider: info.provider, model: info.model });
      if (tried?.configured !== true) return { ok: false, detail: Array.isArray(tried?.problems) ? (tried.problems as string[]).join('; ') : 'the provider is not configured on the relay' };
      if (tried.reached !== true) return { ok: false, detail: typeof tried.note === 'string' ? tried.note : `the provider did not accept a call for ${info.model}` };
      return { ok: true, detail: null };
    }, r => r.ok), WAIT_MS);
    steps.push(running ? { id: 'ai', done: running.ok, detail: running.detail } : { id: 'ai', done: false, checking: true });
  });

  // Now: what is waiting for the operator, shown whenever it is there.
  await check('the model prices', async () => {
    await syncFairUse(store);
    const waiting = differing((await lastFetch(store))?.proposals ?? []).length;
    if (waiting > 0) issues.push({ id: 'model_prices', count: waiting });
  });
  if (invoicing.enabled) {
    await check('the invoices', async () => {
      const counts = await store.billing.invoiceCounts();
      if (counts.failed + counts.check > 0) issues.push({ id: 'invoices_stopped', count: counts.failed + counts.check });
    });
    await check('the VAT ceiling', async () => {
      const vat = await vatOf(store);
      if (vat.registered && (!vat.from || vat.from <= now.toISOString().slice(0, 10))) return;
      const turnover = await remembered('turnover', () => romaniaTurnover(now.getUTCFullYear()));
      const share = turnover.minor / CEILING_LEI_MINOR;
      if (share >= NEAR) issues.push({ id: 'vat_ceiling', count: Math.floor(share * 100) });
    });
    await check('the EU threshold', async () => {
      const eu = await euSalesTotals(store, now);
      const share = Math.max(eu.thisYear, eu.lastYear) / eu.limit;
      if (share >= NEAR) issues.push({ id: 'eu_threshold', count: Math.floor(share * 100) });
    });
  }
  if (billing.enabled) {
    await check('the withdrawals', async () => {
      const open = await store.billing.withdrawalCount('requested');
      if (open > 0) issues.push({ id: 'withdrawals', count: open });
    });
  }
  await check('the accounts', async () => {
    const waiting = await store.users.countWaiting();
    if (waiting > 0) issues.push({ id: 'approvals', count: waiting });
  });
  await check('the AI costs', async () => {
    const { costs } = await dashboard();
    if (costs.above_alert > 0) issues.push({ id: 'ai_above_alert', count: costs.above_alert });
    if (costs.budget_euros !== null && costs.budget_euros > 0 && costs.euros / costs.budget_euros >= 0.8) issues.push({ id: 'ai_budget', count: Math.round((costs.euros / costs.budget_euros) * 100) });
  });
  return { steps, issues };
}
