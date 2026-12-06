import type { PlanState } from '../store/types.js';

/** What says which plan an account has: Spine's copy of it (`store/types/plans.ts`), or any record with these fields. */
type Held = Pick<PlanState, 'plan' | 'status' | 'current_period_end'>;

/**
 * What each plan includes, and the one function that says what an account has now. Pure: the relay, the routes and the account page all
 * ask it, so a limit is written once. Prices are Stripe's: the operator creates them there and names their ids in the environment.
 *
 * **No amount is written here**: what a plan costs is what Stripe says about the price the operator named in the environment (`server/src/billing/catalog.ts`).
 *
 * With billing off (`SPINE_BILLING`, the default, and every self-hosted instance) nothing here applies: `entitlementsOf` is not asked.
 */
export type PlanId = 'trial' | 'free' | 'essential' | 'premium' | 'family';
/** What a subscription can be for. */
export type PaidPlan = 'essential' | 'premium' | 'family';

/** A page of AI processing is 1000, so a call can cost a part of one and the totals stay whole numbers. */
export const PAGE = 1000;
export const TRIAL_MONTHS = 3;
/** The first this many paying accounts keep the founding price for as long as they stay subscribed. */
export const FOUNDING_LIMIT = 500;
/** A payment that failed leaves the account its plan this long (Stripe retries and reminds meanwhile). */
export const PAST_DUE_GRACE_DAYS = 7;
/** An account that left a family (or was removed) cannot take a seat in another for this long, so seats cannot be passed around; coming back to the same family is allowed. */
export const SEAT_COOLDOWN_DAYS = 30;
/** How long an invitation to a seat can be accepted. */
export const SEAT_INVITE_DAYS = 7;
/** Invitations that may wait at once. */
export const SEAT_INVITES_WAITING = 10;

/**
 * What the AI does is counted in meters a person can read, each an exact count of its own: **pages** read (`pages`: the pages of the documents
 * and images the model reads to make records, and nothing else), **messages** of chat (`messages`: a question is one, whatever number of steps the
 * assistant takes), **translated pages** (`translated`: the pages of a document translated into a language, once, a share link's too) and the
 * one-off pages for reading an archive (`import`). The model also makes smaller calls around them (the start and end of a document, stamps,
 * summaries, links, embeddings); they are not pages and are not counted as pages.
 *
 * **Only adding is limited**: the pages read (what puts a document in the archive), the archive import and the storage. Using what is in the archive is
 * not: a person who has added a document can ask about it and have it translated, for themselves or for a doctor abroad, as often as they need,
 * so `messages` and `translated` are counted (the account page shows them) and have no allowance. Behind them are hidden fair-use ceilings, high
 * enough that no use of an archive meets them and low enough that an abuse of an account, or an app that does not tell the truth about what it
 * sends, cannot make a plan pay for more than a bounded amount; they are not here, and not in what a browser is sent: the server holds them in its
 * configuration (`server/src/plans/fair-use.ts`): one ceiling for each account in a month, in euros of what the model cost, as the provider counted it.
 */
export type Count = 'pages' | 'messages' | 'translated' | 'import';
export type Meter = Count;
/** What a person sees counted, in this order. */
export const COUNTS: readonly Count[] = ['pages', 'messages', 'translated', 'import'];
export type Allowances = Record<Meter, number>;
/** No allowance: the meter only counts. */
export const UNLIMITED = Number.POSITIVE_INFINITY;

export interface Entitlements {
  plan: PlanId;
  /** AI processing allowed in the period, for each meter. On a plan with seats this is the plan's, for every account that shares it. */
  allowance: Allowances;
  /** On a plan with seats: what one account of it may use of each meter, so that one cannot take the whole pool. Null: the allowance is the account's own. */
  memberCap: Allowances | null;
  /** `trial`: reading once, for the whole trial; `month`: a calendar month (UTC). Chat and translation are always by the month. */
  aiPeriod: 'trial' | 'month';
  /** How many months of the page allowance can be kept: what a month does not use carries into the next, up to this many months' worth (`plans/carry.ts`). One: nothing carries. */
  carryMonths: number;
  /** Bytes of sealed objects an account may keep (on a plan with seats, all its accounts together), or null for the instance's own ceiling (`vaultLimits`); never above that ceiling. */
  vaultBytes: number | null;
  /** Share links live at once (on a plan with seats, all its accounts together), or null for the instance's own ceiling (`sharedLimits`). Only the free plan limits it. */
  liveShares: number | null;
  /**
   * Times a month the share links of the account are opened (one is one fetch of a link's sealed copy), and bytes a month those links send to their
   * readers. Only the free plan limits them: on a paid plan a link is for whoever needs to read it, a doctor abroad included, and these are only
   * counted, behind a hidden ceiling the server holds. Past a limit the links stay live and open again at the next month;
   * an emergency card is never counted or stopped.
   */
  linkViews: number;
  linkBytes: number;
  /** Pages a person may keep, in all their documents (hidden ones too), or null for no limit. Counted by the app, not the server, which cannot see into sealed records (`plan-limits.ts`). */
  keptPages: number | null;
  /** Translating documents, for the owner and for a share's recipient. */
  translation: boolean;
  /** Translating the titles and summaries a list shows (a short call, not counted as translated pages): Essential has it without `translation`. */
  titles: boolean;
  /** Asking questions of the records (the assistant), and a share's chat. */
  chat: boolean;
  /** Looking for connections between documents. */
  linking: boolean;
  /** Related documents by meaning (embeddings). */
  related: boolean;
  /** Downloading a chosen set of documents as one PDF for an insurer or a doctor who wants files (a device-side export, so the page holds to it; nothing it costs the server). */
  filesExport: boolean;
  /** A share link that waits for the owner to approve a visitor. */
  approvalMode: boolean;
  /**
   * People (profiles) whose records are kept apart: one's own, a child's, a parent's. On a plan with seats this is the plan's total across
   * every account that holds a seat, each account's own profile included.
   */
  profiles: number;
  /** Accounts that may share the plan, the one that pays included (a seat is an account, never a profile). */
  seats: number;
  /** Letting another account into a profile (a co-guardian, a parent's records). */
  delegation: boolean;
}

const GB = 1024 ** 3;

/**
 * The one-off allowance for reading an archive (`import`): extra pages of reading, once for the life of the account (not by the month), used
 * when the person says they are importing (the Upload page).
 */
export const IMPORT_PAGES = 250;
/** A paid plan keeps what a month does not use for this many months' worth of its allowance: a person who adds nothing for two months can add three months' worth in the third. */
export const CARRY_MONTHS = 3;

/**
 * Allowances from what a plan limits: the pages and the import, and, on the trial only, the questions and the translated pages, which are visible totals for
 * the whole trial (`uses`: true is no allowance, a number is the total). Using what was added has no allowance on a paid plan that includes it (the free plan
 * does not include it).
 */
const allowances = (c: { pages: number; import: number }, uses: boolean | { messages: number; translated: number }): Allowances => ({
  pages: c.pages, import: c.import,
  messages: uses === true ? UNLIMITED : uses === false ? 0 : uses.messages,
  translated: uses === true ? UNLIMITED : uses === false ? 0 : uses.translated,
});
/** The Premium plan's allowances: also what one account of a plan with seats may add of the plan's (use is the plan's, not the account's). */
const PREMIUM_ALLOWANCE = allowances({ pages: 30, import: IMPORT_PAGES }, true);
const FAMILY_ACCOUNT: Allowances = PREMIUM_ALLOWANCE;
/** Essential's one-off import: a history of about 150 pages. */
export const ESSENTIAL_IMPORT_PAGES = 150;
/** What the trial gives, in all, for the three months: shown from the first day, and the offer made at a limit (`docs/billing.md`). */
export const TRIAL_TOTALS = { pages: 100, messages: 50, translated: 30 } as const;

/**
 * The limits of each plan: "fair use" on the pricing page and in the plan's words. Raising one later is a gift; lowering one is not.
 */
export const PLANS: Record<PlanId, Omit<Entitlements, 'plan'>> = {
  // The trial has Premium's features, with visible totals for the whole trial: pages (the import is part of them), questions and translated pages.
  trial: { allowance: allowances({ pages: TRIAL_TOTALS.pages, import: 0 }, { messages: TRIAL_TOTALS.messages, translated: TRIAL_TOTALS.translated }), memberCap: null, aiPeriod: 'trial', carryMonths: 1, vaultBytes: 5 * GB, liveShares: null, linkViews: UNLIMITED, linkBytes: UNLIMITED, translation: true, titles: true, chat: true, linking: true, related: true, filesExport: true, approvalMode: true, profiles: 6, keptPages: null, seats: 1, delegation: true },
  // The free plan keeps and shows up to fifty pages, and reads three a month, which carry for three months (nine at most).
  free: { allowance: allowances({ pages: 3, import: 0 }, false), memberCap: null, aiPeriod: 'month', carryMonths: CARRY_MONTHS, vaultBytes: GB, liveShares: 1, linkViews: 20, linkBytes: 250 * 1024 ** 2, translation: false, titles: false, chat: false, linking: false, related: false, filesExport: false, approvalMode: false, profiles: 1, keptPages: 50, seats: 1, delegation: false },
  // Essential is for a history that has outgrown fifty pages and for asking questions: ten pages a month and an import of 150; its lists are shown in the reader’s language (`titles`), a whole document is not translated.
  essential: { allowance: allowances({ pages: 10, import: ESSENTIAL_IMPORT_PAGES }, true), memberCap: null, aiPeriod: 'month', carryMonths: CARRY_MONTHS, vaultBytes: 2 * GB, liveShares: null, linkViews: UNLIMITED, linkBytes: UNLIMITED, translation: false, titles: true, chat: true, linking: true, related: true, filesExport: false, approvalMode: true, profiles: 1, keptPages: null, seats: 1, delegation: false },
  premium: { allowance: PREMIUM_ALLOWANCE, memberCap: null, aiPeriod: 'month', carryMonths: CARRY_MONTHS, vaultBytes: 5 * GB, liveShares: null, linkViews: UNLIMITED, linkBytes: UNLIMITED, translation: true, titles: true, chat: true, linking: true, related: true, filesExport: true, approvalMode: true, profiles: 1, keptPages: null, seats: 1, delegation: false },
  // Premium for up to six people, who may be children and may have accounts of their own: six accounts at most (the seats), six people in
  // all (each account's own included), and one pool for the lot (twice Premium's pages and 25 GB of storage, shared), with each account
  // held to Premium's pages. A larger plan would be another entry here.
  family: { allowance: allowances({ pages: 60, import: 2 * IMPORT_PAGES }, true), memberCap: FAMILY_ACCOUNT, aiPeriod: 'month', carryMonths: CARRY_MONTHS, vaultBytes: 25 * GB, liveShares: null, linkViews: UNLIMITED, linkBytes: UNLIMITED, translation: true, titles: true, chat: true, linking: true, related: true, filesExport: true, approvalMode: true, profiles: 6, keptPages: null, seats: 6, delegation: true },
};

const addMonths = (iso: string, months: number): Date => {
  const d = new Date(iso);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
};

/** The day an account's trial is counted from: the day it was made, or the day it was approved where it had to wait for that (the wait is not the person's). */
const trialStart = (account: { created_at: string; approved_at?: string | null }): string =>
  account.approved_at && account.approved_at > account.created_at ? account.approved_at : account.created_at;

export const trialEnd = (account: { created_at: string; approved_at?: string | null }): string => addMonths(trialStart(account), TRIAL_MONTHS).toISOString();

/** Whether a subscription gives the paid plan at `now`: running (an end set for a date ahead included), late within the grace, or paused but paid up to a date still ahead. Cancelled at once gives nothing. */
export function subscriptionEntitles(sub: Pick<PlanState, 'status' | 'current_period_end'> | null, now: Date): boolean {
  if (!sub) return false;
  const end = sub.current_period_end ? Date.parse(sub.current_period_end) : null;
  if (sub.status === 'active' || sub.status === 'trialing') return end === null || end + 24 * 3600e3 > now.getTime();
  if (sub.status === 'past_due') return end === null || end + PAST_DUE_GRACE_DAYS * 24 * 3600e3 > now.getTime();
  // Cancelled at once (a withdrawal, a refund, the provider's own end after payments that failed): nothing more is given. An end set for a date is still
  // `active` until the date comes, and keeps what was paid for.
  if (sub.status === 'canceled') return false;
  // Paused keeps what was paid for, and nothing past it.
  return end !== null && end > now.getTime();
}

/** Whether the provider may still charge for the subscription, though it may give nothing now: a late payment is tried again after the grace has passed (SECURITY.md S-133). */
export const subscriptionOpen = (sub: Held | null, now: Date): boolean => subscriptionEntitles(sub, now) || sub?.status === 'past_due';

export function planOf(account: { created_at: string; approved_at?: string | null }, sub: Held | null, now: Date): PlanId {
  if (sub && subscriptionEntitles(sub, now)) return sub.plan;
  return now.getTime() < Date.parse(trialEnd(account)) ? 'trial' : 'free';
}

export function entitlementsOf(account: { created_at: string; approved_at?: string | null }, sub: Held | null, now: Date): Entitlements {
  const plan = planOf(account, sub, now);
  return { plan, ...PLANS[plan] };
}

/** The paid plans from the least to the most: a change up this list, made now, is an upgrade. */
const PAID_ORDER: readonly PaidPlan[] = ['essential', 'premium', 'family'];
const rank = (plan: PlanId): number => PAID_ORDER.indexOf(plan as PaidPlan);

/**
 * What a person asked for that their plan does not give, as the screens name it when they offer a plan that does: another person's records,
 * another live share link, approving visitors, keeping more pages, translating, asking questions, exporting with the files, letting someone into
 * a profile, more accounts on the plan, more reading.
 */
export type Need = 'people' | 'shares' | 'approval' | 'pages' | 'translation' | 'chat' | 'files_export' | 'delegation' | 'seats' | 'reading';

const GIVES: Record<Need, (e: Omit<Entitlements, 'plan'>, current: Omit<Entitlements, 'plan'>) => boolean> = {
  people: (e, c) => e.profiles > c.profiles,
  shares: e => e.liveShares === null,
  approval: e => e.approvalMode,
  pages: e => e.keptPages === null,
  translation: e => e.translation,
  chat: e => e.chat,
  files_export: e => e.filesExport,
  delegation: e => e.delegation,
  seats: (e, c) => e.seats > c.seats,
  // A trial's pages are one total that does not start again; every paid plan gives pages each month, so any of them is more.
  reading: (e, c) => c.aiPeriod === 'trial' || e.allowance.pages > c.allowance.pages,
};

/**
 * The least plan above `current` that gives what was asked for, or null where none does (the top plan, or a need no plan meets). Worked out from `PLANS`,
 * so the plan a screen offers is the one whose limits the server holds to.
 */
export function planFor(need: Need, current: PlanId): PaidPlan | null {
  const now = PLANS[current];
  return PAID_ORDER.find(p => rank(p) > rank(current) && GIVES[need](PLANS[p], now)) ?? null;
}

/**
 * Whether a subscription to `from` every `fromInterval` may become `to` every `toInterval` now, paid for at once with what is left of the period
 * counted: a higher plan on the same interval, or the yearly price of the same or a higher plan from the monthly. Moving down, or from yearly to
 * monthly, is not this: it would pay back what was paid, and is done at renewal from the provider's page.
 */
export function isUpgrade(from: PaidPlan, fromInterval: 'month' | 'year', to: PaidPlan, toInterval: 'month' | 'year'): boolean {
  if (rank(to) < rank(from)) return false;
  if (fromInterval === 'year' && toInterval === 'month') return false;
  return rank(to) > rank(from) || (fromInterval === 'month' && toInterval === 'year');
}

/** The key reading is counted under: the whole trial, or the calendar month. */
export const usagePeriod = (e: Pick<Entitlements, 'aiPeriod'>, now: Date): string => (e.aiPeriod === 'trial' ? 'trial' : now.toISOString().slice(0, 7));

/** The key a month's link views or bytes are counted under (`ai_usage.period`); on a plan with seats the pool's, under the account that pays. */
export const linkKey = (what: 'views' | 'egress', now: Date, pool = false): string => `${pool ? 'pool:' : ''}${now.toISOString().slice(0, 7)}:${what}`;

/**
 * The key a meter is counted under (`ai_usage.period`): the pages, questions and translated pages are by the plan's period (the month, or the trial as one total each:
 * `trial:pages`, `trial:messages`, `trial:translated`), and the import allowance is once (`once:import`, no month, so nothing forgets it). A plan's pool is the same key with
 * `pool:` before it, under the account that pays.
 */
export const meterKey = (meter: Meter, e: Pick<Entitlements, 'aiPeriod'>, now: Date, pool = false): string => {
  const key = meter === 'import' ? 'once:import' : `${usagePeriod(e, now)}:${meter}`;
  return pool ? `pool:${key}` : key;
};

/** The tasks a relay runs, and the plan feature each needs (none: it is AI processing, which the allowance bounds). */
export type RelayTask = 'continuation' | 'extraction' | 'page' | 'pageThinking' | 'stamps' | 'translation' | 'titles' | 'linking' | 'grouping' | 'summary' | 'chat' | 'agent' | 'help' | 'desk' | 'embed';

export const TASK_FEATURE: Record<RelayTask, 'translation' | 'titles' | 'chat' | 'linking' | 'related' | null> = {
  continuation: null, extraction: null, page: null, pageThinking: null, stamps: null, grouping: null, summary: null,
  translation: 'translation', titles: 'titles', chat: 'chat', agent: 'chat', linking: 'linking', embed: 'related',
  // Help with using Spine is on every plan (D19), behind a hidden ceiling of its own; the desk's calls are for the people who hold the support key.
  help: null, desk: null,
};

/**
 * What a call is, to the counts a person sees: pages for a call that reads them (a page of a scan is one, a document's text is as many as it
 * has pages, said by the device and otherwise guessed from its size), translated pages for one that translates, and nothing for the rest.
 */
export const BYTES_PER_PAGE = { extraction: 3000, translation: 2048 } as const;
