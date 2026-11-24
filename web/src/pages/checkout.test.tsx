import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { BillingView } from '../api';
import { itemOf } from './Checkout';
import { arrived } from './CheckoutDone';

/** The buy flow's pages: what the checkout's address names, when a purchase has reached the account, and what the plans page offers in each state of an account. */
const shown = vi.hoisted(() => ({ view: null as BillingView | null }));
vi.mock('../billing', async importOriginal => ({ ...(await importOriginal<typeof import('../billing')>()), useBilling: () => shown.view }));
Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '', origin: 'https://spine.example' } },
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

describe('the checkout’s address', () => {
  it('names a plan and its period (yearly unless monthly is said), or the page top-up, and nothing else', () => {
    expect(itemOf(new URLSearchParams('plan=family&interval=month'))).toEqual({ plan: 'family', interval: 'month' });
    expect(itemOf(new URLSearchParams('plan=premium'))).toEqual({ plan: 'premium', interval: 'year' });
    expect(itemOf(new URLSearchParams('addon=page_topup&plan=premium'))).toEqual({ addon: 'page_topup' });
    expect(itemOf(new URLSearchParams('plan=gold'))).toBeNull();
    expect(itemOf(new URLSearchParams(''))).toBeNull();
  });
});

describe('the page after paying', () => {
  const base = { enabled: true } as BillingView;
  it('has a plan once the provider bills one, and a top-up once its pages are there, and not before', () => {
    expect(arrived('plan', null)).toBe(false);
    expect(arrived('plan', { ...base, plan: 'trial', subscription: null })).toBe(false);
    expect(arrived('plan', { ...base, plan: 'premium', subscription: { provider: 'stripe' } as never })).toBe(true);
    expect(arrived('plan', { ...base, plan: 'premium', subscription: { provider: 'operator' } as never })).toBe(false); // a grant is not this payment
    expect(arrived('page_topup', { ...base, plan: 'premium', addons: { page_topup: { buyable: true, pages_left: 0 } } })).toBe(false);
    expect(arrived('page_topup', { ...base, plan: 'premium', addons: { page_topup: { buyable: true, pages_left: 100 } } })).toBe(true);
  });
});

describe('the plans page', () => {
  const prices = { currency: 'EUR', essential: { year: 24.9, month: 2.49 }, premium: { year: 49, month: 4.99 }, founding: { year: 39 }, family: { year: 89, month: 8.99 }, addons: { page_topup: 19.99 } };
  const draw = async (view: Partial<BillingView>) => {
    shown.view = { enabled: true, essential: true, family: true, prices, founding_left: 0, ...view } as BillingView;
    const { default: Plans } = await import('./Plans');
    return renderToStaticMarkup(<MemoryRouter><Plans /></MemoryRouter>);
  };
  const sub = (plan: 'essential' | 'premium' | 'family', interval: 'month' | 'year') => ({ plan, subscription: { status: 'active', interval, founding: false, ends_at: null, renews_at: null, provider: 'stripe' as const } });

  it('sends each plan to the checkout for the period chosen, yearly first, with the founding price while places are left', async () => {
    const html = await draw({ plan: 'trial', subscription: null, trial_ends_at: new Date(Date.now() + 30 * 86_400_000).toISOString(), founding_left: 5 });
    for (const p of ['essential', 'premium', 'family']) expect(html).toContain(`href="/checkout?plan=${p}&amp;interval=year"`);
    expect(text(html)).toContain('Founding price');
    expect(text(html)).toContain('€39');
    expect(text(html)).toContain('You are on the free trial, 30 days left.');
    expect(text(html)).toContain('on a plan only'); // the top-up is not for the trial
  });

  it('marks the plan a subscriber has, changes to a higher one in place, and says a smaller one is chosen when this one ends', async () => {
    const html = text(await draw({ ...sub('premium', 'year'), addons: { page_topup: { buyable: true, pages_left: 0 } } }));
    expect(html).toContain('Your plan');
    expect(html).toContain('Change to Family');
    expect(html).toContain('Choose it when your plan ends');
    expect(html).not.toContain('Choose Essential');
    const raw = await draw({ ...sub('premium', 'year'), addons: { page_topup: { buyable: true, pages_left: 0 } } });
    expect(raw).toContain('href="/checkout?addon=page_topup"');
    expect(raw).not.toContain('href="/checkout?plan=');
  });

  it('offers nothing to buy to a seat in someone else’s plan, and says who chooses', async () => {
    const html = text(await draw({ ...sub('family', 'year'), seat: 'member' }));
    expect(html).toContain('the account that pays for it chooses the plan');
    expect(html).not.toContain('Change to');
    expect(html).not.toContain('Choose ');
  });

  it('says so where plans are not sold', async () => {
    expect(text(await draw({ enabled: false, prices: null }))).toContain('Plans are not sold on this Spine.');
  });
});
