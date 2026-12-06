import { beforeAll, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { BONUS_PAGES, LINK_DAYS, MAX_REWARDED, REWARD_PAGES, grantInvitation, inviteToken, inviterOf, keptBonus, rewardDue, rewardInviter, rewardsOnTheWay } from '../plans/invitations.js';
import { topupLeft } from '../plans/addons.js';
import { putSubscription, askWithdrawal, decideWithdrawal } from './helpers/plans.js';

const CONSENT = { consent_health_data: true, accept_terms: true };

/** The invitation bonus: 10 pages for an invited person when they make an account, once; 50 for whoever invited them when they first buy a plan, for at most five; who invited whom kept only until then. */
describe('the invitation bonus', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  beforeAll(async () => { app = await buildTestApp({ accounts: { registration: 'approval' } }); });
  const store = () => getAccountsStore();
  let n = 0;
  const register = (by: unknown, ip = '10.8.0.1') => {
    const email = `invited-${++n}-${Math.random().toString(36).slice(2)}@example.com`;
    return app.inject({ method: 'POST', url: '/api/auth/register', remoteAddress: ip, payload: { email, password: 'a-brand-new-password', ref: 'invite', by, ...CONSENT } }).then(async r => ({ r, user: await store().users.findByEmail(email) }));
  };

  it('gives the invited account 10 pages when it is made with the link, and the inviter nothing yet', async () => {
    const inviter = await createTestUser('inviter-a@spine.test');
    const { r, user } = await register(inviteToken(inviter.id));
    expect(r.statusCode).toBe(200);
    expect(await topupLeft(store(), user!.id)).toBe(BONUS_PAGES);
    expect(await topupLeft(store(), inviter.id)).toBe(0);
    const plain = await register(undefined);
    expect(await topupLeft(store(), plain.user!.id)).toBe(0);
  });

  it('rewards the inviter with 50 pages when the invited account first buys, once', async () => {
    const inviter = await createTestUser('inviter-b@spine.test');
    const { user } = await register(inviteToken(inviter.id), '10.8.1.1');
    expect(await rewardInviter(store(), user!.id)).toBe(true);
    expect(await topupLeft(store(), inviter.id)).toBe(REWARD_PAGES);
    // A second purchase, a renewal or a message told twice rewards nothing more.
    expect(await rewardInviter(store(), user!.id)).toBe(false);
    expect(await topupLeft(store(), inviter.id)).toBe(REWARD_PAGES);
    // An account nobody invited rewards nobody.
    const plain = await createTestUser('buyer-b@spine.test');
    expect(await rewardInviter(store(), plain.id)).toBe(false);
  });

  it('rewards an account for five purchases and no more, and invites each account once', async () => {
    const inviter = await createTestUser('inviter-c@spine.test');
    const token = inviteToken(inviter.id);
    const invited = [];
    for (let i = 0; i < MAX_REWARDED + 2; i++) invited.push((await register(token, `10.8.2.${i}`)).user!);
    expect(await Promise.all(invited.map(u => rewardInviter(store(), u.id)))).toEqual([true, true, true, true, true, false, false]);
    expect(await topupLeft(store(), inviter.id)).toBe(MAX_REWARDED * REWARD_PAGES);
    expect(await grantInvitation(store(), token, invited[0]!.id)).toBe(false);
    expect(await topupLeft(store(), invited[0]!.id)).toBe(BONUS_PAGES);
  });

  it('tells an inviter of the rewards on their way only as many as it can still be given, soonest first', async () => {
    const inviter = await createTestUser('inviter-way@spine.test');
    const now = new Date();
    const day = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
    // Seven invited accounts with a plan, bought one a day; the inviter was rewarded twice before.
    for (let i = 0; i < MAX_REWARDED + 2; i++) {
      const buyer = await createTestUser(`buyer-way-${i}@spine.test`);
      await store().invitations.record(buyer.id, inviter.id, day(20));
      await putSubscription(store(), { user_id: buyer.id, provider: 'stripe', customer_id: `cus_way_${i}`, subscription_id: `sub_way_${i}`, interval: 'month', plan: 'premium', status: 'active', founding: false, current_period_end: new Date(now.getTime() + 20 * 86_400_000).toISOString(), cancel_scheduled: false, updated_at: now.toISOString(), started_at: day(i + 1) });
      expect(await store().invitations.markBought(buyer.id, day(i + 1), day(90))).toBe(true);
    }
    await store().usage.aiAdd(inviter.id, 'bonus:rewarded', 2);
    const way = await rewardsOnTheWay(store(), inviter.id, now);
    expect(way).toHaveLength(MAX_REWARDED - 2);
    // The oldest purchase arrives first: bought seven days ago, it arrives in seven.
    expect(way[0]).toBe(new Date(new Date(day(MAX_REWARDED + 2)).getTime() + 14 * 86_400_000).toISOString());
    expect([...way].sort()).toEqual(way);
    // One invited but who has not bought is no reward on its way, and an account past its five is told of none.
    const idle = await createTestUser('inviter-way-idle@spine.test');
    await store().invitations.record((await createTestUser('buyer-way-idle@spine.test')).id, idle.id, day(1));
    expect(await rewardsOnTheWay(store(), idle.id, now)).toEqual([]);
    await store().usage.aiAdd(inviter.id, 'bonus:rewarded', 3);
    expect(await rewardsOnTheWay(store(), inviter.id, now)).toEqual([]);
  });

  it('does not reward a purchase while it is being withdrawn from, nor one withdrawn from and bought again until that one’s days have passed', async () => {
    const inviter = await createTestUser('inviter-withdrawn@spine.test');
    const buyer = await createTestUser('buyer-withdrawn@spine.test');
    const start = Date.now();
    const day = (n: number) => new Date(start + n * 86_400_000);
    const holds = (id: string, from: number, status = 'active') => putSubscription(store(), { user_id: buyer.id, provider: 'stripe', customer_id: 'cus_w', subscription_id: id, interval: 'year', plan: 'premium', status, founding: false, current_period_end: day(from + 365).toISOString(), cancel_scheduled: false, updated_at: day(from).toISOString(), started_at: day(from).toISOString() });
    await store().invitations.record(buyer.id, inviter.id, day(0).toISOString());
    await holds('sub_first', 0);
    await store().invitations.markBought(buyer.id, day(0).toISOString(), day(-90).toISOString());
    // Asked on the thirteenth day; the operator has not paid back yet when the reward's day comes.
    await askWithdrawal(store(), 'w-invited', buyer.id, day(13).toISOString(), 'sub_first');
    expect(await rewardsOnTheWay(store(), inviter.id, day(13))).toEqual([]);
    await rewardDue(store(), day(15));
    expect(await topupLeft(store(), inviter.id)).toBe(0);
    // Paid back, and another plan bought before the hourly work: its own fourteen days are waited for.
    await decideWithdrawal(store(), 'w-invited', { state: 'refunded', refundedMinor: 1, note: null }, day(16).toISOString());
    await holds('sub_again', 16);
    await rewardDue(store(), day(29));
    expect(await topupLeft(store(), inviter.id)).toBe(0);
    expect(await rewardsOnTheWay(store(), inviter.id, day(29))).toEqual([day(30).toISOString()]);
    await rewardDue(store(), day(31));
    expect(await topupLeft(store(), inviter.id)).toBe(REWARD_PAGES);
  });

  it('forgets who invited an account after ninety days, and rewards nobody then', async () => {
    const inviter = await createTestUser('inviter-d@spine.test');
    const invitee = await createTestUser('invitee-d@spine.test');
    const long = new Date(Date.now() - (LINK_DAYS + 1) * 86_400_000);
    await store().invitations.record(invitee.id, inviter.id, long.toISOString());
    expect(await rewardInviter(store(), invitee.id)).toBe(false);
    expect(await topupLeft(store(), inviter.id)).toBe(0);
    // The sweep forgets what nobody bought for.
    await store().invitations.record(invitee.id, inviter.id, long.toISOString());
    expect(await store().invitations.sweep(new Date(Date.now() - LINK_DAYS * 86_400_000).toISOString())).toBeGreaterThanOrEqual(1);
    expect(await store().invitations.take(invitee.id, '1970-01-01T00:00:00.000Z')).toBeNull();
  });

  it('deletes a link nobody bought by once ninety days have passed, on the hour', async () => {
    const inviter = await createTestUser('inviter-old@spine.test');
    const invitee = await createTestUser('invitee-old@spine.test');
    const made = new Date();
    await store().invitations.record(invitee.id, inviter.id, made.toISOString());
    // Within the ninety days the row stays: a second note of it is refused.
    await rewardDue(store(), new Date(made.getTime() + (LINK_DAYS - 1) * 86_400_000));
    expect(await store().invitations.record(invitee.id, inviter.id, made.toISOString())).toBe(false);
    // Past them the hourly work deletes it, with no other account being made.
    await rewardDue(store(), new Date(made.getTime() + (LINK_DAYS + 1) * 86_400_000));
    expect(await store().invitations.record(invitee.id, inviter.id, made.toISOString())).toBe(true);
  });

  it('is gone with either account', async () => {
    const inviter = await createTestUser('inviter-e@spine.test');
    const invitee = await createTestUser('invitee-e@spine.test');
    const other = await createTestUser('invitee-e2@spine.test');
    const now = new Date().toISOString();
    await store().invitations.record(invitee.id, inviter.id, now);
    await store().invitations.record(other.id, inviter.id, now);
    await store().users.delete(invitee.id);
    expect(await store().invitations.take(invitee.id, '1970-01-01T00:00:00.000Z')).toBeNull();
    await store().users.delete(inviter.id);
    expect(await store().invitations.take(other.id, '1970-01-01T00:00:00.000Z')).toBeNull();
  });

  it('adds the pages to what the free plan keeps, for both sides, and nothing for a top-up', async () => {
    const inviter = await createTestUser('inviter-f@spine.test');
    const { user } = await register(inviteToken(inviter.id), '10.8.3.1');
    expect(await keptBonus(store(), user!.id)).toBe(BONUS_PAGES);
    await rewardInviter(store(), user!.id);
    expect(await keptBonus(store(), inviter.id)).toBe(REWARD_PAGES);
    expect(await keptBonus(store(), (await createTestUser('nobody-f@spine.test')).id)).toBe(0);
  });

  it('refuses a link that is not ours, one of the account itself, and one of an account that is gone', async () => {
    const inviter = await createTestUser('inviter-g@spine.test');
    const other = await createTestUser('invitee-g@spine.test');
    expect(inviterOf(`${inviter.id}.${'0'.repeat(24)}`)).toBeNull();
    expect(inviterOf(inviteToken(inviter.id))).toBe(inviter.id);
    expect(inviterOf(undefined)).toBeNull();
    expect(await grantInvitation(store(), `${inviter.id}.${'0'.repeat(24)}`, other.id)).toBe(false);
    expect(await grantInvitation(store(), inviteToken(inviter.id), inviter.id)).toBe(false);
    expect(await grantInvitation(store(), inviteToken('no-such-account'), other.id)).toBe(false);
    expect(await topupLeft(store(), inviter.id) + await topupLeft(store(), other.id)).toBe(0);
    // A link that is bad does not stop an account from being made.
    expect((await register('garbage', '10.8.4.1')).r.statusCode).toBe(200);
  });
});
