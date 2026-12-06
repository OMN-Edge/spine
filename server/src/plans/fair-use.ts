import fs from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from 'spine-core/config.js';
import { logger } from 'spine-core/logger.js';
import type { PlanId } from 'spine-core/billing/plans.js';
import type { AccountsStore } from 'spine-core/store/types.js';
import { reasonOf } from '../failure.js';

/**
 * The hidden fair-use ceilings (SECURITY.md **M-45**): what no use of an archive reaches and an abuse of an account does, so that one hostile account
 * costs a bounded amount. They are never shown (not in a response, a screen, an error or the pricing page) and are not in what a browser is
 * sent: they live here, on the server, and the operator changes them in a file without a release (`SPINE_FAIR_USE_FILE`, default `fair-use.json` in
 * the data directory), which is read again within half a minute. A plan the file does not name, or a value it gets wrong, keeps the built-in one.
 *
 * `monthly` is the burst guard, from the first day of the calendar month; `yearly` is the sustained one, over a window of twelve months (the billing year
 * of an annual subscription, the last twelve months otherwise) and counts questions, translated pages and the bytes links send. Link opens are monthly only.
 * On a plan with seats the numbers are the plan's, for the household.
 */
export interface MonthlyCeilings {
  /**
   * What an account's AI use may cost in a month, in euros, as the provider counted it (`plans/cost.ts`), before its pages: the part of the one ceiling on reading, questions
   * and translation together that is for what pages do not count (questions, translation, sorting). The ceiling is this and `euroPerPage` for each page (`plans/ceiling.ts`).
   */
  baseEuros: number;
  /** What the ceiling adds for each page the account may read in the month (read, or still open to it): twice what a page was measured to cost (2026-11-30, near 4.6 cents). */
  euroPerPage: number;
  /** Times a month the links are opened. */
  linkViews: number;
  /** Bytes a month the links and the owner's own downloads send. */
  linkBytes: number;
  /** What help with using Spine may cost an account in a month, in euros: a ceiling of its own, so asking for help never stops a document being read (D22). */
  helpEuros: number;
}
export interface YearlyCeilings { messages: number; translatedPages: number; linkBytes: number }
export interface FairUse { monthly: MonthlyCeilings; yearly: YearlyCeilings }
/** What the operator is told about, and at what: an account's AI cost in a month, and how near it is to a ceiling. */
export interface Watch { aiEurosPerMonth: number; fractionOfCeiling: number }
/** What a million tokens cost, in euros, going in and coming out (a model's thinking is output). */
export interface Price { inputPerMillionEur: number; outputPerMillionEur: number }
/** `models` is a price for each model that is not the default one, by the name the model is asked for by (`gemini-3.5-flash`): the provider's price list changes, and this is where it is kept up to date. */
export interface Prices extends Price { models: Record<string, Price> }

const GB = 1024 ** 3;
/** Measured on 3.5 Flash (2026-11-30): a page read near 4.6 cents, a question near 10 on an archive of sixty pages, a translated page under one, sorting sixty pages near 2 €. */
const PER_PAGE = 0.1;
const PREMIUM: FairUse = {
  monthly: { baseEuros: 12, euroPerPage: PER_PAGE, linkViews: 5000, linkBytes: 50 * GB, helpEuros: 2 },
  yearly: { messages: 2400, translatedPages: 3000, linkBytes: 100 * GB },
};
/** A household: twice of everything but what a page is given, which is the same page. */
const twice = (f: FairUse): FairUse => ({
  monthly: { baseEuros: f.monthly.baseEuros * 2, euroPerPage: f.monthly.euroPerPage, linkViews: f.monthly.linkViews * 2, linkBytes: f.monthly.linkBytes * 2, helpEuros: f.monthly.helpEuros * 2 },
  yearly: { messages: f.yearly.messages * 2, translatedPages: f.yearly.translatedPages * 2, linkBytes: f.yearly.linkBytes * 2 },
});
/** No ceiling: the trial's questions and translated pages have totals the person sees, which stop first. */
export const NONE = 1e9;
export const DEFAULTS: Record<PlanId, FairUse> = {
  // The free plan has no questions and no translation, and its links are limited by the plan itself: only its reading costs anything, which its pages pay for. Help with
  // using Spine has a euro of its own, some hundred answers.
  free: { monthly: { baseEuros: 0.5, euroPerPage: PER_PAGE, linkViews: 0, linkBytes: 0, helpEuros: 1 }, yearly: { messages: 0, translatedPages: 0, linkBytes: 0 } },
  // The trial counts questions and translated pages in visible totals, so it has no yearly ceiling for them; its base holds its fifty questions (near five euros),
  // its thirty translated pages and a sorting of what it read, and its hundred pages add ten.
  trial: { monthly: { ...PREMIUM.monthly, baseEuros: 8 }, yearly: { ...PREMIUM.yearly, messages: NONE, translatedPages: NONE } },
  // Essential asks questions but does not translate: no translated pages, and a smaller base.
  essential: { monthly: { ...PREMIUM.monthly, baseEuros: 8 }, yearly: { ...PREMIUM.yearly, translatedPages: 0 } },
  premium: PREMIUM,
  family: twice(PREMIUM),
};
export const DEFAULT_WATCH: Watch = { aiEurosPerMonth: 15, fractionOfCeiling: 0.8 };
/** 3.5 Flash's, the relay's model: 1.65 and 9.90 dollars (Google's page, 2026-11-30) in euros. A model of its own price is set on the admin page. */
export const DEFAULT_PRICES: Prices = { inputPerMillionEur: 1.51, outputPerMillionEur: 9.03, models: {} };

export interface Loaded { fairUse: Record<PlanId, FairUse>; watch: Watch; prices: Prices }
let loaded: { at: number; mtime: number; value: Loaded } | null = null;
let checked = 0;

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * What the operator set on the admin page, kept in the database under one setting (`fair_use`, the same shape as the file) so it works where there is no
 * disk to put a file on (Cloud Run) and is the same for every instance. It is the last word: built-in values, then the file, then this. Read again at most
 * every half minute by whoever is about to apply a ceiling (`syncFairUse`, called by the relay's gate, the link routes and the report).
 */
export const DB_KEY = 'fair_use';
let overrides: unknown = null;
let overridesText = '';
let overridesAt = 0;
export async function syncFairUse(store: AccountsStore, now: number = Date.now()): Promise<void> {
  if (overridesAt && now - overridesAt < 30_000) return;
  overridesAt = now;
  const text = (await store.settings.all()).find(r => r.key === DB_KEY)?.value ?? '';
  if (text === overridesText) return;
  overridesText = text;
  try { overrides = text ? JSON.parse(text) : null; } catch { overrides = null; logger.warn('the fair-use settings of the admin page could not be read; the file and the built-in ceilings are used'); }
  loaded = null; checked = 0;
}
/** After a change from the admin page: this instance reads the database again at once (the others within half a minute). */
export const forgetFairUseOverrides = (): void => { overridesAt = 0; };

/** The file the operator writes, if there is one. */
export function fairUseFile(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.SPINE_FAIR_USE_FILE) return env.SPINE_FAIR_USE_FILE;
  try { return path.join(resolveDataDir(), 'fair-use.json'); } catch { return null; }
}

export function merge(base: Loaded, file: unknown): Loaded {
  const out: Loaded = JSON.parse(JSON.stringify(base));
  const raw = (file && typeof file === 'object' ? file : {}) as Record<string, unknown>;
  const fill = <T extends object>(into: T, from: unknown, where: string) => {
    if (!from || typeof from !== 'object') return;
    for (const [k, v] of Object.entries(from as Record<string, unknown>)) {
      if (k in into && positive(v)) (into as Record<string, number>)[k] = v;
      else logger.warn('a fair-use setting is not used', { setting: `${where}.${k}` });
    }
  };
  for (const plan of Object.keys(out.fairUse) as PlanId[]) {
    const p = raw[plan] as { monthly?: unknown; yearly?: unknown } | undefined;
    if (!p) continue;
    fill(out.fairUse[plan].monthly, p.monthly, `${plan}.monthly`);
    fill(out.fairUse[plan].yearly, p.yearly, `${plan}.yearly`);
  }
  fill(out.watch, raw.watch, 'watch');
  const prices = (raw.prices && typeof raw.prices === 'object' ? raw.prices : {}) as Record<string, unknown>;
  const { models, ...pair } = prices;
  fill(out.prices, pair, 'prices');
  if (models && typeof models === 'object') {
    for (const [name, v] of Object.entries(models as Record<string, unknown>)) {
      const p = v as Partial<Price> | null;
      if (p && positive(p.inputPerMillionEur) && positive(p.outputPerMillionEur)) out.prices.models[name] = { inputPerMillionEur: p.inputPerMillionEur, outputPerMillionEur: p.outputPerMillionEur };
      else logger.warn('a model price is not used', { setting: `prices.models.${name}` });
    }
  }
  return out;
}

function current(env: NodeJS.ProcessEnv = process.env): Loaded {
  const every = Number(env.SPINE_FAIR_USE_CHECK_MS ?? 30_000);
  const now = Date.now();
  if (loaded && now - checked < every) return loaded.value;
  checked = now;
  const file = fairUseFile(env);
  let mtime = 0;
  try { mtime = file ? fs.statSync(file).mtimeMs : 0; } catch { mtime = 0; }
  if (loaded && loaded.mtime === mtime) return loaded.value;
  let value: Loaded = { fairUse: DEFAULTS, watch: DEFAULT_WATCH, prices: DEFAULT_PRICES };
  if (file && mtime) {
    try { value = merge(value, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (err) { logger.warn('the fair-use file could not be read; the built-in ceilings are used', { reason: reasonOf(err) }); }
  }
  if (overrides) value = merge(value, overrides);
  loaded = { at: now, mtime, value };
  return value;
}

export const fairUseOf = (plan: PlanId): FairUse => current().fairUse[plan];
export const watchOf = (): Watch => current().watch;
/** What a model costs: its own price where the file names it, else the default pair. */
export const pricesOf = (model?: string | null): Price => { const p = current().prices; return (model ? p.models[model] : undefined) ?? p; };
/** Tests: forget what was read, so the next call reads the file again. */
export function resetFairUse(): void { loaded = null; checked = 0; overrides = null; overridesText = ''; overridesAt = 0; }

/** What applies now (built-in, file and admin page together), and what the admin page itself has set, for the page that edits them. */
export function fairUseView(): { effective: Loaded; set: unknown } { return { effective: current(), set: overrides ?? {} }; }
