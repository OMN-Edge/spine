import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AccountsStore } from 'spine-core/store/types.js';
import { subscriptionEntitles } from 'spine-core/billing/plans.js';
import { addExtraPages } from './addons.js';
import { logFailure } from '../failure.js';
import { utcDay } from './window.js';

/**
 * The invitation bonus (the marketing plan): a person invited by a link gets 10 more pages when they make an account, once, and the account that invited them gets 50
 * two weeks after that person first buys a plan (Essential, Premium, Family or the founding one: a top-up alone is not a plan), if they still have it, for at most 5 of them:
 * a purchase withdrawn within its fourteen days rewards nobody (SECURITY.md S-79). The pages are the same as a top-up's
 * (`addons.ts`): used once the month's are, and they do not run out with the month; on the free plan they also raise the pages kept (`keptLimit`), so what they read can be kept.
 *
 * **Who invited whom is kept only until it is used.** The link carries the inviter's id and a signature only this server can make (`inviteToken`). On making the account the server
 * checks it, gives the invitee their pages and keeps the inviter's id on the invitee's account (`store.invitations`). The first time that account buys a plan the row notes the day;
 * once the withdrawal window after it has passed the hourly work takes and deletes the row, and rewards the inviter if the plan still stands; a row nobody bought by is forgotten
 * after 90 days, and a row goes with either account. Nobody is told who bought: the inviter's count only goes up. The link is not
 * secret and can be passed on; what bounds it is the once and the five, which cost at most 250 pages for one account and 10 for another.
 */
export const BONUS_PAGES = 10;
/** What the inviter gets when the person they invited buys a plan. */
export const REWARD_PAGES = 50;
export const MAX_REWARDED = 5;
/** How long a link waits for a purchase. */
export const LINK_DAYS = 90;
/** How long a reward waits after the purchase: the fourteen days a buyer may withdraw in (docs/legal/refunds.md). */
export const REWARD_AFTER_DAYS = 14;
const RECEIVED = 'bonus:received';
const REWARDED = 'bonus:rewarded';
/** The pages the invitations gave an account, which the free plan keeps over its own limit. */
const KEPT = 'bonus:kept';

const mac = (userId: string) => createHmac('sha256', process.env.SESSION_SECRET ?? '').update(`invite\0${userId}`, 'utf8').digest('hex').slice(0, 24);
/** What an invitation link carries: the account that invites and a signature. */
export const inviteToken = (userId: string): string => `${userId}.${mac(userId)}`;
export function inviterOf(token: unknown): string | null {
  if (typeof token !== 'string' || token.length > 120) return null;
  const dot = token.lastIndexOf('.');
  if (dot < 1) return null;
  const id = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), 'utf8');
  const expected = Buffer.from(mac(id), 'utf8');
  return given.length === expected.length && timingSafeEqual(given, expected) ? id : null;
}

/** The pages an account may keep over its plan's limit, because of its invitations: the invitee's pages and what the inviter was rewarded. */
export const keptBonus = (store: AccountsStore, user: string): Promise<number> => store.usage.aiUsed(user, KEPT);

const daysBefore = (at: Date, days: number): string => new Date(at.getTime() - days * 86_400_000).toISOString();

/** Gives the invitee their pages, if the token is good, the inviter is another account that exists and the invitee has not had one, and keeps who invited them until they buy. Answers whether it did. */
export async function grantInvitation(store: AccountsStore, token: unknown, inviteeId: string, now: Date = new Date()): Promise<boolean> {
  const inviterId = inviterOf(token);
  if (!inviterId || inviterId === inviteeId || !(await store.users.findById(inviterId)) || !(await store.users.findById(inviteeId))) return false;
  if ((await store.usage.aiAdd(inviteeId, RECEIVED, 1)) !== 1) return false;
  await store.invitations.sweep(daysBefore(now, LINK_DAYS));
  await store.invitations.record(inviteeId, inviterId, now.toISOString());
  await addExtraPages(store, inviteeId, BONUS_PAGES);
  await store.usage.aiAdd(inviteeId, KEPT, BONUS_PAGES);
  await store.metrics.bump('invitation_bonus', utcDay(now)).catch(logFailure('counting an invitation bonus'));
  return true;
}

/** An account bought a plan: if someone invited it, the day is noted, and its inviter is rewarded by `rewardDue` once the withdrawal window has passed. */
export async function noteInviteePurchase(store: AccountsStore, buyerId: string, now: Date = new Date()): Promise<boolean> {
  return store.invitations.markBought(buyerId, now.toISOString(), daysBefore(now, LINK_DAYS));
}

/**
 * The day an invited account's purchase is past the days it may be withdrawn in: those of the plan it has now, where it bought another since the first. Null while it has no
 * plan, or has asked to withdraw and has not been paid back yet (SECURITY.md S-136).
 */
async function standsFrom(store: AccountsStore, buyerId: string, boughtAt: string, now: Date): Promise<Date | null> {
  const [sub, withdrawing] = await Promise.all([store.billing.get(buyerId), store.billing.openWithdrawalOf(buyerId)]);
  if (withdrawing || !subscriptionEntitles(sub, now)) return null;
  const from = sub?.started_at && sub.started_at > boughtAt ? sub.started_at : boughtAt;
  return new Date(Date.parse(from) + REWARD_AFTER_DAYS * 86_400_000);
}

/**
 * The hourly work: each invited account whose purchase is past the withdrawal window. Its inviter is rewarded if it still has the plan it bought (one withdrawn, or
 * ended, rewards nobody); either way the row is gone. A link nobody bought by in ninety days is forgotten here too, on the hour and not when the next invited account
 * happens to be made: the privacy notice says it is deleted then. Answers how many were rewarded.
 */
export async function rewardDue(store: AccountsStore, now: Date = new Date()): Promise<number> {
  await store.invitations.sweep(daysBefore(now, LINK_DAYS));
  let rewarded = 0;
  for (const buyerId of await store.invitations.due(daysBefore(now, REWARD_AFTER_DAYS))) {
    // Being withdrawn from: it waits for that to be done, and then has no plan.
    if (await store.billing.openWithdrawalOf(buyerId)) continue;
    // The purchase noted is past its days already; what is left to see is whether the plan it has now is.
    const from = await standsFrom(store, buyerId, new Date(0).toISOString(), now);
    if (!from) await store.invitations.take(buyerId, daysBefore(now, LINK_DAYS));
    else if (from <= now && (await rewardInviter(store, buyerId, now))) rewarded++;
  }
  return rewarded;
}

/**
 * The rewards an account is waiting for, as the day each arrives (the purchase's day and the withdrawal window), soonest first: what its invitation card shows, so
 * that the two weeks are a date and not a silence. Only those that will be given: a purchase whose plan no longer stands is left out, and so is one past the five.
 * A day, never who bought.
 */
export async function rewardsOnTheWay(store: AccountsStore, inviterId: string, now: Date = new Date()): Promise<string[]> {
  const room = MAX_REWARDED - (await store.usage.aiUsed(inviterId, REWARDED));
  if (room <= 0) return [];
  const waiting = await store.invitations.awaitedBy(inviterId);
  const standing: string[] = [];
  for (const { buyerId, boughtAt } of waiting) {
    if (standing.length >= room) break;
    const from = await standsFrom(store, buyerId, boughtAt, now);
    if (from) standing.push(from.toISOString());
  }
  return standing.sort();
}

/** Rewards the account's inviter now, once, and forgets the link. Answers whether it rewarded. A fifth reward is the last. */
export async function rewardInviter(store: AccountsStore, buyerId: string, now: Date = new Date()): Promise<boolean> {
  const inviterId = await store.invitations.take(buyerId, daysBefore(now, LINK_DAYS));
  if (!inviterId || !(await store.users.findById(inviterId))) return false;
  if ((await store.usage.aiAdd(inviterId, REWARDED, 1)) > MAX_REWARDED) return false;
  await addExtraPages(store, inviterId, REWARD_PAGES);
  await store.usage.aiAdd(inviterId, KEPT, REWARD_PAGES);
  await store.metrics.bump('invitation_reward', utcDay(now)).catch(logFailure('counting an invitation reward'));
  return true;
}
