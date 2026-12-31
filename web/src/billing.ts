import { useEffect, useState } from 'react';
import { api, type BillingView } from './api';
import { msg } from './i18n';
import { device } from './core/client';
import { PLANS, type Need, type PaidPlan } from 'spine-core/billing/plans';

/**
 * What the signed-in account's plan is, for the screens that say so. `null` while it is being read, and `{ enabled: false }` on an instance
 * with no plans (self-hosted, private), where nothing here shows. A failed read shows nothing either: the plan is the server's to enforce,
 * so a screen that cannot tell simply does not nudge.
 * `paid`: the page after paying, which asks for it as the payment provider has it.
 */
export function useBilling({ paid = false }: { paid?: boolean } = {}): BillingView | null {
  const [view, setView] = useState<BillingView | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const again = () => setVersion(v => v + 1);
    window.addEventListener(PLAN_CHANGED, again);
    return () => window.removeEventListener(PLAN_CHANGED, again);
  }, []);
  useEffect(() => {
    let live = true;
    api.billing.get({ paid }).then(v => live && setView(v)).catch(() => live && setView({ enabled: false }));
    return () => { live = false; };
  }, [version, paid]);
  return view;
}

/**
 * Where an account stands with a paid plan, for the pages that sell one. `running`: it is paid for and renews, so a higher plan is changed to at once.
 * `ending`: the plan is theirs until a day and then ends (cancelled, or granted by the operator); the server sells nothing over it, so no page offers to.
 */
export function planStanding(billing: BillingView): 'none' | 'running' | 'ending' {
  const sub = billing.subscription;
  if (!sub || !(billing.plan === 'essential' || billing.plan === 'premium' || billing.plan === 'family')) return 'none';
  return sub.provider !== 'operator' && !!sub.interval && !sub.ends_at ? 'running' : 'ending';
}

/**
 * Tells the device's core what the account's plan limits that only the app can count (the number of pages kept), now and whenever the plan
 * changes, so the core refuses what does not fit before it spends anything. A failed read tells it nothing: no limit is the safe side for a person
 * (their records are never made unreachable by a limit), and the server still counts everything that costs money.
 */
export function usePageLimit(enabled: boolean): void {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const again = () => setVersion(v => v + 1);
    window.addEventListener(PLAN_CHANGED, again);
    return () => window.removeEventListener(PLAN_CHANGED, again);
  }, []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api.billing.get().then(v => (live ? followPlan(v) : undefined)).catch(() => undefined);
    return () => { live = false; };
  }, [enabled, version]);
}

/** What the plan let be read when it was last told to the core. Kept outside the hook: the page after paying is drawn without the app's frame, which holds it, and a plan bought there is noticed when the frame is back. */
let gave: string | null = null;
export async function followPlan(v: BillingView): Promise<void> {
  await device.setPlanLimits({ pages: v.enabled ? v.limits?.pages ?? null : null });
  // What the plan lets be read changed here (a plan chosen, a top-up): what waited for it is read now, as its note promised, not at tomorrow's try.
  const key = v.enabled ? `${v.plan}:${v.ai?.reading.allowance}:${v.addons?.page_topup.pages_left ?? 0}` : '';
  if (gave !== null && gave !== key) await api.sourceFiles.retryWaiting({ plan: true });
  gave = key;
}

/** Whether the account's plan has the assistant: yes where there are no plans (self-hosted), no while the plan is not known yet. */
export function assistantInPlan(billing: BillingView | null): boolean {
  if (!billing) return false;
  if (!billing.enabled || !billing.plan) return true;
  return PLANS[billing.plan].chat;
}

const PLAN_CHANGED = 'spine:plan-changed';
/** Something that changes what the plan gives (a seat taken or given up) happened: the screens that show the plan read it again. */
export const planChanged = (): void => { window.dispatchEvent(new Event(PLAN_CHANGED)); };

/**
 * The payment provider's page for the card opens in a tab of its own and comes back to `/billing/returned` there, which says so on this
 * channel: a tab Spine is open in reads the plan again and answers, and the returning tab closes itself (`pages/BillingReturned.tsx`).
 */
export const BILLING_CHANNEL = 'spine-billing';
if (typeof BroadcastChannel !== 'undefined' && typeof window !== 'undefined') {
  const channel = new BroadcastChannel(BILLING_CHANNEL);
  channel.onmessage = (e: MessageEvent) => {
    if ((e.data as { kind?: unknown } | null)?.kind !== 'returned') return;
    planChanged();
    channel.postMessage({ kind: 'here' });
  };
}

/** What the returning tab does once it has said it is back: closed (by itself, or it could not be), it shows where Spine is; with no Spine tab to answer, it is the one. */
export function afterReturn(answered: boolean): 'note' | 'account' { return answered ? 'note' : 'account'; }

/**
 * Opens the provider's page in a tab of its own, made in the click itself (a tab opened after a wait is blocked) and pointed at the page once its address is known.
 * The new tab is not given a way back to this one (`opener`). Where the browser opens no tab, this one goes there.
 */
export async function openProviderPage(start: () => Promise<{ url: string }>): Promise<void> {
  const tab = window.open('about:blank', '_blank');
  if (tab) tab.opener = null;
  try {
    const { url } = await start();
    if (tab) tab.location.href = url; else window.location.assign(url);
  } catch (err) { tab?.close(); throw err; }
}

/** A refusal that comes from the plan, in words the person is told (translated by the caller), or null for any other error. */
export function planRefusal(err: unknown): string | null {
  const text = err instanceof Error ? err.message : '';
  if (/trial.s total for this is used up/i.test(text)) return PLAN_TEXT.trial;
  if (/plan.s AI processing is used up/i.test(text)) return PLAN_TEXT.allowance;
  if (/another live share is not part of the account.s plan/i.test(text)) return PLAN_TEXT.shares;
  if (/approving visitors is not part of the account.s plan/i.test(text)) return PLAN_TEXT.approval;
  if (/the plan.s people are all taken/i.test(text)) return PLAN_TEXT.peopleTaken;
  if (/fair-use limit/i.test(text)) return PLAN_TEXT.fairUse;
  if (/more pages are not part of the account.s plan/i.test(text)) return PLAN_TEXT.pages;
  if (/another person is not part of the account.s plan/i.test(text)) return PLAN_TEXT.people;
  if (/not part of the account.s plan|answered 402/i.test(text)) return PLAN_TEXT.feature;
  return null;
}

/** What a refusal from the plan was about, for the upgrade dialog to offer the plan that gives it (`planFor`), or null where no plan change would help or it cannot tell. */
export function planNeed(err: unknown): Need | null {
  const text = err instanceof Error ? err.message : '';
  if (/plan.s AI processing is used up/i.test(text)) return 'reading';
  if (/another live share is not part of the account.s plan/i.test(text)) return 'shares';
  if (/approving visitors is not part of the account.s plan/i.test(text)) return 'approval';
  if (/more pages are not part of the account.s plan/i.test(text)) return 'pages';
  if (/another person is not part of the account.s plan/i.test(text)) return 'people';
  if (/letting another account in is not part of the account.s plan/i.test(text)) return 'delegation';
  return null;
}

const UPGRADE = 'spine:upgrade';
/** What the upgrade dialog is opened for: something the plan did not give (`need`), or a plan the person chose to move to. */
export type UpgradeRequest = { need: Need } | { plan: PaidPlan; interval: 'month' | 'year' };
/** Opens the upgrade dialog (`UpgradeHost`, drawn once by the app) wherever a limit was met. */
export const requestUpgrade = (request: UpgradeRequest): void => { window.dispatchEvent(new CustomEvent<UpgradeRequest>(UPGRADE, { detail: request })); };
export const onUpgradeRequest = (handler: (request: UpgradeRequest) => void): (() => void) => {
  const listener = (e: Event) => handler((e as CustomEvent<UpgradeRequest>).detail);
  window.addEventListener(UPGRADE, listener);
  return () => window.removeEventListener(UPGRADE, listener);
};

const PLAN_TEXT = {
  trial: msg('You have used all the trial gives for this. Your archive stays visible and you can export it; choose a plan on your account page to go on.'),
  allowance: msg('The AI reading in your plan is used up for now. It starts again next month, or you can upgrade on your account page.'),
  shares: msg('Your plan has one share link at a time. Revoke it, or upgrade on your account page for more.'),
  approval: msg('Approving visitors before they see a link is part of the paid plan. See your account page.'),
  people: msg('Every person your plan allows is already kept. A plan for the family keeps up to six; see your account page.'),
  fairUse: msg('This account has reached its fair-use limit. Contact support.'),
  pages: msg('Your plan keeps a limited number of pages, and that many are kept. Invitations add more, and the paid plans keep as many as you like; see your account page.'),
  peopleTaken: msg('Every person your plan holds is taken, across all the accounts that share it. Remove one, or ask the account that pays about a larger plan.'),
  feature: msg('This is not part of your plan. See the plans on your account page.'),
} as const;

