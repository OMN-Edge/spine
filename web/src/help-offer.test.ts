import { describe, expect, it, vi } from 'vitest';
import { assistantInPlan } from './billing';
import { markOfferSeen, offerSeen } from './components/ChatProvider';
import type { BillingView } from './api';

/** The assistant's offer of help on the grouping page: only where the plan has the assistant, and once for an upload. */
describe('the offer of help', () => {
  it('is made where the plan has the assistant, or where there are no plans, and not on the free plan or before the plan is known', () => {
    expect(assistantInPlan({ enabled: true, plan: 'trial' } as BillingView)).toBe(true);
    expect(assistantInPlan({ enabled: true, plan: 'essential' } as BillingView)).toBe(true);
    expect(assistantInPlan({ enabled: false } as BillingView)).toBe(true);
    expect(assistantInPlan({ enabled: true, plan: 'free' } as BillingView)).toBe(false);
    expect(assistantInPlan(null)).toBe(false);
  });

  it('is made once for an upload on this device', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    expect(offerSeen('u-1')).toBe(false);
    markOfferSeen('u-1');
    expect(offerSeen('u-1')).toBe(true);
    expect(offerSeen('u-2')).toBe(false);
  });

});
