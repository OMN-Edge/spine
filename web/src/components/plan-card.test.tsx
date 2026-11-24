import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { BillingView } from '../api';
import PlanCard from './PlanCard';

/**
 * The account's plan tile, in each state it must handle. What the plan is comes from the server; the card, the cancelling and the invoices are the
 * provider's page, which the buttons open where the person asked (`api.billing.portal`). Nothing here is drawn for an instance with no plans.
 */
const shown = vi.hoisted(() => ({ view: null as BillingView | null }));
vi.mock('../billing', async importOriginal => ({ ...(await importOriginal<typeof import('../billing')>()), useBilling: () => shown.view }));

Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '', origin: 'https://spine.example' } },
});

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const draw = (view: BillingView) => { shown.view = view; return text(renderToStaticMarkup(<MemoryRouter><PlanCard /></MemoryRouter>)); };

const paid = (sub: Partial<NonNullable<BillingView['subscription']>> = {}, extra: Partial<BillingView> = {}): BillingView => ({
  enabled: true, plan: 'premium', can_manage: true,
  subscription: { status: 'active', interval: 'month', founding: false, ends_at: null, renews_at: '2026-12-15T00:00:00.000Z', provider: 'stripe', ...sub },
  ...extra,
});
const ACTIONS = ['Change plan', 'Manage subscription'];

describe('the plan tile', () => {
  it('shows nothing where there are no plans', () => {
    expect(draw({ enabled: false })).toBe('');
  });

  it('offers an account that pays two ways on: the plans, to change, and the provider’s page, for the card and cancelling', () => {
    const page = draw(paid());
    for (const action of ACTIONS) expect(page).toContain(action);
    expect(page).toContain('Renews on');
    expect(page).not.toContain('did not go through');
    expect(page).not.toContain('Premium for');
  });

  it('says when the plan will end, and offers no change of a plan that is ending', () => {
    const page = draw(paid({ ends_at: '2026-12-15T00:00:00.000Z', renews_at: null }));
    expect(page).toContain('Your subscription ends on');
    expect(page).not.toContain('Change plan');
    expect(page).toContain('Manage subscription');
  });

  it('says a payment did not go through, and puts the card first', () => {
    const page = draw(paid({ status: 'past_due' }));
    expect(page).toContain('Your last payment did not go through');
    expect(page.indexOf('Update payment method')).toBeLessThan(page.indexOf('Manage subscription'));
    expect(draw(paid())).not.toContain('Update payment method');
  });

  it('offers no payment actions to a plan the operator granted or a seat in someone else\'s plan', () => {
    for (const view of [paid({ provider: 'operator', ends_at: '2027-01-01T00:00:00.000Z', renews_at: null }, { can_manage: false }), paid({}, { can_manage: false, seat: 'member' })]) {
      const page = draw(view);
      for (const action of ACTIONS) expect(page).not.toContain(action);
    }
  });

  const prices = { currency: 'EUR', essential: { year: 24.9, month: 2.49 }, premium: { year: 49, month: 4.99 }, founding: { year: 39 } };
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
  const html = (view: BillingView) => { shown.view = view; return renderToStaticMarkup(<MemoryRouter><PlanCard /></MemoryRouter>); };
  /** The class of the link to the plans, whatever order the attributes are written in. */
  const plansLink = (markup: string) => /<a([^>]*href="\/plans"[^>]*)>Choose a plan<\/a>/.exec(markup)?.[1]?.match(/class="([^"]*)"/)?.[1] ?? null;

  it('does not sell on the first days of the trial: it shows the days left and one quiet way to the plans', () => {
    const view = { enabled: true, plan: 'trial', trial_ends_at: inDays(87), can_manage: false, subscription: null, essential: true, prices, founding_left: 12 } as BillingView;
    const page = draw(view);
    expect(page).toContain('Your trial: 87 days left.');
    expect(page).toContain('Choose a plan');
    expect(page).not.toContain('Premium for');
    expect(plansLink(html(view))).toMatch(/^rounded border/);
    for (const action of ACTIONS) expect(page).not.toContain(action);
  });

  it('draws a usage bar with a thin fill at zero, so an empty meter is told from a missing one', () => {
    const meter = { used: 0, allowance: 50 } as never;
    shown.view = { enabled: true, plan: 'trial', trial_ends_at: inDays(87), can_manage: false, subscription: null, essential: true, prices, founding_left: 12, ai: { period: 'trial', reading: { used: 0, allowance: 100 } as never, chat: meter, translation: meter } } as never;
    expect(renderToStaticMarkup(<MemoryRouter><PlanCard /></MemoryRouter>)).toContain('width:1.5%');
  });

  it('makes the way to the plans the main button once the trial is nearly over, and on the free plan, and sells nothing on the card itself', () => {
    for (const view of [{ enabled: true, plan: 'trial', trial_ends_at: inDays(10), can_manage: false, subscription: null, essential: true, prices, founding_left: 12 }, { enabled: true, plan: 'free', can_manage: false, subscription: null, prices, founding_left: 0 }] as BillingView[]) {
      expect(plansLink(html(view))).toMatch(/bg-brand-600/);
      expect(draw(view)).not.toContain('Premium for');
    }
  });

  it('sends a top-up to the checkout, not to the provider', () => {
    const view = paid({}, { prices: { ...prices, addons: { page_topup: 19.99 } }, addons: { page_topup: { buyable: true, pages_left: 3 } } });
    expect(html(view)).toContain('href="/checkout?addon=page_topup"');
  });

  it('writes an amount on the plans page as the pricing page does', async () => {
    const { PricingPage } = await import('../pages/Pricing');
    const { default: Plans } = await import('../pages/Plans');
    const options = { registration: 'open' as const, instance: 'public' as const, billing: true, waitlist: false };
    const pricing = text(renderToStaticMarkup(<MemoryRouter><PricingPage pricing={{ enabled: true, prices, essential: true, founding_left: 12 }} authenticated={false} options={options} /></MemoryRouter>));
    shown.view = { enabled: true, plan: 'free', can_manage: false, subscription: null, essential: true, prices, founding_left: 0 } as BillingView;
    const plans = text(renderToStaticMarkup(<MemoryRouter><Plans /></MemoryRouter>));
    for (const shownAmount of ['€24.90', '€49']) { expect(pricing).toContain(shownAmount); expect(plans).toContain(shownAmount); }
    expect(plans).not.toContain('€49.00');
  });

});
