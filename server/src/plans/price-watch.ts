import type { AccountsStore } from 'spine-core/store/types.js';
import { createHash } from 'node:crypto';
import { alertOperator } from '../billing/invoicing/alert.js';
import { askRelay } from '../relay/ask.js';
import { isProvider, storedModels } from '../relay/ai-models.js';
import { fairUseView, pricesOf, syncFairUse } from './fair-use.js';
import { eurPerUsd, excerptFor, fetchPrices, mentions, proposalsFor, type FetchedAll, type Proposal } from './price-fetch.js';

/**
 * What the prices of the models in use are on the providers' pages, read now and then (once a day, with the hourly work, and "Fetch now" on the admin page), kept as **proposals** under one setting (`ai.price_fetch`).
 * Nothing is applied here: an administrator applies a proposal (`routes/admin-ai.ts`), and the operator is told by mail once when a page names a price that differs from the one in use.
 */
export const FETCH_KEY = 'ai.price_fetch';
const ALERTED_KEY = 'ai.price_alerted';
/** A page's price is taken as different from the one in use when it is off by more than this share. */
const DIFFERENT = 0.005;

export interface PriceFetch { at: string; proposals: Proposal[]; problems: string[] }

/** The models whose prices matter: the one chosen for each provider, and the one the relay runs now. */
export async function modelsInUse(store: AccountsStore): Promise<Array<{ provider: string; model: string }>> {
  const out = new Map<string, { provider: string; model: string }>();
  for (const [provider, model] of Object.entries(await storedModels(store))) out.set(`${provider}|${model}`, { provider, model });
  const running = await askRelay(null);
  if (running && typeof running.provider === 'string' && typeof running.model === 'string' && isProvider(running.provider)) {
    for (const model of [running.model, typeof running.environment_model === 'string' ? running.environment_model : null]) if (model) out.set(`${running.provider}|${model}`, { provider: running.provider, model });
  }
  return [...out.values()];
}

export async function lastFetch(store: Pick<AccountsStore, 'settings'>): Promise<PriceFetch | null> {
  const text = (await store.settings.all()).find(r => r.key === FETCH_KEY)?.value;
  try { return text ? (JSON.parse(text) as PriceFetch) : null; } catch { return null; }
}

/** Reads the pages and keeps what they say for the models in use. */
export async function refreshPrices(store: AccountsStore, now: Date = new Date(), fetcher: typeof fetch = fetch): Promise<PriceFetch> {
  const today = now.toISOString().slice(0, 10);
  const { prices, problems, pages } = await fetchPrices(today, fetcher);
  const rate = await eurPerUsd(undefined, now.getTime());
  if (rate === null) problems.push('the National Bank’s rates could not be read, so the dollar prices could not be turned into euros');
  const wanted = await modelsInUse(store);
  const proposals = rate === null ? [] : proposalsFor(wanted, prices, rate);
  // A model the parser found no price for, on a page that was read: the relay's model reads the part of the page that names it, and a price is kept only where the page says it there.
  if (rate !== null) proposals.push(...(await readByModel(wanted.filter(w => !proposals.some(p => p.model === w.model)), pages, rate, today, problems)));
  for (const w of wanted) if (rate !== null && !proposals.some(p => p.model === w.model)) problems.push(`${w.model}: no price for it was found on the ${w.provider === 'vertex' ? 'Google' : 'Anthropic'} page`);
  const result: PriceFetch = { at: now.toISOString(), proposals, problems };
  await store.settings.set(FETCH_KEY, JSON.stringify(result), result.at);
  return result;
}

/**
 * The prices of `missing` models as the relay's model reads them from the part of each provider's page that names them (`relay/price-reader.ts`). A price is proposed only where
 * both its numbers are on the page next to the model's name (`mentions`): a number the model made up, or took from another row, is said and dropped.
 */
async function readByModel(missing: Array<{ provider: string; model: string }>, pages: FetchedAll['pages'], rate: number, today: string, problems: string[]): Promise<Proposal[]> {
  const out: Proposal[] = [];
  for (const provider of ['vertex', 'anthropic'] as const) {
    const lines = pages[provider];
    const models = missing.filter(m => m.provider === provider).map(m => m.model);
    if (!lines || models.length === 0) continue;
    const excerpts = new Map(models.map(m => [m, excerptFor(lines, m)] as const).filter(([, e]) => e.length > 0));
    if (excerpts.size === 0) continue;
    const answered = await askRelay({ prices: { provider, models: [...excerpts.keys()], excerpt: [...excerpts.values()].join('\n===\n').slice(0, 24_000), today } });
    const read = Array.isArray(answered?.prices) ? (answered!.prices as Array<{ model?: unknown; inputUsd?: unknown; outputUsd?: unknown }>) : [];
    for (const p of read) {
      const excerpt = typeof p.model === 'string' ? excerpts.get(p.model) : undefined;
      if (!excerpt || typeof p.inputUsd !== 'number' || typeof p.outputUsd !== 'number') continue;
      if (!mentions(excerpt, p.inputUsd) || !mentions(excerpt, p.outputUsd)) {
        problems.push(`${p.model}: the model read ${p.inputUsd} / ${p.outputUsd} dollars, which the page does not say next to the model; nothing is proposed`);
        continue;
      }
      const round = (n: number) => Math.round(n * 10_000) / 10_000;
      out.push({ model: p.model as string, provider, name: p.model as string, inputUsd: p.inputUsd, outputUsd: p.outputUsd, inputPerMillionEur: round(p.inputUsd * rate), outputPerMillionEur: round(p.outputUsd * rate), rate: round(rate), source: 'model' });
    }
  }
  return out;
}

/** What the estimate uses for a model now, and whether that is the model's own price. */
export function priceInUse(model: string): { input: number; output: number; own: boolean } {
  const view = fairUseView().effective.prices;
  const p = pricesOf(model);
  return { input: p.inputPerMillionEur, output: p.outputPerMillionEur, own: model in view.models };
}

/** The proposals whose price is not the one in use. */
export function differing(proposals: Proposal[]): Proposal[] {
  return proposals.filter(p => {
    const now = priceInUse(p.model);
    const off = (a: number, b: number) => Math.abs(a - b) > DIFFERENT * Math.max(a, b, 0.0001);
    return off(p.inputPerMillionEur, now.input) || off(p.outputPerMillionEur, now.output);
  });
}

/** The pass (`watchPricesDaily` runs it once a day): read the pages, and tell the operator once of a set of differences. */
export async function watchPrices(store: AccountsStore, now: Date = new Date(), fetcher: typeof fetch = fetch): Promise<number> {
  await syncFairUse(store);
  const result = await refreshPrices(store, now, fetcher);
  const changed = differing(result.proposals);
  if (changed.length === 0) return 0;
  const signature = createHash('sha256').update(JSON.stringify(changed.map(p => [p.model, p.inputPerMillionEur, p.outputPerMillionEur]))).digest('hex');
  if ((await store.settings.all()).find(r => r.key === ALERTED_KEY)?.value === signature) return 0;
  await store.settings.set(ALERTED_KEY, signature, now.toISOString());
  await alertOperator('model prices differ from the providers’ price pages', [
    ...changed.map(p => `${p.model}: the page says ${p.inputUsd} / ${p.outputUsd} dollars per million tokens (in / out), which is ${p.inputPerMillionEur} / ${p.outputPerMillionEur} euros; the estimate uses ${priceInUse(p.model).input} / ${priceInUse(p.model).output}.`),
    'Nothing was changed: review them under AI on the admin page and apply the ones you want. The euro ceilings are counted from these prices.',
  ]);
  return 1;
}

/**
 * The pass as the hourly work runs it: once a day. The providers' pages change rarely, and an hourly download of them is traffic nobody needs; a day on which
 * the pages were already read (by this pass or by "Fetch now") reads nothing more.
 */
export async function watchPricesDaily(store: AccountsStore, now: Date = new Date(), fetcher: typeof fetch = fetch): Promise<number> {
  const last = await lastFetch(store);
  if (last?.at && last.at.slice(0, 10) === now.toISOString().slice(0, 10)) return 0;
  return watchPrices(store, now, fetcher);
}
