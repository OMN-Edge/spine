import type { AccountsStore } from 'spine-core/store/types.js';
import { COUNTS, FOUNDING_LIMIT, PAST_DUE_GRACE_DAYS, linkKey, meterKey, subscriptionEntitles, trialEnd, type Count } from 'spine-core/billing/plans.js';
import { awaitsProvider } from 'billing-service/domain/events.js';
import { loadPrices } from '../billing/catalog.js';
import { needsDetails } from '../billing/config.js';
import { renewalOf } from '../billing/renewal.js';
import { withdrawalOf } from '../billing/withdrawal.js';
import type { Priced } from './products.js';
import { liveSharesFor, vaultBytesFor } from './entitlements.js';
import { importGrant, pagesAllowed } from './carry.js';
import { TOTALS, totalKey } from './totals.js';
import { standingOf } from './seat.js';
import { BONUS_PAGES, MAX_REWARDED, REWARD_PAGES, inviteToken, keptBonus, rewardsOnTheWay } from './invitations.js';
import { mayBuy, topupLeft } from './addons.js';

/** The day a plan whose payment is failing stops giving what it gives, unless the payment goes through first: the grace after the period's end (`subscriptionEntitles`). */
function stopsAt(sub: { status: string; current_period_end: string | null }): string | null {
  if (sub.status !== 'past_due' || !sub.current_period_end) return null;
  return new Date(Date.parse(sub.current_period_end) + PAST_DUE_GRACE_DAYS * 86_400_000).toISOString();
}

/**
 * What the account page shows of the signed-in account's plan (`GET /api/billing`): the plan and its seat, what it has used of each allowance and
 * what it may change. Only reads: asking the provider for a purchase whose message is late is the route's to do first. Null for an account that is
 * not there (any more).
 */
export async function planView(store: AccountsStore, userId: string, config: Priced, now: Date) {
  const user = await store.users.findById(userId);
  // A seat in another's plan has that plan, and its allowances are the plan's, counted in a pool under the account that pays, with each account
  // held to a cap of its own (SECURITY.md M-52).
  const standing = user ? await standingOf(store, userId, now) : null;
  if (!user || !standing) return null;
  const sub = await store.billing.get(userId);
  const e = standing.entitlements;
  const pooled = standing.seat !== 'none';
  // A count a person sees: what the plan (or the account) has used, and the allowance, or none (null) where only adding is limited and using is not.
  const finite = (n: number) => (Number.isFinite(n) ? n : null);
  const read = async (meter: Count) => {
    const own = await store.usage.aiUsed(userId, meterKey(meter, e, now));
    const plan = pooled ? await store.usage.aiUsed(standing.holder, meterKey(meter, e, now, true)) : own;
    // The one-off import is for a yearly plan only (`plans/carry.ts`): a monthly plan shows none.
    const grant = (n: number) => (meter === 'import' ? importGrant(n, standing.subscription?.interval ?? null) : n);
    const cap = e.memberCap ? finite(grant(e.memberCap[meter])) : null;
    // The pages carry from month to month on a paid plan: the allowance is what can be added by the end of this month, and `monthly` what each month adds.
    const carries = meter === 'pages' && e.carryMonths > 1 && e.aiPeriod === 'month';
    const allowance = carries ? await pagesAllowed(store, pooled ? standing.holder : userId, e, e.allowance.pages, now, pooled) : finite(grant(e.allowance[meter]));
    const ownCap = carries && e.memberCap ? await pagesAllowed(store, userId, e, e.memberCap.pages, now, false) : cap;
    return {
      used: plan,
      allowance,
      ...(carries ? { monthly: e.allowance.pages } : {}),
      ...(ownCap !== null ? { own_used: own, own_cap: ownCap } : {}),
    };
  };
  // What links send, and what the owner's own devices read: the plan's views and bytes of the month (plans/links.ts).
  const linkUse = async (what: 'views' | 'egress') => store.usage.aiUsed(pooled ? standing.holder : userId, linkKey(what, now, pooled));
  const totals = Object.fromEntries(await Promise.all(TOTALS.map(async c => [c, await store.usage.aiUsed(userId, totalKey(c))] as const)));
  const topup = await topupLeft(store, userId);
  const [meters, vault, shares, vaultLimit, sharesLimit, held, pool, linkViews, linkBytes] = await Promise.all([
    Promise.all(COUNTS.map(async m => [m, await read(m)] as const)).then(Object.fromEntries),
    store.vault.usage(userId),
    store.shared.usage(userId, now.toISOString()),
    vaultBytesFor(userId),
    liveSharesFor(userId),
    store.billing.foundingHeld(),
    pooled ? store.family.pool(standing.holder, now.toISOString()) : Promise.resolve(null),
    linkUse('views'), linkUse('egress'),
  ]);
  // What the next payment will be, as the provider says it (`billing/renewal.ts`): the page names the sum beside the day. The day is the provider's too: until its
  // subscription message has replaced the end a purchase was given for the meantime (`awaitsProvider`), none is said.
  const renewal = sub && subscriptionEntitles(sub, now) ? await renewalOf(config, sub) : null;
  // While pages of a top-up are left, the plan's limit on pages kept does not stop them being added: they were paid for, and each one added is still counted against the
  // top-up by the relay, which refuses once it is used (the vault's bytes stay limited too). Once it is, the limit holds again; nothing kept is ever taken away.
  const kept = e.keptPages;
  const bonus = kept === null ? 0 : await keptBonus(store, userId);
  const limits = kept === null ? { pages: null, pages_bonus: 0, topup_left: 0 } : { pages: topup > 0 ? null : kept + bonus, pages_bonus: bonus, topup_left: topup };
  return {
    enabled: true,
    plan: e.plan,
    seat: standing.seat,
    trial_ends_at: e.plan === 'trial' ? trialEnd(user) : null,
    subscription: sub && subscriptionEntitles(sub, now)
      ? { status: sub.status, interval: sub.interval, founding: sub.founding, ends_at: sub.cancel_scheduled ? stopsAt(sub) ?? sub.current_period_end : null, renews_at: sub.cancel_scheduled || sub.status === 'past_due' || awaitsProvider(sub) ? null : sub.current_period_end, renews_minor: renewal?.minor ?? null, currency: renewal?.currency ?? null, provider: sub.provider, stops_at: stopsAt(sub) }
      : null,
    can_manage: !!sub?.customer_id && sub.provider === config.provider,
    // A plan paused after its payment failed (by the payment provider after its last try, or here once the grace has passed): nothing is given until it is paid, and paying resumes it.
    paused: !!sub && (sub.status === 'paused' || (sub.status === 'past_due' && !subscriptionEntitles(sub, now))) && sub.provider === config.provider && !!sub.subscription_id,
    // Whether a purchase asks for the billing details first (the operator issues the invoices).
    billing_details: needsDetails(config),
    // Whether to offer withdrawing from the purchase (the fourteen days), and until when.
    withdrawal: await withdrawalOf(userId, config),
    // Reading is by the month (the trial's, once); chat and translation are always by the month.
    // What a person sees counted: pages read, questions asked, pages translated, and the archive import. Only adding has an allowance; using is counted.
    ai: { period: e.aiPeriod, reading: meters.pages, chat: meters.messages, translation: meters.translated, import: meters.import },
    // What this account has done in all (never the pool's): pages read for it, questions answered, pages translated.
    totals: totals,
    // Only the free plan limits them: null is no limit, only counted.
    links: { views: { used: linkViews, allowance: finite(e.linkViews) }, bytes: { used: linkBytes, allowance: finite(e.linkBytes) } },
    // On a plan with seats storage and links are the plan's, over all its accounts: what is shown is the plan's, not this account's share of it.
    vault: { used_bytes: pool ? pool.bytes : vault.bytes, limit_bytes: pooled ? Math.min(e.vaultBytes ?? vaultLimit, vaultLimit * standing.entitlements.seats) : vaultLimit },
    // Only the free plan limits how many are live; null is no limit but the instance's.
    shares: { live: pool ? pool.links : shares.bundles, limit: e.liveShares === null ? null : sharesLimit },
    // What is bought once: which of them this account may buy now (and the operator sells), and what is left of it.
    addons: {
      page_topup: { buyable: !!config.addons.pageTopup && mayBuy('page_topup', e.plan), pages_left: topup },
    },
    // The link this account can send: both sides get pages when someone makes an account with it, and it is rewarded for at most `max` of them.
    // `on_the_way`: the day each reward still waiting arrives (a purchase's withdrawal window), never who bought.
    invite: { token: inviteToken(userId), pages: BONUS_PAGES, reward_pages: REWARD_PAGES, rewarded: Math.min(MAX_REWARDED, await store.usage.aiUsed(userId, 'bonus:rewarded')), max: MAX_REWARDED, on_the_way: await rewardsOnTheWay(store, userId) },
    features: { translation: e.translation, chat: e.chat, linking: e.linking, related: e.related, files_export: e.filesExport, approval_mode: e.approvalMode, delegation: e.delegation },
    people: { limit: e.profiles },
    // What the app holds itself to, because the server cannot count into sealed records (`core/src/plan-limits.ts`).
    limits,
    seats: { limit: e.seats },
    prices: await loadPrices(config),
    essential: !!config.essential,
    family: !!config.family,
    founding_left: Math.max(0, FOUNDING_LIMIT - held),
  };
}
