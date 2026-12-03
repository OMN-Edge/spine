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

describe('the checkout', () => {
  const view = (extra: Partial<BillingView>) => ({ enabled: true, essential: true, family: true, prices: { currency: 'EUR', premium: { year: 49, month: 4.99 }, founding: { year: 39 } }, ...extra }) as BillingView;
  const draw = async (at: string, extra: Partial<BillingView>) => {
    shown.view = view(extra);
    const { default: Checkout } = await import('./Checkout');
    return text(renderToStaticMarkup(<MemoryRouter initialEntries={[at]}><Checkout /></MemoryRouter>));
  };

  it('sells no plan over one that is ending: it says until when the plan is theirs and how to keep it', async () => {
    const html = await draw('/checkout?plan=premium&interval=year', { plan: 'family', subscription: { status: 'active', interval: 'year', founding: false, ends_at: '2027-11-28T00:00:00.000Z', renews_at: null, provider: 'stripe' } });
    expect(html).toContain('Family is yours until 28 Nov 2027 and then ends.');
    expect(html).toContain('Keep Family');
    expect(html).not.toContain('Continue to payment');
    expect(html).not.toContain('See what the change costs');
  });

  it('shows what is bought before the form on a phone, has one filled button, and no empty ring on the sheet', async () => {
    shown.view = view({ plan: 'trial', subscription: null });
    const { default: Checkout, OrderHead } = await import('./Checkout');
    const raw = renderToStaticMarkup(<MemoryRouter initialEntries={['/checkout?plan=essential&interval=month']}><Checkout /></MemoryRouter>);
    // The head of the order comes before the billing details, and is the phone's only (the sheet itself is beside the form on a wide screen).
    expect(raw.indexOf('md:hidden')).toBeGreaterThan(-1);
    expect(raw.indexOf('md:hidden')).toBeLessThan(raw.indexOf('Billing details'));
    expect(/<p class="[^"]*md:hidden[^"]*">.*?<\/p>/.exec(raw)?.[0]).toContain('Essential, monthly');
    expect(text(renderToStaticMarkup(<OrderHead what="Essential, monthly" today="€2.49" />))).toContain('Essential, monthly Today €2.49');
    expect(raw).not.toContain('border-brass');
    expect(/<button[^>]*class="([^"]*)"[^>]*>Continue to payment<\/button>/.exec(raw)?.[1]).toContain('bg-brand-600');
    expect(raw).not.toContain('bg-sheet-ink');
  });

  it('writes the address an account holds as the invoice will: the county by its name, a sector for Bucharest', async () => {
    const { HeldDetails } = await import('./Checkout');
    const shownAs = (d: Parameters<typeof HeldDetails>[0]['d']) => text(renderToStaticMarkup(<HeldDetails d={d} />));
    const cluj = shownAs({ name: 'Maria Exemplu', country: 'RO', county: 'CJ', city: 'Cluj-Napoca', address: 'Str. Exemplu 1', postalCode: '400001' });
    expect(cluj).toContain('Str. Exemplu 1, 400001 Cluj-Napoca, Cluj, Romania');
    expect(cluj).not.toContain('CJ');
    expect(shownAs({ name: 'Maria Exemplu', country: 'RO', county: 'B', sector: '3', city: 'București', address: 'Str. Exemplu 1' })).toContain('Str. Exemplu 1, București, Sector 3, Romania');
    expect(shownAs({ name: 'Ana Test', country: 'FR', city: 'Lyon', address: '1 Rue de Test' })).toContain('1 Rue de Test, Lyon, France');
  });

  it('says a refusal in the page’s own words, never the server’s English', async () => {
    const { checkoutProblem } = await import('./Checkout');
    const { ApiError } = await import('../api');
    expect(checkoutProblem(new ApiError('this account already has a plan; change it from the billing page', 409, 'already_subscribed'), 'fallback')).toBe('You already have a plan. Change it on the plans page.');
    expect(checkoutProblem(new ApiError('the last payment did not go through and may still be tried again', 409, 'payment_owed'), 'fallback')).toMatch(/^Your last payment did not go through and may still be tried again\./);
    expect(checkoutProblem(new ApiError('this is not for the account’s plan', 409, 'plan_not_offered'), 'fallback')).toBe('This is not sold for your account.');
    expect(checkoutProblem(new ApiError('upstream said no', 502), 'fallback')).toBe('fallback');
    expect(checkoutProblem(new Error('Failed to fetch'), 'fallback')).toBe('fallback');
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
    // The founding price stands beside the price it lowers, struck, and named for someone who does not see the stroke.
    expect(html).toMatch(/<s [^>]*><span class="sr-only">Usual price: <\/span>€49<\/s>/);
    expect((await draw({ plan: 'trial', subscription: null, founding_left: 0 }))).not.toContain('<s ');
  });

  it('gives each plan the same things in the same order, so the rows compare, and says what the year adds', async () => {
    const html = await draw({ plan: 'free', subscription: null });
    const rows = [...html.matchAll(/<li class="grid [^"]*">([\s\S]*?)<\/ul>/g)].map(m => [...m[1].matchAll(/<li[^>]*>([^<]*)<\/li>/g)].map(c => c[1].replace(/&#x27;|’/g, "'")));
    expect(rows.map(r => r.slice(0, 5))).toEqual([
      ['10 pages a month', 'Questions about your records', 'No translation', '2 GB', '1 person'],
      ['30 pages a month', 'Questions about your records', 'Translation', '5 GB', '1 person'],
      ['60 pages a month, shared', 'Questions about your records', 'Translation', '25 GB', 'Up to 6 people'],
    ]);
    // By the year, every plan's pages for an archive; Family's own line after it.
    expect(rows.map(r => r[5])).toEqual(['150 pages once, to bring in an archive', '250 pages once, to bring in an archive', '500 pages once, to bring in an archive']);
    expect(rows[2][6]).toContain('teenagers');
    // By the month none is given: the row says what the year would add.
    const monthly = text(await draw({ plan: 'essential', subscription: { status: 'active', interval: 'month', founding: false, ends_at: null, renews_at: null, provider: 'stripe' } }));
    expect(monthly).toContain('By the year it adds 250 pages once, for an archive');
    expect(monthly).not.toContain('250 pages once, to bring in an archive');
  });

  it('says what becomes of the people already added to someone whose plan holds several, and to no one else', async () => {
    const sentence = 'On a plan for one person, the people you have already added stay, with their records; another person cannot be added.';
    expect(text(await draw({ plan: 'trial', subscription: null, people: { limit: 6 } }))).toContain(sentence);
    expect(text(await draw({ plan: 'free', subscription: null, people: { limit: 1 } }))).not.toContain(sentence);
    expect(text(await draw({ plan: 'family', seat: 'member', subscription: null, people: { limit: 6 } }))).not.toContain(sentence);
  });

  it('does not offer “a higher plan” to someone on the largest', async () => {
    expect(text(await draw(sub('premium', 'year')))).toContain('A higher plan is changed to at once');
    // Family by the month has the year above it; by the year, nothing.
    expect(text(await draw(sub('family', 'month')))).toContain('A higher plan is changed to at once');
    const top = text(await draw(sub('family', 'year')));
    expect(top).not.toContain('A higher plan');
    expect(top).toContain('You have the largest plan. A smaller one can be chosen when it ends.');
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

  it('opens on the period a person pays by, and marks their plan there: the body is drawn from the plan once it is known, not before', async () => {
    const { PlansBody } = await import('./Plans');
    shown.view = null; // the page's own read has not come back: nothing of the body may have been decided from it
    const billing = { enabled: true, essential: true, family: true, prices, founding_left: 0, ...sub('essential', 'month') } as BillingView;
    const raw = renderToStaticMarkup(<MemoryRouter><PlansBody billing={billing} prices={billing.prices!} /></MemoryRouter>);
    expect(/<button[^>]*aria-pressed="true"[^>]*>([^<]*)</.exec(raw)?.[1]).toBe('Monthly');
    const html = text(raw);
    expect(html).toContain('Your plan');
    expect(html).not.toContain('Change to Essential');
    expect(html).toContain('€2.49');
  });

  it('shows a plan that is ending as the person’s until its day, with the way to keep it and nothing to buy', async () => {
    const ending = { plan: 'family' as const, subscription: { status: 'active', interval: 'year' as const, founding: false, ends_at: '2027-11-28T00:00:00.000Z', renews_at: null, provider: 'stripe' as const } };
    const raw = await draw(ending);
    const html = text(raw);
    expect(html).toContain('Family is yours until 28 Nov 2027 and then ends.');
    expect(html).toContain('Keep Family');
    expect(html).toContain('Your plan until 28 Nov 2027');
    expect(html).toContain('Choose it when your plan ends.');
    expect(html).not.toContain('Choose Premium');
    expect(html).not.toContain('Cancel plan');
    expect(raw).not.toContain('href="/checkout?plan=');
  });

  it('offers nothing to buy over a plan the operator granted, and nothing to keep either', async () => {
    const html = text(await draw({ plan: 'premium', subscription: { status: 'active', interval: null, founding: false, ends_at: '2027-03-01T00:00:00.000Z', renews_at: null, provider: 'operator' } }));
    expect(html).toContain('Granted to your account until 1 Mar 2027.');
    expect(html).toContain('You can choose a plan when it ends.');
    expect(html).not.toContain('Keep Premium');
    expect(html).not.toContain('Choose Family');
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
