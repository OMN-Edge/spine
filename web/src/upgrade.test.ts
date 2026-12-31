import { describe, expect, it } from 'vitest';
import { planNeed } from './billing';
import { upgradeChoice, upgradeTitle } from './components/UpgradeDialog';
import type { BillingView } from './api';

/** Which refusal opens the upgrade dialog for what, and what the dialog offers an account: change its subscription now, buy one, ask the account that pays. */
describe('a refusal from the plan', () => {
  it('names what was asked for, so the plan that gives it can be offered', () => {
    expect(planNeed(new Error('another person is not part of the account’s plan'))).toBe('people');
    expect(planNeed(new Error('another live share is not part of the account’s plan'))).toBe('shares');
    expect(planNeed(new Error('approving visitors is not part of the account’s plan'))).toBe('approval');
    expect(planNeed(new Error('the plan’s AI processing is used up'))).toBe('reading');
    expect(planNeed(new Error('letting another account in is not part of the account’s plan'))).toBe('delegation');
    // Every person the plan holds is taken: a bigger plan is not what helps.
    expect(planNeed(new Error('the plan’s people are all taken'))).toBe(null);
    expect(planNeed(new Error('network down'))).toBe(null);
  });
});

describe('what the upgrade dialog offers', () => {
  const view = (over: Partial<BillingView>): BillingView => ({ enabled: true, plan: 'premium', seat: 'none', subscription: { status: 'active', interval: 'month', founding: false, ends_at: null, renews_at: '2026-12-01T00:00:00Z', provider: 'payments' }, ...over } as BillingView);

  it('changes a Premium subscription to Family now, on its own interval, to add a person', () => {
    expect(upgradeChoice({ need: 'people' }, view({}))).toEqual({ target: 'family', interval: 'month', mode: 'change' });
  });

  it('opens a checkout where there is no subscription, yearly by default', () => {
    expect(upgradeChoice({ need: 'translation' }, view({ plan: 'free', subscription: null }))).toEqual({ target: 'premium', interval: 'year', mode: 'buy' });
    // A subscription that is ending is not changed: a new one is bought.
    expect(upgradeChoice({ need: 'people' }, view({ subscription: { status: 'active', interval: 'year', founding: false, ends_at: '2026-12-01T00:00:00Z', renews_at: null, provider: 'payments' } })).mode).toBe('buy');
  });

  it('sends a member of a family plan to the account that pays, and says when no plan gives more', () => {
    expect(upgradeChoice({ need: 'reading' }, view({ plan: 'family', seat: 'member' })).mode).toBe('top');
    expect(upgradeChoice({ plan: 'family', interval: 'year' }, view({ seat: 'member' })).mode).toBe('member');
    expect(upgradeChoice({ need: 'people' }, view({ plan: 'family' }))).toMatchObject({ target: null, mode: 'top' });
  });

  it('offers a trial whose pages are used up the least paid plan, not “the most there is”', () => {
    expect(upgradeChoice({ need: 'reading' }, view({ plan: 'trial', subscription: null }))).toEqual({ target: 'essential', interval: 'year', mode: 'buy' });
  });

  it('heads the box with what is offered, and with what was done once the change is made', () => {
    const t = (words: string, values: Record<string, string | number> = {}) => words.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k]));
    expect(upgradeTitle(t, { plan: 'family', interval: 'year' }, 'family', false)).toBe('Change to Family');
    expect(upgradeTitle(t, { plan: 'family', interval: 'year' }, 'family', true)).toBe('You now have Family');
    expect(upgradeTitle(t, { need: 'people' }, 'family', false)).toBe('Add another person');
    expect(upgradeTitle(t, { need: 'people' }, 'family', true)).toBe('You now have Family');
  });

  it('takes a plan and an interval the person chose on the plan card as they are', () => {
    expect(upgradeChoice({ plan: 'premium', interval: 'year' }, view({}))).toEqual({ target: 'premium', interval: 'year', mode: 'change' });
  });
});
