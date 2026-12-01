import type { AccountsStore } from 'spine-core/store/types.js';
import { PLANS as ENTITLEMENTS, TRIAL_TOTALS } from 'spine-core/billing/plans.js';
import { DB_KEY, DEFAULTS, DEFAULT_PRICES, DEFAULT_WATCH, NONE, fairUseView, forgetFairUseOverrides, syncFairUse } from './fair-use.js';

/**
 * Changing the hidden fair-use ceilings from the admin page (`plans/fair-use.ts` says what they are and why they are hidden): an **administrator
 * only**, never the marketing role, and the numbers are never sent to anyone else. A change names one value by its path (`premium.monthly.baseEuros`,
 * `watch.fractionOfCeiling`, `prices.inputPerMillionEur`) and is checked against the values that exist and a bound before it is kept in the database,
 * where the instances read it within half a minute. Forgetting a value (null) gives back the file's or the built-in one.
 */
const PLANS = ['trial', 'free', 'essential', 'premium', 'family'] as const;
const MAX = 1e13;

export interface FairUseRow {
  path: string; label: string; unit: 'count' | 'bytes' | 'multiple' | 'fraction' | 'euros'; value: number; builtin: number; source: 'admin' | 'file or default';
  /**
   * The value is no ceiling (a links' 0, `plans/links.ts`; the trial's `NONE`), and the plan's own limit that applies instead where it has one (the free plan's links a month,
   * the trial's totals): the page says so, not "0" or "1,000,000,000".
   */
  none?: true; plan?: { n: number; per: 'month' | 'trial' };
}
export interface FairUseSection { title: string; rows: FairUseRow[] }

const LABELS: Record<string, [string, FairUseRow['unit']]> = {
  'monthly.baseEuros': ['What AI may cost an account in a month, before its pages', 'euros'],
  'monthly.euroPerPage': ['And for each page it may read that month', 'euros'],
  'monthly.linkViews': ['Link opens a month', 'count'],
  'monthly.linkBytes': ['Link traffic a month', 'bytes'],
  'monthly.helpEuros': ['What help with using Spine may cost an account in a month', 'euros'],
  'yearly.messages': ['Questions in 12 months', 'count'],
  'yearly.translatedPages': ['Translated pages in 12 months', 'count'],
  'yearly.linkBytes': ['Link traffic in 12 months', 'bytes'],
};
/** The links' ceilings, where 0 is none (`linksRefuse`). */
const ZERO_IS_NONE = new Set(['monthly.linkViews', 'monthly.linkBytes', 'yearly.linkBytes']);
/** The plan's own limit a ceiling stands beside, where the plan has one. */
function ownLimit(plan: (typeof PLANS)[number], k: string): FairUseRow['plan'] | undefined {
  const e = ENTITLEMENTS[plan];
  if (k === 'monthly.linkViews' && Number.isFinite(e.linkViews)) return { n: e.linkViews, per: 'month' };
  if (k === 'monthly.linkBytes' && Number.isFinite(e.linkBytes)) return { n: e.linkBytes, per: 'month' };
  if (plan === 'trial' && k === 'yearly.messages') return { n: TRIAL_TOTALS.messages, per: 'trial' };
  if (plan === 'trial' && k === 'yearly.translatedPages') return { n: TRIAL_TOTALS.translated, per: 'trial' };
  return undefined;
}
/** A ceiling on what a plan does not include limits nothing, and is not shown for it (the free plan has no questions and no translation). */
const NEEDS: Record<string, 'chat' | 'translation'> = { 'yearly.messages': 'chat', 'yearly.translatedPages': 'translation' };
const PLAN_NAMES: Record<string, string> = { trial: 'Trial', free: 'Free', essential: 'Essential', premium: 'Premium (and Founding)', family: 'Family (the household)' };

const at = (o: unknown, path: string[]): unknown => path.reduce<unknown>((x, k) => (x && typeof x === 'object' ? (x as Record<string, unknown>)[k] : undefined), o);

export function fairUseSections(): FairUseSection[] {
  const { effective, set } = fairUseView();
  const sections: FairUseSection[] = PLANS.map(plan => ({
    title: PLAN_NAMES[plan]!,
    rows: Object.entries(LABELS).filter(([k]) => !NEEDS[k] || ENTITLEMENTS[plan][NEEDS[k]!]).map(([k, [label, unit]]): FairUseRow => {
      const path = [plan, ...k.split('.')];
      const row: FairUseRow = { path: path.join('.'), label, unit, value: at(effective.fairUse, path) as number, builtin: at(DEFAULTS, path) as number, source: typeof at(set, path) === 'number' ? 'admin' : 'file or default' };
      if (!((unit === 'count' && row.value >= NONE) || (row.value === 0 && ZERO_IS_NONE.has(k)))) return row;
      const own = ownLimit(plan, k);
      return { ...row, none: true, ...(own ? { plan: own } : {}) };
    }),
  }));
  const one = (path: string[], label: string, unit: FairUseRow['unit'], eff: unknown, builtin: unknown): FairUseRow => ({ path: path.join('.'), label, unit, value: eff as number, builtin: builtin as number, source: typeof at(set, path) === 'number' ? 'admin' : 'file or default' });
  sections.push({ title: 'Alerts and the cost estimate', rows: [
    one(['watch', 'fractionOfCeiling'], 'Tell me at this share of a ceiling', 'fraction', effective.watch.fractionOfCeiling, DEFAULT_WATCH.fractionOfCeiling),
    one(['prices', 'inputPerMillionEur'], 'Price of a million tokens sent to the model', 'euros', effective.prices.inputPerMillionEur, DEFAULT_PRICES.inputPerMillionEur),
    one(['prices', 'outputPerMillionEur'], 'Price of a million tokens it answers with', 'euros', effective.prices.outputPerMillionEur, DEFAULT_PRICES.outputPerMillionEur),
  ] });
  return sections;
}

/** Whether a path names a value that exists, and the bound it must keep. */
function boundOf(path: unknown): { path: string[]; max: number; min: number } | null {
  if (typeof path !== 'string' || path.length > 80) return null;
  const parts = path.split('.');
  if (parts[0] === 'watch' && parts.length === 2 && parts[1] === 'fractionOfCeiling') return { path: parts, min: 0.05, max: 1 };
  if (parts[0] === 'prices' && parts.length === 2 && (parts[1] === 'inputPerMillionEur' || parts[1] === 'outputPerMillionEur')) return { path: parts, min: 0, max: 1000 };
  if (parts.length === 3 && (PLANS as readonly string[]).includes(parts[0]!) && `${parts[1]}.${parts[2]}` in LABELS) return { path: parts, min: 0, max: /euro/i.test(parts[2]!) ? 100_000 : MAX };
  return null;
}

/** Keeps one value (or forgets it with null). Answers what is wrong, or null. */
export async function changeFairUse(store: AccountsStore, path: unknown, value: unknown, now: string): Promise<string | null> {
  const bound = boundOf(path);
  if (!bound) return 'not a fair-use value';
  if (value !== null && !(typeof value === 'number' && Number.isFinite(value) && value >= bound.min && value <= bound.max)) return `must be a number from ${bound.min} to ${bound.max}`;
  let doc: Record<string, unknown> = {};
  try { const text = (await store.settings.all()).find(r => r.key === DB_KEY)?.value; if (text) doc = JSON.parse(text) as Record<string, unknown>; } catch { doc = {}; }
  // Walk to the leaf, making the objects on the way, and set or remove it; empty objects left behind are dropped.
  const chain: Array<[Record<string, unknown>, string]> = [];
  let node = doc;
  for (const k of bound.path.slice(0, -1)) {
    if (!node[k] || typeof node[k] !== 'object') node[k] = {};
    chain.push([node, k]);
    node = node[k] as Record<string, unknown>;
  }
  const leaf = bound.path[bound.path.length - 1]!;
  if (value === null) delete node[leaf]; else node[leaf] = value;
  for (const [parent, k] of chain.reverse()) if (Object.keys(parent[k] as object).length === 0) delete parent[k];
  if (Object.keys(doc).length === 0) await store.settings.clear(DB_KEY); else await store.settings.set(DB_KEY, JSON.stringify(doc), now);
  forgetFairUseOverrides();
  await syncFairUse(store);
  return null;
}

/**
 * A model's own price, in euros for a million tokens in and out (`prices.models.<model>` of the same setting): both together, since one without the other is not used. `null` forgets it, and
 * the default pair applies again. Answers what is wrong, or null.
 */
export async function changeModelPrice(store: AccountsStore, model: unknown, price: { input: unknown; output: unknown } | null, now: string): Promise<string | null> {
  if (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,99}$/.test(model)) return 'not a model id';
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000;
  if (price !== null && !(ok(price.input) && ok(price.output))) return 'a price is a number of euros from 0 to 1000';
  let doc: Record<string, unknown> = {};
  try { const text = (await store.settings.all()).find(r => r.key === DB_KEY)?.value; if (text) doc = JSON.parse(text) as Record<string, unknown>; } catch { doc = {}; }
  const prices = (doc.prices && typeof doc.prices === 'object' ? doc.prices : {}) as Record<string, unknown>;
  const models = (prices.models && typeof prices.models === 'object' ? prices.models : {}) as Record<string, unknown>;
  if (price === null) delete models[model]; else models[model] = { inputPerMillionEur: price.input, outputPerMillionEur: price.output };
  if (Object.keys(models).length > 0) prices.models = models; else delete prices.models;
  if (Object.keys(prices).length > 0) doc.prices = prices; else delete doc.prices;
  if (Object.keys(doc).length === 0) await store.settings.clear(DB_KEY); else await store.settings.set(DB_KEY, JSON.stringify(doc), now);
  forgetFairUseOverrides();
  await syncFairUse(store);
  return null;
}
