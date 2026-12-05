import type { AccountsStore } from 'spine-core/store/types.js';
import { BYTES_PER_PAGE, linkKey, meterKey, TASK_FEATURE, type Count, type Entitlements, type Meter, type RelayTask } from 'spine-core/billing/plans.js';
import { standingOf, type Standing } from './seat.js';
import { fairUseOf, syncFairUse, type FairUse } from './fair-use.js';
import { windowMonths } from './window.js';
import { FAMILY_OF, INSTANCE, costKey, euroKey, helpEuroKey, instanceCostKey, microEuros, poolCostKey, readersEuroKey, tokenKey } from './cost.js';
import { watchAccount } from './watch.js';
import { countersOf, withinLimit, type Counter } from './counters.js';
import { euroCeiling } from './ceiling.js';
import { monthKey, totalKey } from './totals.js';
import { topupLeft, useTopup } from './addons.js';
import { settingOf } from '../operator-settings.js';
import { logFailure } from '../failure.js';

/** What is said when a hidden ceiling stops an action: neutral, and never with a number. */
export const FAIR_USE_MESSAGE = 'This account has reached its fair-use limit, contact support';
export interface Refusal { status: number; error: string; code: 'plan_required' | 'allowance_used' | 'fair_use' | 'help_rests' | 'desk_rests' | 'not_support' }
/** What is said when help's own hidden ceiling is met: it rests until the month turns; the device words it (never a number). */
export const HELP_RESTS_MESSAGE = 'the assistant’s help rests until next month';

const TRIAL_USED: Refusal = { status: 402, error: 'the trial’s total for this is used up', code: 'allowance_used' };

export interface RelayCall {
  /** The random id the device gives every call of one piece of work (a chat question, a document's translation), so it is counted once. */
  work?: string | null;
  /** How many pages the call reads or translates, as the device says; otherwise guessed from the size of the request. */
  pages?: number | null;
  /** Bytes the relay answered with, for the estimate of what the call cost where the provider did not count. */
  outBytes?: number;
  /** The model the call asked for (null: the default one): its price is what the call cost. */
  model?: string | null;
  /** What the provider counted for the call, in tokens. */
  usage?: { inputTokens: number; outputTokens: number };
  /** For a share's pass: the account whose link it is, read before the call ran (`ownerOf`). */
  owner?: string | null;
  /** The call failed after the provider worked on it (an answer cut off, one not in the form asked for, a connection the caller closed): it is charged what it cost, and counts no page, question or translation. */
  failed?: boolean;
  /**
   * The pages the call reads, in an upload: a page is charged to the plan once for an upload, however many times it is read again (a tab ended by a phone and the file started
   * over), and a read someone asks for again names a new key, so it is charged. Without it the call is counted by its size, as it always was.
   */
  reads?: { upload: string; pages: number[] } | null;
}

/**
 * What the relay asks before it runs a task and tells after (`relay.ts`): whether the account's plan includes it and has room left, and what the
 * call cost. The relay sees the request, so the cost is measured, not claimed. Off, the relay has no gate and nothing here runs.
 *
 * **Only adding is limited** (`billing/plans.ts`): the pages read are counted exactly and stop at the plan's allowance (`pages`), then at the extra pages: a
 * yearly plan's one-off import allowance (`import`, given once) and what a top-up or an invitation added; the small calls around reading are not pages and are not counted as pages. **Using is
 * not**: a chat question counts once (`messages`, whatever number of calls it takes) and a document's translation counts its pages once (`translated`), a
 * share link's included, and both are counted and never refused for want of an allowance, except on the trial, whose totals for both are visible and stop the
 * next question or translation once used. Behind the counts are the hidden fair-use ceilings
 * (`plans/fair-use.ts`, in the operator's configuration, never shown): one for each account in a month, in euros of what the model cost as the provider counted it
 * (`plans/cost.ts`), and a yearly one for questions and translated pages, over the twelve months of the billing year or the last twelve. Past one the action is refused,
 * that one only, with a neutral message and no number, and nothing is quietly made worse: the model is the same at every volume.
 *
 * On a plan with seats a call is counted twice, in the plan's pool (under the account that pays) and in the account's own meter, and refused when
 * either is used up: the pool is what the plan has, the account's own is the cap that keeps one account from adding all of it (SECURITY.md **M-52**).
 * What the readers of an account's links cost is held to a monthly ceiling of its own, the plan's base in euros, over all its links: a reader cannot use up what the owner
 * reads with, and an owner's own links are no way around their ceiling (SECURITY.md **S-124**). Only the trial's total of translated pages counts a reader's, as it says.
 *
 * A call is checked before and charged after: one that succeeded adds to the plan's counts and its cost; one that failed after the provider worked on it adds only
 * its cost, to the ceiling in euros, since the provider billed it (S-73). Several in flight at once can each pass the check and overshoot an allowance by a few calls,
 * which is bounded by the relay's cap on calls running at once for a pass (and, for a share or a demo, its daily count).
 */
export interface RelayGate {
  admit(subject: string, task: RelayTask, call?: RelayCall): Promise<Refusal | null>;
  settle(subject: string, task: RelayTask, requestBytes: number, call?: RelayCall): Promise<void>;
  /** The account whose link a share's pass is for; null when there is no such link, or it was ended. */
  ownerOf?(subject: string): Promise<string | null>;
}

/** What a call adds to the pages a person sees: pages read, said by the device or guessed from the size; a page of a scan is one. */
function pagesOf(task: RelayTask, call: RelayCall, requestBytes: number): number {
  if (task === 'page') return 1;
  if (task !== 'extraction' && task !== 'translation') return 0;
  const said = call.pages && Number.isInteger(call.pages) && call.pages > 0 ? call.pages : 0;
  return said || Math.max(1, Math.ceil(requestBytes / BYTES_PER_PAGE[task]));
}

/** The keys of the months a yearly ceiling counts over, for a count a plan keeps in its pool or an account keeps alone. */
const yearKeys = (what: 'messages' | 'translated' | 'egress', standing: Standing, now: Date): string[] =>
  windowMonths(standing.subscription, now).map(month => (what === 'egress' ? linkKey('egress', new Date(`${month}-15T00:00:00Z`), standing.seat !== 'none') : meterKey(what, standing.entitlements, new Date(`${month}-15T00:00:00Z`), !!standing.entitlements.memberCap)));

export function createRelayGate(store: () => AccountsStore, now: () => Date = () => new Date()): RelayGate {
  // A share's recipient has no account; the plan that counts is its owner's, for the features and the readers' own ceiling.
  const linkOwner = (subject: string): Promise<string | null> => store().shared.ownerOf(subject.slice('share:'.length));
  const ownerOf = async (subject: string, call: RelayCall): Promise<{ userId: string; share: boolean } | null> => {
    if (subject.startsWith('demo:')) return null;
    if (subject.startsWith('share:')) {
      const userId = call.owner ?? (await linkOwner(subject));
      return userId ? { userId, share: true } : null;
    }
    return { userId: subject, share: false };
  };

  /** The key a piece of work is remembered under: its id and the hour, so an id a dishonest device reuses is counted again each hour rather than never (the cost ceilings bound what is left). */
  const workKey = (work: string): string => `w:${work}:${now().toISOString().slice(0, 13)}`;
  const hasRoom = async (c: Counter): Promise<boolean> => (await store().usage.aiUsed(c.user, c.key)) < c.limit;
  /** Adds to a meter's counts, and answers how much of it was within each one's limit (the account's first, the pool's second). */
  const add = async (e: Entitlements, meter: Meter, userId: string, holder: string, amount: number): Promise<number[]> => {
    const within: number[] = [];
    for (const c of await countersOf(store(), e, meter, userId, holder, now())) within.push(withinLimit(c.limit, await store().usage.aiAdd(c.user, c.key, amount), amount));
    return within;
  };
  const used = { status: 402, error: 'the plan’s AI processing is used up', code: 'allowance_used' } as const;
  const fairUseRefusal = { status: 402, error: FAIR_USE_MESSAGE, code: 'fair_use' } as const;
  const roomIn = async (e: Entitlements, meter: Meter, userId: string, holder: string): Promise<Refusal | null> => {
    for (const c of await countersOf(store(), e, meter, userId, holder, now())) if (!(await hasRoom(c))) return used;
    return null;
  };
  /** The one hidden ceiling: what the account's AI use cost this month, in euros, and on a plan with seats what the plan's household has cost, each against what its pages allow (`plans/ceiling.ts`). */
  const euroRoom = async (standing: Standing, fair: FairUse, userId: string): Promise<Refusal | null> => {
    const month = now().toISOString().slice(0, 7);
    const ceiling = await euroCeiling(store(), standing, userId, fair, now());
    if ((await store().usage.aiUsed(userId, euroKey(month))) >= ceiling.account) return fairUseRefusal;
    if (ceiling.pool !== null && (await store().usage.aiUsed(standing.holder, poolCostKey(month))) >= ceiling.pool) return fairUseRefusal;
    return null;
  };
  /** A page of an upload is charged once: the key it is remembered under (`ai_seen`, two days, which is longer than a read is stuck or started over). */
  const readKey = (upload: string, page: number): string => `r:${upload}:${page}`;
  /** How many of the pages a call reads are not charged yet (nothing is marked). */
  const unpaid = async (user: string, reads: { upload: string; pages: number[] }): Promise<number> => {
    let n = 0;
    for (const page of reads.pages) if (!(await store().usage.seen(user, readKey(reads.upload, page)))) n++;
    return n;
  };

  /** Whether the one-off import has pages left for this account (a yearly plan's, in the plan's pool and the account's own cap). */
  const importRoom = async (e: Entitlements, userId: string, holder: string): Promise<boolean> => e.allowance.import > 0 && !(await roomIn(e, 'import', userId, holder));

  /** The count a task adds to, when it is one a person sees counted. */
  const countOf = (task: RelayTask): Count | null => (task === 'extraction' || task === 'page' ? 'pages' : task === 'translation' ? 'translated' : task === 'chat' || task === 'agent' ? 'messages' : null);

  const decide = async (subject: string, task: RelayTask, call: RelayCall = {}): Promise<Refusal | null> => {
    const who = await ownerOf(subject, call);
    // A link that is gone runs nothing more, though its pass has a minute or two left.
    if (!who) return subject.startsWith('share:') ? { status: 402, error: 'this link has no plan here', code: 'plan_required' } : null;
    const standing = await standingOf(store(), who.userId, now());
    // An account this store does not hold is refused, never admitted: a relay that reads a database of its own (compose.yaml's, before it is given the server's)
    // would otherwise run every call with no plan, allowance or ceiling (SECURITY.md S-64).
    if (!standing) return { status: 402, error: 'this account has no plan here', code: 'plan_required' };
    const e = standing.entitlements;
    const feature = TASK_FEATURE[task];
    await syncFairUse(store());
    const fair = fairUseOf(e.plan);
    // The desk's calls (a drafted reply, the answerer's question about an account) are for whoever holds the support key, and are the service's cost, not their plan's.
    if (task === 'desk') {
      if (who.share) return { status: 403, error: 'this is for the people who answer support', code: 'not_support' };
      const held = await store().staff.heldBy(who.userId);
      if (!held.some(h => h.sealed || h.boxed)) return { status: 403, error: 'this is for the people who answer support', code: 'not_support' };
      // Held to a ceiling of its own a month, the operator's (S-76): the service pays for it, and no plan or daily count bounds it.
      const spent = await store().usage.aiUsed(who.userId, costKey(FAMILY_OF.desk, now().toISOString().slice(0, 7)));
      const ceiling = (await settingOf(store(), 'ai.desk_person')) ?? 30;
      return spent >= ceiling * 1e6 ? { status: 402, error: 'the desk’s AI has reached this month’s limit for you', code: 'desk_rests' } : null;
    }
    // Help with using Spine is on every plan, held to a hidden ceiling of its own, apart from the one reading draws on (D22): it cannot stop a document being read, nor reading it.
    if (task === 'help') {
      if (who.share) return { status: 403, error: 'this is not part of a share', code: 'plan_required' };
      const spent = await store().usage.aiUsed(who.userId, helpEuroKey(now().toISOString().slice(0, 7)));
      return spent >= fair.monthly.helpEuros * 1e6 ? { status: 402, error: HELP_RESTS_MESSAGE, code: 'help_rests' } : null;
    }
    if (feature && !e[feature]) return { status: 402, error: 'this is not part of the account’s plan', code: 'plan_required' };
    // A share's pass draws on the readers' ceiling, and of the owner's plan only on a trial's total of translated pages.
    if (who.share) {
      const spent = await store().usage.aiUsed(e.memberCap ? standing.holder : who.userId, readersEuroKey(now().toISOString().slice(0, 7)));
      if (spent >= fair.monthly.baseEuros * 1e6) return fairUseRefusal;
      const begun = !!call.work && (await store().usage.seen(who.userId, workKey(call.work)));
      const total = task === 'translation' && !begun ? await roomIn(e, 'translated', who.userId, standing.holder) : null;
      return total && e.plan === 'trial' ? TRIAL_USED : total;
    }
    // The ceiling on what the account's AI use may cost this month: refused only past what no use of an archive reaches.
    const monthly = await euroRoom(standing, fair, who.userId);
    if (monthly) return monthly;
    const count = countOf(task);
    // Adding is limited: a page is read while the plan, or an import in progress, has pages left. Using is counted and not limited by the plan.
    // A read that is only the same pages again (a file started over) adds nothing, so it is let through whatever is left.
    if (count === 'pages' && !(call.reads && (await unpaid(who.userId, call.reads)) === 0)) {
      // The extra pages are used once the month's pages (and what has carried) are: the one-off import of a yearly plan first, then what a top-up bought.
      const pages = await roomIn(e, 'pages', who.userId, standing.holder);
      if (pages && !(await importRoom(e, who.userId, standing.holder)) && !((await topupLeft(store(), who.userId)) > 0)) return pages;
    }
    // The yearly ceiling on questions and translated pages, over the billing year or the last twelve months; a question or translation already begun is finished.
    if (count === 'messages' || count === 'translated') {
      const begun = !!call.work && (await store().usage.seen(who.userId, workKey(call.work)));
      if (!begun) {
        // Where the plan gives a total (the trial's questions and translated pages), it is a limit the person sees counted, and the one that stops first.
        const total = await roomIn(e, count, who.userId, standing.holder);
        // The trial's totals do not start again next month: the words say which total, and that a plan or a Founding place lifts it.
        if (total) return e.plan === 'trial' ? TRIAL_USED : total;
        const pooled = !!e.memberCap;
        const holder = pooled ? standing.holder : who.userId;
        const sum = await store().usage.aiUsedMany(holder, yearKeys(count === 'messages' ? 'messages' : 'translated', standing, now()));
        if (sum >= (count === 'messages' ? fair.yearly.messages : fair.yearly.translatedPages)) return fairUseRefusal;
      }
    }
    return null;
  };

  /** A refusal is counted by the day and the kind, never by who: the dashboard shows where people meet a limit and how often a ceiling is met (a count, no person). */
  const hit = async (r: Refusal, task: RelayTask): Promise<void> => {
    const what = r.code === 'fair_use' ? 'fair_use' : r.code === 'allowance_used' ? `limit_${countOf(task) ?? 'other'}` : r.code === 'plan_required' && TASK_FEATURE[task] ? `limit_feature_${TASK_FEATURE[task]}` : null;
    if (what) await store().metrics.bump(what, now().toISOString().slice(0, 10)).catch(logFailure('counting a refusal', { what }));
  };

  return {
    ownerOf: linkOwner,

    async admit(subject, task, call = {}) {
      const refusal = await decide(subject, task, call);
      if (refusal) await hit(refusal, task);
      return refusal;
    },


    async settle(subject, task, requestBytes, call = {}) {
      const who = await ownerOf(subject, call);
      if (!who) return;
      const standing = await standingOf(store(), who.userId, now());
      if (!standing) return;
      const e = standing.entitlements;
      await syncFairUse(store());
      const count = call.failed || (who.share && task !== 'translation') ? null : countOf(task);
      if (count === 'pages') {
        // The pages this call adds: those of its upload not charged before (a file started over, or a scan whose page was read as an image and is now read as text, adds none), else counted by size.
        let read = 0;
        if (call.reads) { for (const page of call.reads.pages) if (await store().usage.see(who.userId, readKey(call.reads.upload, page), now().toISOString())) read++; } else read = pagesOf(task, call, requestBytes);
        if (read > 0) {
          // With the month's pages used up, the one-off import pays for what is added while it has room, then a top-up (neither counts as the month's).
          const monthUsed = !!(await roomIn(e, 'pages', who.userId, standing.holder));
          const imported = monthUsed && (await importRoom(e, who.userId, standing.holder));
          const topup = monthUsed && !imported && (await topupLeft(store(), who.userId)) > 0;
          const within = topup ? [await useTopup(store(), who.userId, read)] : await add(e, imported ? 'import' : 'pages', who.userId, standing.holder, read);
          await store().usage.aiAdd(who.userId, totalKey('pages'), read);
          // Whatever paid for them, the pages read this month are allowed this month: the ceiling in euros counts them (`plans/ceiling.ts`). Only those that were there to
          // read, whatever number the device names, or naming more would raise the ceiling (SECURITY.md S-123).
          const month = now().toISOString().slice(0, 7);
          await store().usage.aiAdd(who.userId, monthKey('pages', month), within[0]!);
          if (e.memberCap) await store().usage.aiAdd(standing.holder, monthKey('pages', month, true), within[1] ?? within[0]!);
        }
      } else if (count === 'translated' || count === 'messages') {
        // Counted once for a piece of work however many calls it takes: the first call of an id counts, the others do not; no id, every call.
        const first = !call.work || (await store().usage.see(who.userId, workKey(call.work), now().toISOString()));
        if (first) {
          // A reader's browser is not the owner's: it can name fewer pages than its request could hold, never more.
          const n = count === 'messages' ? 1 : who.share ? Math.min(pagesOf(task, call, requestBytes), pagesOf(task, {}, requestBytes)) : pagesOf(task, call, requestBytes);
          // A reader's translation is in a trial's total, as the trial says, and not in the hidden yearly count of the owner's own.
          if (!who.share || Number.isFinite(e.allowance[count])) await add(e, count, who.userId, standing.holder, n);
          await store().usage.aiAdd(who.userId, totalKey(count), n);
          await store().usage.aiAdd(who.userId, monthKey(count, now().toISOString().slice(0, 7)), n);
        }
      }
      // What the call cost, in euros from the provider's own count of tokens (a failed call too: the provider billed it, S-73), by kind of work: what the ceiling in euros reads, the numbers the plans' prices are to be checked against, and what the operator is told by.
      const month = now().toISOString().slice(0, 7);
      const { tokens, micro } = microEuros({ inBytes: requestBytes, outBytes: call.outBytes ?? 0, model: call.model, usage: call.usage });
      const family = FAMILY_OF[task];
      // Help and the desk are counted apart: help to its own ceiling, the desk to the service's budget, and neither to the ceiling reading draws on.
      if (task === 'help' || task === 'desk') {
        await store().usage.aiAdd(who.userId, costKey(family, month), micro);
        await store().usage.aiAdd(who.userId, tokenKey(family, month), tokens);
        if (task === 'help') await store().usage.aiAdd(who.userId, helpEuroKey(month), micro);
        await store().usage.aiAdd(INSTANCE, instanceCostKey(month), micro);
        return;
      }
      await store().usage.aiAdd(who.userId, costKey(family, month), micro);
      await store().usage.aiAdd(who.userId, tokenKey(family, month), tokens);
      if (who.share) await store().usage.aiAdd(e.memberCap ? standing.holder : who.userId, readersEuroKey(month), micro);
      else await store().usage.aiAdd(who.userId, euroKey(month), micro);
      // A plan with seats is held to what the household has cost, as it is to the pages.
      if (e.memberCap && !who.share) await store().usage.aiAdd(standing.holder, poolCostKey(month), micro);
      // And in one count for the instance: what the monthly ceiling on sign-ups reads (`SPINE_AI_CEILING_EUR`, routes/accounts.ts), without adding up every account.
      await store().usage.aiAdd(INSTANCE, instanceCostKey(month), micro);
      void watchAccount(store(), who.userId, standing, now()).catch(logFailure('watching an account\'s use', { account: who.userId }));
    },
  };
}
