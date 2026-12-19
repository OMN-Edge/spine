import type { AccountsStore } from 'spine-core/store/types.js';
import { billing } from './billing/client.js';
import { billingOn } from './billing/settings.js';
import { syncFairUse } from './plans/fair-use.js';
import { differing, lastFetch } from './plans/price-watch.js';
import { askRelay } from './relay/ask.js';
import { getMailer } from './mail/index.js';
import type { Dashboard } from './dashboard.js';
import { reasonOf } from './failure.js';

/**
 * The admin Overview's checklist (`GET /api/admin/checklist`, `web/src/components/AdminChecklist.tsx`): the setup steps left before Spine sells and invoices, and what needs the operator now.
 * Each item is worked out from what its own admin page reads, so a fact has one source; only ids and numbers go out, and the page holds the words. A check that fails becomes an item
 * of its own (`check_failed`), never an empty list. Billing's part (the seller, the VAT, the link to the tax authority, the catalog, live payments, and what waits: stopped invoices,
 * the VAT ceiling, the EU threshold, withdrawals) is billing's own (`billing().admin.checklist()`), which keeps its slow checks itself; the relay's call to the model is kept here
 * for ten minutes, and forgotten when a change on the admin page answers it (`forgetChecks`). An answer that something is not right is kept only for
 * seconds: each instance keeps its own, so a change made through another one would otherwise stay unseen here. The model may take half a minute to answer, and the rest of the list does not
 * wait for it: its step is `checking` meanwhile, and the page asks again.
 */
/** Spine's own steps and issues; billing's (the seller, the VAT, the tax authority's link, the catalog, live payments, and what waits of them) are its own ids, passed on. */
export type StepId = 'mail' | 'ai' | (string & {});
export type IssueId = 'settings' | 'model_prices' | 'approvals' | 'apps_waiting' | 'practices_waiting' | 'ai_above_alert' | 'ai_budget' | 'check_failed' | (string & {});
export interface Step { id: StepId; done: boolean; /** Why it is not done, in a service's or the settings' own words, where there is more to say than the step's name. */ detail?: string | null; /** Not known yet: the service asked has not answered. */ checking?: boolean }
export interface Issue { id: IssueId; /** How many, or the percentage, or the days left: what the page puts in its sentence. */ count?: number; detail?: string | null }
export interface Checklist { steps: Step[]; issues: Issue[] }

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
/** Forgets the kept answers, all of them or the model's (`ai`): after a model is chosen. */
export function forgetChecks(key?: 'ai'): void { if (key) kept.delete(key); else kept.clear(); }

const message = (err: unknown) => (reasonOf(err));

export async function checklistOf(store: AccountsStore, dashboard: () => Promise<Dashboard>, now: Date = new Date()): Promise<Checklist> {
  const steps: Step[] = [];
  const issues: Issue[] = [];
  /** Runs one check; a failure is said as an item of its own and the others go on. */
  const check = async (name: string, work: () => Promise<void>) => {
    try { await work(); } catch (err) { issues.push({ id: 'check_failed', detail: `${name}: ${message(err)}` }); }
  };

  // Billing's part: its setup steps first, and what waits for the operator, placed with Spine's own below.
  let part: Awaited<ReturnType<ReturnType<typeof billing>['admin']['checklist']>> = { steps: [], setup: [], waiting: [] };
  if (billingOn()) {
    try { part = await billing().admin.checklist(now); } catch (err) { issues.push({ id: 'settings', detail: message(err) }); }
  }
  steps.push(...part.steps);
  issues.push(...part.setup);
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
  issues.push(...part.waiting);
  await check('the accounts', async () => {
    const waiting = await store.users.countWaiting();
    if (waiting > 0) issues.push({ id: 'approvals', count: waiting });
  });
  // A clinic's app and a doctor's practice wait for a person with the support job before anyone can use them: said here, not only on their pages.
  await check('the clinic apps', async () => {
    const waiting = (await store.apps.waiting()).length;
    if (waiting > 0) issues.push({ id: 'apps_waiting', count: waiting });
  });
  await check('the practices', async () => {
    const waiting = (await store.practices.waiting()).length;
    if (waiting > 0) issues.push({ id: 'practices_waiting', count: waiting });
  });
  await check('the AI costs', async () => {
    const { costs } = await dashboard();
    if (costs.above_alert > 0) issues.push({ id: 'ai_above_alert', count: costs.above_alert });
    if (costs.budget_euros !== null && costs.budget_euros > 0 && costs.euros / costs.budget_euros >= 0.8) issues.push({ id: 'ai_budget', count: Math.round((costs.euros / costs.budget_euros) * 100) });
  });
  return { steps, issues };
}
