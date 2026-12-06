import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { linkKey, TRIAL_TOTALS } from 'spine-core/billing/plans.js';
import { logger } from 'spine-core/logger.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { createRelayGate, FAIR_USE_MESSAGE } from '../plans/gate.js';
import { fairUseOf, pricesOf, resetFairUse } from '../plans/fair-use.js';
import { microEuros } from '../plans/cost.js';
import { watchAccount, mailWaitingAlerts, resetWatch } from '../plans/watch.js';
import { standingOf } from '../plans/seat.js';
import { euroCeiling } from '../plans/ceiling.js';
import { addExtraPages } from '../plans/addons.js';
import { utcDay, utcMonth, windowMonths } from '../plans/window.js';
import { costKey, tokenKey } from '../plans/cost.js';
import { usageReport, formatReport } from '../usage-report.js';
import { dropStaleHolders } from '../staff/jobs.js';
import { resetMailer, type MailMessage } from '../mail/index.js';
import { putSubscription } from './helpers/plans.js';

const LONG_AGO = '2020-01-01T00:00:00.000Z';
const BILLING = {
  SPINE_BILLING: 'on', STRIPE_SECRET_KEY: ['sk', 'test', 'x'].join('_'), STRIPE_WEBHOOK_SECRET: 'whsec_test',
};
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const GB = 1024 ** 3;

/** The hidden fair-use ceilings: SECURITY.md M-45, docs/scenarios.md 13.2f. They are the operator's configuration and are never shown. */
describe('the hidden fair-use ceilings', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const saved = { ...process.env };
  const store = () => getAccountsStore();
  const file = path.join(os.tmpdir(), `spine-fair-use-${process.pid}.json`);
  let n = 0;

  beforeAll(async () => { app = await buildTestApp(); });
  afterEach(() => {
    process.env = { ...saved };
    fs.rmSync(file, { force: true });
    resetFairUse();
    resetWatch();
    resetMailer(null);
    vi.restoreAllMocks();
  });
  const config = (value: unknown) => {
    process.env.SPINE_FAIR_USE_FILE = file;
    process.env.SPINE_FAIR_USE_CHECK_MS = '0';
    fs.writeFileSync(file, JSON.stringify(value));
    // A rewrite inside the clock's tick keeps the same time: the change is told by a time ahead.
    const t = new Date(Date.now() + 1000 * ++n);
    fs.utimesSync(file, t, t);
  };
  const account = async (plan: 'premium' | 'family' | null = 'premium', interval: 'month' | 'year' = 'year', periodEnd: string | null = null) => {
    const user = await createTestUser(`ceiling-${++n}@spine.test`, { createdAt: LONG_AGO });
    if (plan) await putSubscription(store(), { user_id: user.id, provider: 'operator', customer_id: null, subscription_id: null, interval, plan, status: 'active', founding: false, current_period_end: periodEnd, cancel_scheduled: false, updated_at: LONG_AGO });
    return user;
  };
  const at = (iso: string) => createRelayGate(() => store(), () => new Date(iso));
  const add = (user: string, key: string, amount: number) => store().usage.aiAdd(user, key, amount);

  describe('help with using Spine, and the desk', () => {
    it('answers help on the free plan, rests it past its own ceiling, and never lets it stop a document being read (D19, D22)', async () => {
      const free = await account(null);
      const month = '2026-11';
      expect(await at('2026-11-20T10:00:00Z').admit(free.id, 'agent')).toMatchObject({ code: 'plan_required' });
      expect(await at('2026-11-20T10:00:00Z').admit(free.id, 'help')).toBeNull();
      // Help's cost goes to its own count, not to the one reading draws on.
      await at('2026-11-20T10:00:00Z').settle(free.id, 'help', 4000, { usage: { inputTokens: 300_000, outputTokens: 10_000 } });
      expect(await store().usage.aiUsed(free.id, `${month}:eur`)).toBe(0);
      expect(await store().usage.aiUsed(free.id, `${month}:eur:help`)).toBeGreaterThan(400_000);
      await add(free.id, `${month}:eur:help`, Math.round(fairUseOf('free').monthly.helpEuros * 1e6));
      expect(await at('2026-11-20T10:00:00Z').admit(free.id, 'help')).toMatchObject({ code: 'help_rests' });
      expect(await at('2026-11-20T10:00:00Z').admit(free.id, 'extraction')).toBeNull();
      // The month turns, and it answers again.
      expect(await at('2026-12-01T00:10:00Z').admit(free.id, 'help')).toBeNull();
    });

    it('runs the desk only for someone who holds the support key, and counts it to the service, not to them', async () => {
      const ana = await account('premium');
      expect(await at('2026-11-20T10:00:00Z').admit(ana.id, 'desk')).toMatchObject({ code: 'not_support' });
      await store().staff.makeSupportKey({ id: 'desk-key-01', public_key: 'p', made_by: ana.id, made_at: '2026-11-01T00:00:00Z' }, (await store().staff.supportKey())?.id ?? null);
      await store().staff.putHolder({ key_id: 'desk-key-01', user_id: ana.id, sealed: 's', boxed: null, given_by: ana.id, given_at: '2026-11-01T00:00:00Z' });
      expect(await at('2026-11-20T10:00:00Z').admit(ana.id, 'desk')).toBeNull();
      await at('2026-11-20T10:00:00Z').settle(ana.id, 'desk', 4000, { usage: { inputTokens: 1000, outputTokens: 1000 } });
      expect(await store().usage.aiUsed(ana.id, '2026-11:eur')).toBe(0);
      expect(await store().usage.aiUsed(ana.id, '2026-11:cost:desk')).toBeGreaterThan(0);
      // Its own ceiling a month for each person who answers, the operator's setting (S-76): past it the desk rests until the next month.
      await add(ana.id, '2026-11:cost:desk', 30 * 1e6);
      expect(await at('2026-11-20T10:00:00Z').admit(ana.id, 'desk')).toMatchObject({ status: 402, code: 'desk_rests' });
      expect(await at('2026-12-01T00:10:00Z').admit(ana.id, 'desk')).toBeNull();
    });

    it('ends the holding of someone with no support job, an administrator taken off the list above all, and keeps those with the job (S-76)', async () => {
      const gone = await createTestUser('former-admin-desk@spine.test');
      const kept = await createTestUser('admin-desk@spine.test');
      const key = (await store().staff.supportKey())!.id;
      for (const u of [gone, kept]) await store().staff.putHolder({ key_id: key, user_id: u.id, sealed: 's', boxed: null, given_by: u.id, given_at: '2026-11-01T00:00:00Z' });
      expect(await dropStaleHolders(new Set(['admin-desk@spine.test']))).toBeGreaterThanOrEqual(1);
      expect(await store().staff.heldBy(gone.id)).toEqual([]);
      expect((await store().staff.heldBy(kept.id)).length).toBe(1);
      expect(await at('2026-11-20T10:00:00Z').admit(gone.id, 'desk')).toMatchObject({ code: 'not_support' });
    });
  });

  describe('what they are, and where they are kept', () => {
    it('are the ceilings of the brief: monthly one in euros of what the AI cost and the link traffic, yearly for questions, translated pages and link traffic, and Family at twice Premium’s', () => {
      const p = fairUseOf('premium');
      expect(p.monthly).toEqual({ baseEuros: 12, euroPerPage: 0.1, linkViews: 5000, linkBytes: 50 * GB, helpEuros: 2 });
      expect(p.yearly).toEqual({ messages: 2400, translatedPages: 3000, linkBytes: 100 * GB });
      const f = fairUseOf('family');
      // Twice of everything but what a page is given: a household's page is the same page.
      expect(f.monthly).toEqual({ baseEuros: 24, euroPerPage: 0.1, linkViews: 10000, linkBytes: 100 * GB, helpEuros: 4 });
      expect(f.yearly).toEqual({ messages: 4800, translatedPages: 6000, linkBytes: 200 * GB });
      // Essential asks questions and does not translate; the trial has visible totals for both and no yearly ceiling for them; the free plan's reading is paid by its pages.
      expect(fairUseOf('essential')).toEqual({ monthly: { ...p.monthly, baseEuros: 8 }, yearly: { ...p.yearly, translatedPages: 0 } });
      expect(fairUseOf('trial').monthly).toMatchObject({ baseEuros: 8, euroPerPage: 0.1, linkViews: 5000 });
      expect(fairUseOf('free').monthly).toMatchObject({ baseEuros: 0.5, euroPerPage: 0.1 });
      // Help with using Spine has a ceiling of its own (D22), a euro on the free plan, apart from what reading draws on.
      expect(fairUseOf('free').monthly.helpEuros).toBe(1);
      // Link opens are monthly only.
      expect(Object.keys(p.yearly)).not.toContain('linkViews');
    });

    it('give a page twice what one was measured to cost, so the pages an account may read are never what stops it', () => {
      // Measured on the real model (2026-11-30): a page took some 6,600 tokens in and 4,300 out.
      const page = microEuros({ inBytes: 0, outBytes: 0, usage: { inputTokens: 6600, outputTokens: 4300 } }).micro;
      for (const plan of ['free', 'trial', 'essential', 'premium', 'family'] as const) expect(fairUseOf(plan).monthly.euroPerPage * 1e6).toBeGreaterThan(1.9 * page);
      // The trial's base holds its fifty questions (near ten cents each on an archive of sixty pages) and its thirty translated pages.
      expect(fairUseOf('trial').monthly.baseEuros).toBeGreaterThanOrEqual(TRIAL_TOTALS.messages * 0.1 + TRIAL_TOTALS.translated * 0.01);
    });

    it('grow with the pages an account may read in the month: the month’s, the yearly plan’s import and a top-up’s, and do not shrink as they are read', async () => {
      const user = await account('premium', 'year');
      const now = new Date('2027-06-15T12:00:00Z');
      const ceiling = async () => (await euroCeiling(store(), (await standingOf(store(), user.id, now))!, user.id, fairUseOf('premium'), now)).account;
      // 12 € and 10 cents for each of the month's 30 pages and the import's 250.
      expect(await ceiling()).toBe(Math.round((12 + 0.1 * 280) * 1e6));
      await add(user.id, '2027-06:eur', 40e6 - 1);
      expect(await at(now.toISOString()).admit(user.id, 'chat')).toBeNull();
      await add(user.id, '2027-06:eur', 1);
      expect(await at(now.toISOString()).admit(user.id, 'chat')).toMatchObject({ code: 'fair_use', error: FAIR_USE_MESSAGE });
      // A top-up's hundred pages are a hundred more to read, and ten euros more of room.
      await addExtraPages(store(), user.id, 100);
      expect(await ceiling()).toBe(Math.round((12 + 0.1 * 380) * 1e6));
      expect(await at(now.toISOString()).admit(user.id, 'chat')).toBeNull();
      // Reading moves a page from open to read: the ceiling stays where it was.
      for (let i = 0; i < 3; i++) await at(now.toISOString()).settle(user.id, 'page', 1000);
      expect(await ceiling()).toBe(Math.round((12 + 0.1 * 380) * 1e6));
      // The next month the pages read are the last month's: what is open is counted again.
      const later = new Date('2027-07-15T12:00:00Z');
      expect((await euroCeiling(store(), (await standingOf(store(), user.id, later))!, user.id, fairUseOf('premium'), later)).account).toBeGreaterThan(Math.round((12 + 0.1 * 300) * 1e6));
    });

    it('let a free account read the top-up pages it kept, past the euro its base was', async () => {
      const user = await account(null);
      const now = new Date('2027-06-15T12:00:00Z');
      const ceiling = async () => (await euroCeiling(store(), (await standingOf(store(), user.id, now))!, user.id, fairUseOf('free'), now)).account;
      const bare = await ceiling();
      expect(bare).toBeLessThan(2e6);
      await addExtraPages(store(), user.id, 100);
      expect(await ceiling()).toBe(bare + 10e6);
    });

    it('are changed in a file, with no release and no restart, for one plan and one value at a time', () => {
      expect(fairUseOf('premium').yearly.messages).toBe(2400);
      config({ premium: { yearly: { messages: 5 }, monthly: { linkViews: 7 } }, family: { yearly: { translatedPages: 11 } } });
      expect(fairUseOf('premium').yearly.messages).toBe(5);
      expect(fairUseOf('premium').monthly.linkViews).toBe(7);
      expect(fairUseOf('premium').yearly.translatedPages).toBe(3000);
      expect(fairUseOf('family').yearly).toMatchObject({ translatedPages: 11, messages: 4800 });
      config({ premium: { yearly: { messages: 9 } } });
      expect(fairUseOf('premium').yearly.messages).toBe(9);
      expect(fairUseOf('premium').monthly.linkViews).toBe(5000);
      fs.rmSync(file);
      expect(fairUseOf('premium').yearly.messages).toBe(2400);
    });

    it('keep the built-in value for one the file gets wrong, and for a file that is not JSON', () => {
      // A value of the old kind (questions or translated pages a month, the reading multiple) is no longer one, and is left unused.
      config({ premium: { yearly: { messages: -1, translatedPages: 'many', nonsense: 4 }, monthly: { messages: 700, readingMultiple: 9, euros: 30, baseEuros: 30 } } });
      expect(fairUseOf('premium').yearly).toEqual({ messages: 2400, translatedPages: 3000, linkBytes: 100 * GB });
      // The old single ceiling (`euros`) is not one any more: a file that still names it keeps the built-in base.
      expect(fairUseOf('premium').monthly).toEqual({ baseEuros: 30, euroPerPage: 0.1, linkViews: 5000, linkBytes: 50 * GB, helpEuros: 2 });
      process.env.SPINE_FAIR_USE_FILE = file;
      fs.writeFileSync(file, '{ not json');
      const t = new Date(Date.now() + 1000 * (++n + 5)); fs.utimesSync(file, t, t);
      expect(fairUseOf('premium').monthly.baseEuros).toBe(12);
    });

    it('name a price for a model apart from the default pair, and ignore one that is not a pair of numbers', () => {
      config({ prices: { inputPerMillionEur: 2, models: { 'gemini-x': { inputPerMillionEur: 0.5, outputPerMillionEur: 3 }, 'broken': { inputPerMillionEur: 'a' } } } });
      expect(pricesOf('gemini-x')).toEqual({ inputPerMillionEur: 0.5, outputPerMillionEur: 3 });
      expect(pricesOf('another')).toMatchObject({ inputPerMillionEur: 2, outputPerMillionEur: 9.03 });
      expect(pricesOf('broken')).toMatchObject({ inputPerMillionEur: 2 });
      expect(pricesOf(null)).toMatchObject({ inputPerMillionEur: 2 });
      // A call costs the provider's tokens at the price of the model that was asked, and where none were counted, the bytes at a quarter a token.
      const million = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
      expect(microEuros({ inBytes: 0, outBytes: 0, model: 'gemini-x', usage: million })).toEqual({ tokens: 2_000_000, micro: 3_500_000, measured: true });
      expect(microEuros({ inBytes: 0, outBytes: 0, model: 'another', usage: million }).micro).toBe(Math.round(1e6 * 2 + 1e6 * 9.03));
      expect(microEuros({ inBytes: 4000, outBytes: 1200, model: 'gemini-x' })).toEqual({ tokens: 1000 + 250, micro: Math.round(1000 * 0.5 + 250 * 3), measured: false });
    });
  });

  describe('when one is reached', () => {
    it('refuses that one action with a neutral message and no number, and every other action still works', async () => {
      const user = await account();
      const now = '2027-06-15T12:00:00Z';
      await add(user.id, '2027-06:messages', fairUseOf('premium').yearly.messages);
      const refused = await at(now).admit(user.id, 'agent', { work: 'question-new-0001' });
      expect(refused).toEqual({ status: 402, error: FAIR_USE_MESSAGE, code: 'fair_use' });
      expect(refused!.error).not.toMatch(/\d/);
      // Other kinds of work, and adding, still work.
      for (const task of ['translation', 'extraction', 'page', 'embed', 'linking'] as const) expect(await at(now).admit(user.id, task, { work: `w-${task}-000001`, pages: 1 }), task).toBeNull();
      // A question already begun is finished, not cut in two.
      await store().usage.see(user.id, 'w:question-begun-01:2027-06-15T12', now);
      expect(await at(now).admit(user.id, 'agent', { work: 'question-begun-01' })).toBeNull();
    });

    it('forgets the ids counted once after two days for every account, on the hour, also one that never asks again', async () => {
      const quiet = await account();
      await store().usage.see(quiet.id, 'w:old-question-0001:2027-06-10T09', '2027-06-10T09:00:00Z');
      await store().usage.see(quiet.id, 'w:new-question-0001:2027-06-11T09', '2027-06-11T09:00:00Z');
      expect(await store().maintenance.pruneSeen('2027-06-10T12:00:00Z')).toBeGreaterThanOrEqual(1);
      expect(await store().usage.seen(quiet.id, 'w:old-question-0001:2027-06-10T09')).toBe(false);
      expect(await store().usage.seen(quiet.id, 'w:new-question-0001:2027-06-11T09')).toBe(true);
    });

    it('counts an id a device reuses again each hour, so reusing one does not make every question free', async () => {
      const user = await account();
      const g = (iso: string) => at(iso);
      await g('2027-06-15T12:00:00Z').settle(user.id, 'agent', 1000, { work: 'reused-id-0000001' });
      await g('2027-06-15T12:30:00Z').settle(user.id, 'agent', 1000, { work: 'reused-id-0000001' });
      expect(await store().usage.aiUsed(user.id, '2027-06:messages')).toBe(1);
      await g('2027-06-15T13:05:00Z').settle(user.id, 'agent', 1000, { work: 'reused-id-0000001' });
      expect(await store().usage.aiUsed(user.id, '2027-06:messages')).toBe(2);
    });

    it('refuses translation past the yearly pages, and nothing else', async () => {
      const user = await account();
      const now = '2027-06-15T12:00:00Z';
      await add(user.id, '2027-05:translated', fairUseOf('premium').yearly.translatedPages);
      expect(await at(now).admit(user.id, 'translation', { work: 'translation-new-01', pages: 3 })).toMatchObject({ code: 'fair_use', error: FAIR_USE_MESSAGE });
      expect(await at(now).admit(user.id, 'agent', { work: 'question-fine-0001' })).toBeNull();
      expect(await at(now).admit(user.id, 'extraction', { pages: 2 })).toBeNull();
    });

    it('refuses at the monthly ceiling in euros too, in the same words, without waiting for the year', async () => {
      const user = await account();
      const now = '2027-06-15T12:00:00Z';
      await add(user.id, '2027-06:eur', (await euroCeiling(store(), (await standingOf(store(), user.id, new Date(now)))!, user.id, fairUseOf('premium'), new Date(now))).account);
      expect(await at(now).admit(user.id, 'chat')).toMatchObject({ code: 'fair_use', error: FAIR_USE_MESSAGE });
      // The next month starts again.
      expect(await at('2027-07-01T00:00:00Z').admit(user.id, 'chat')).toBeNull();
    });

    it('follows the file at once: a lowered ceiling refuses what the old one let through, with nothing deployed', async () => {
      const user = await account();
      const now = '2027-06-15T12:00:00Z';
      await add(user.id, '2027-06:messages', 100);
      expect(await at(now).admit(user.id, 'agent', { work: 'question-cfg-00001' })).toBeNull();
      config({ premium: { yearly: { messages: 100 } } });
      expect(await at(now).admit(user.id, 'agent', { work: 'question-cfg-00002' })).toMatchObject({ code: 'fair_use' });
      config({ premium: { yearly: { messages: 100000 } } });
      expect(await at(now).admit(user.id, 'agent', { work: 'question-cfg-00003' })).toBeNull();
    });
  });

  describe('the twelve months they count over', () => {
    it('are the last twelve months for a monthly subscription: the eleventh month back counts, the twelfth does not', async () => {
      const inside = await account('premium', 'month');
      const outside = await account('premium', 'month');
      const now = '2027-06-15T12:00:00Z';
      const ceiling = fairUseOf('premium').yearly.messages;
      await add(inside.id, '2026-07:messages', ceiling);
      await add(outside.id, '2026-06:messages', ceiling);
      expect(await at(now).admit(inside.id, 'agent', { work: 'question-win-00001' })).toMatchObject({ code: 'fair_use' });
      expect(await at(now).admit(outside.id, 'agent', { work: 'question-win-00002' })).toBeNull();
      // And it rolls: a month later the first of them has gone out of the window.
      expect(await at('2027-08-15T12:00:00Z').admit(inside.id, 'agent', { work: 'question-win-00003' })).toBeNull();
    });

    it('are counted by the UTC month and day, whatever the clock of the machine says', () => {
      // 23:30 on 31 January in Bucharest is still 31 January in UTC; 00:30 on 1 February in Bucharest is not yet February in UTC.
      expect(utcMonth(new Date('2027-01-31T23:30:00+02:00'))).toBe('2027-01');
      expect(utcMonth(new Date('2027-02-01T00:30:00+02:00'))).toBe('2027-01');
      expect(utcDay(new Date('2027-02-01T00:30:00+02:00'))).toBe('2027-01-31');
      expect(utcDay(new Date('2027-02-01T02:00:00+02:00'))).toBe('2027-02-01');
    });

    it('are the billing year for an annual one, from the month the year began, and a new year starts again at its renewal', async () => {
      const user = await account('premium', 'year', '2027-09-20T00:00:00Z');
      const ceiling = fairUseOf('premium').yearly.messages;
      const sub = await store().billing.get(user.id);
      expect(windowMonths(sub, new Date('2027-06-15T00:00:00Z'))[0]).toBe('2026-09');
      expect(windowMonths(sub, new Date('2027-06-15T00:00:00Z')).at(-1)).toBe('2027-06');
      // Used before the year began: not counted. Used in its first month: counted.
      await add(user.id, '2026-08:messages', ceiling);
      expect(await at('2027-06-15T12:00:00Z').admit(user.id, 'agent', { work: 'question-bil-00001' })).toBeNull();
      await add(user.id, '2026-09:messages', ceiling);
      expect(await at('2027-06-15T12:00:00Z').admit(user.id, 'agent', { work: 'question-bil-00002' })).toMatchObject({ code: 'fair_use' });
      // It renews: the new year began in September 2027, and what was used in the one before no longer counts.
      await putSubscription(store(), { ...sub!, current_period_end: '2028-09-20T00:00:00Z' });
      expect(windowMonths(await store().billing.get(user.id), new Date('2027-10-05T00:00:00Z'))[0]).toBe('2027-09');
      expect(await at('2027-10-05T12:00:00Z').admit(user.id, 'agent', { work: 'question-bil-00003' })).toBeNull();
    });

    it('are the last twelve months for an operator’s grant, which has no billing year, and for a lapsed record', () => {
      const granted = { provider: 'operator', interval: null, current_period_end: null } as never;
      expect(windowMonths(granted, new Date('2027-06-15T00:00:00Z'))).toHaveLength(12);
      const lapsed = { provider: 'stripe', interval: 'year', current_period_end: '2027-01-01T00:00:00Z' } as never;
      expect(windowMonths(lapsed, new Date('2027-06-15T00:00:00Z'))[0]).toBe('2026-07');
    });

    it('keep thirteen months of counts, so the twelve behind them are there, and forget older ones', async () => {
      const user = await account();
      await add(user.id, '2025-11:messages', 7);
      await add(user.id, '2025-12:messages', 5);
      await add(user.id, '2026-12:messages', 1); // the cutoff is thirteen months before what is added: November 2025 is the oldest kept
      expect(await store().usage.aiUsedMany(user.id, ['2025-11:messages', '2025-12:messages', '2026-12:messages'])).toBe(13);
      await add(user.id, '2027-01:messages', 1); // now December 2025 is the oldest kept
      expect(await store().usage.aiUsed(user.id, '2025-11:messages')).toBe(0);
      expect(await store().usage.aiUsed(user.id, '2025-12:messages')).toBe(5);
    });

    it('find the month a key holds by its date, not by the first "20" in it, on every engine', async () => {
      const user = await account();
      await add(user.id, 'pool-2001:2026-12:messages', 3); // a "20" before the date: read from there, it would be the year 2001
      await add(user.id, 'x20y:2025-01:messages', 4); // and here a month long gone, which a "20" first would have kept
      await add(user.id, '2027-01:messages', 1);
      expect(await store().usage.aiUsed(user.id, 'pool-2001:2026-12:messages')).toBe(3);
      expect(await store().usage.aiUsed(user.id, 'x20y:2025-01:messages')).toBe(0);
    });
  });

  describe('for a household', () => {
    it('are counted over the whole pool, whichever member asks', async () => {
      const payer = await account('family');
      const a = await createTestUser(`ceiling-a-${++n}@spine.test`, { createdAt: LONG_AGO });
      const b = await createTestUser(`ceiling-b-${++n}@spine.test`, { createdAt: LONG_AGO });
      for (const member of [a, b]) {
        const id = `i${n}${member.id.slice(0, 8)}`.padEnd(22, 'x').slice(0, 22);
        await store().family.invite(payer.id, { id, secretHash: sha256(id), now: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600e3).toISOString() });
        expect(await store().family.join(member.id, id, sha256(id), new Date().toISOString(), { seats: 6, cooldownDays: 30 })).toEqual({ organizer_id: payer.id });
      }
      const now = '2027-06-15T12:00:00Z';
      const half = fairUseOf('family').yearly.messages / 2;
      // Each member asks half the household’s year: neither is over alone, together they are.
      await add(a.id, '2027-06:messages', half); await add(payer.id, 'pool:2027-06:messages', half);
      expect(await at(now).admit(b.id, 'agent', { work: 'question-hh-000001' })).toBeNull();
      await add(b.id, '2027-06:messages', half); await add(payer.id, 'pool:2027-06:messages', half);
      for (const who of [a, b, payer]) expect(await at(now).admit(who.id, 'agent', { work: `question-hh-${who.id.slice(0, 6)}` }), who.id).toMatchObject({ code: 'fair_use' });
    });
  });

  describe('what links send', () => {
    const BODY = { 'content-type': 'application/octet-stream', 'x-spine-pass-check': 'c'.repeat(43), 'x-spine-expires': new Date(Date.now() + 86400e3).toISOString() };
    const share = async (cookie: string, id: string) => expect((await app.inject({ method: 'PUT', url: `/api/shared/${id}`, payload: Buffer.from('sealed'), headers: { cookie, ...BODY } })).statusCode).toBe(201);
    const open = (id: string) => app.inject({ method: 'GET', url: `/api/shared/${id}/bundle`, headers: { 'x-spine-check': 'c'.repeat(43) } });

    it('are refused past the monthly traffic or opens, and past the yearly traffic, in words that name nothing', async () => {
      Object.assign(process.env, BILLING);
      const user = await account();
      const cookie = await loginAs(app, user.email, user.password);
      await share(cookie, 'ceilingceilingceiling01');
      expect((await open('ceilingceilingceiling01')).statusCode).toBe(200);
      const now = new Date();
      const month = now.toISOString().slice(0, 7);
      await add(user.id, linkKey('egress', now), fairUseOf('premium').monthly.linkBytes);
      const refused = await open('ceilingceilingceiling01');
      expect(refused.statusCode).toBe(429);
      expect(refused.json()).toEqual({ error: 'this link is not available just now', code: 'fair_use' });
      expect(JSON.stringify(refused.json())).not.toMatch(/\d/);
      // Under the monthly guard, the year counts too: months of earlier traffic add up past the yearly ceiling.
      await store().usage.aiAdd(user.id, linkKey('egress', now), 0);
      process.env.SPINE_FAIR_USE_FILE = file; process.env.SPINE_FAIR_USE_CHECK_MS = '0';
      config({ premium: { monthly: { linkBytes: 1000 * GB } } });
      expect((await open('ceilingceilingceiling01')).statusCode).toBe(200);
      const earlier = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 15));
      await add(user.id, linkKey('egress', earlier), fairUseOf('premium').yearly.linkBytes);
      expect((await open('ceilingceilingceiling01')).statusCode).toBe(429);
      void month;
    });

    it('stay the plan’s own limit on the free plan, said as it always was, and the free plan has no hidden ceiling', async () => {
      Object.assign(process.env, BILLING);
      const user = await account(null);
      const cookie = await loginAs(app, user.email, user.password);
      await share(cookie, 'ceilingceilingceiling02');
      await add(user.id, linkKey('views', new Date()), 20);
      const refused = await open('ceilingceilingceiling02');
      expect(refused.statusCode).toBe(429);
      expect(refused.json().code).toBe('link_limit');
    });
  });

  describe('what is never shown', () => {
    it('is in no response of the account’s, no error and no screen the plan’s page draws', async () => {
      Object.assign(process.env, BILLING);
      const user = await account();
      const cookie = await loginAs(app, user.email, user.password);
      for (const url of ['/api/billing', '/api/family', '/api/pricing']) {
        const body = (await app.inject({ method: 'GET', url, headers: { cookie } })).body;
        expect(body, url).not.toMatch(/fair|ceiling|abuse|yearly/i);
        // A ceiling's number as a number of its own, not the digits inside a random id or a timestamp's milliseconds (which held "800" in one run of eighty).
        for (const number of ['2400', '3000', '5000', '600', '800', '107374182400']) expect(body, `${url} ${number}`).not.toMatch(new RegExp(`(?<![\\w.-])${number}(?![\\w.-])`));
      }
      const root = path.resolve(import.meta.dirname, '../../..');
      const pricing = fs.readFileSync(path.join(root, 'web/src/pages/Pricing.tsx'), 'utf8');
      // What the page says to a reader, in its t('…') strings: no ceiling's number (the class names of a page have numbers of their own).
      const said = [...pricing.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)].map(m => m[1]).join(' ');
      expect(said).not.toMatch(/\b(2,?400|3,?000|5,?000|600|800)\b/);
      expect(pricing).not.toMatch(/unlimited/i);
    });
  });

  describe('what the operator is told', () => {
    it('is what each kind of work cost, as numbers by the month, an estimate from what was sent and what came back', async () => {
      const user = await account();
      const now = '2027-06-15T12:00:00Z';
      await at(now).settle(user.id, 'agent', 24_000, { work: 'question-cost-0001', outBytes: 2_000 });
      await at(now).settle(user.id, 'translation', 8_000, { work: 'translation-cost-01', pages: 2, outBytes: 8_000 });
      const chatMicro = await store().usage.aiUsed(user.id, costKey('chat', '2027-06'));
      expect(chatMicro).toBeGreaterThan(0);
      expect(await store().usage.aiUsed(user.id, tokenKey('chat', '2027-06'))).toBe(6000 + 450);
      expect(await store().usage.aiUsed(user.id, tokenKey('translation', '2027-06'))).toBeGreaterThan(0);
      expect(await store().usage.aiUsed(user.id, costKey('reading', '2027-06'))).toBe(0);
    });

    it('is told once when an account’s AI cost passes the amount set for a month, in the log and, where an address is set, by mail with no content', async () => {
      const warn = vi.spyOn(logger, 'warn');
      const mails: MailMessage[] = [];
      resetMailer({ enabled: true, send: async m => { mails.push(m); } });
      process.env.SPINE_ALERT_EMAIL = 'operator@spine.test';
      config({ watch: { aiEurosPerMonth: 0.001 } });
      const user = await account();
      const now = new Date('2027-06-15T12:00:00Z');
      await at(now.toISOString()).settle(user.id, 'agent', 400_000, { work: 'question-cost-0002', outBytes: 20_000 });
      const standing = (await standingOf(store(), user.id, now))!;
      // The settling looks at the account itself, in the background: give it its turn.
      await new Promise(r => setTimeout(r, 100));
      expect(warn.mock.calls.filter(c => (c[1] as { event?: string })?.event === 'fair_use_watch' && (c[1] as { kind?: string }).kind === 'AI cost this month')).toHaveLength(1);
      expect(mails.some(m => m.to === 'operator@spine.test' && /AI cost this month/.test(m.text))).toBe(true);
      expect(mails.every(m => !/@spine\.test/.test(m.text.replace('operator@spine.test', '')))).toBe(true);
      // Said once for the month, however often it is looked at.
      resetWatch();
      expect(await watchAccount(store(), user.id, standing, new Date('2027-06-16T12:00:00Z'))).toBe(0);
    });

    it('is mailed by the server’s hourly work what the relay noticed, which has no mailer, and once', async () => {
      const mails: MailMessage[] = [];
      process.env.SPINE_ALERT_EMAIL = 'operator@spine.test';
      const user = await account();
      const now = new Date('2027-06-15T12:00:00Z');
      const standing = (await standingOf(store(), user.id, now))!;
      await add(user.id, '2027-06:messages', Math.ceil(fairUseOf('premium').yearly.messages * 0.9));
      resetMailer({ enabled: false, send: async m => { mails.push(m); } });
      expect(await watchAccount(store(), user.id, standing, now)).toBeGreaterThan(0);
      expect(mails).toEqual([]);
      expect(await mailWaitingAlerts(store())).toBe(0); // a process with no mailer leaves them for one that has
      resetMailer({ enabled: true, send: async m => { mails.push(m); } });
      expect(await mailWaitingAlerts(store())).toBeGreaterThan(0);
      expect(mails.some(m => m.to === 'operator@spine.test' && m.text.includes(user.id))).toBe(true);
      const sent = mails.length;
      expect(await mailWaitingAlerts(store())).toBe(0);
      expect(mails).toHaveLength(sent);
    });

    it('is told when an account reaches a share of any ceiling, and not before', async () => {
      const warn = vi.spyOn(logger, 'warn');
      const user = await account();
      const now = new Date('2027-06-15T12:00:00Z');
      const standing = (await standingOf(store(), user.id, now))!;
      await add(user.id, '2027-06:messages', Math.floor(fairUseOf('premium').yearly.messages * 0.5));
      expect(await watchAccount(store(), user.id, standing, now)).toBe(0);
      resetWatch();
      await add(user.id, '2027-05:messages', Math.ceil(fairUseOf('premium').yearly.messages * 0.4));
      expect(await watchAccount(store(), user.id, standing, now)).toBeGreaterThan(0);
      expect(warn.mock.calls.some(c => (c[1] as { kind?: string })?.kind?.startsWith('questions, this year'))).toBe(true);
    });

    it('is a report of what each account used, the costliest first, with the averages the prices are to be checked against', async () => {
      const user = await account();
      const now = new Date('2027-06-15T12:00:00Z');
      await at(now.toISOString()).settle(user.id, 'agent', 20_000, { work: 'question-rep-00001', outBytes: 3_000 });
      const rows = await usageReport(store(), '2027-06', now);
      const mine = rows.find(r => r.email === user.email)!;
      expect(mine).toMatchObject({ plan: 'premium', messages: 1 });
      expect(mine.euros).toBeGreaterThan(0);
      expect(rows.map(r => r.euros)).toEqual([...rows.map(r => r.euros)].sort((a, b) => b - a));
      const lines = formatReport(rows, '2027-06', 5);
      expect(lines.join('\n')).toMatch(/chat tokens per question: \d+/);
      expect(lines.join('\n')).toMatch(/link bytes per open/);
    });
  });
});
