import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { BillingView } from '../api';
import InviteCard from './InviteCard';
import PlanCard from './PlanCard';
import { seatsTitle } from './SeatsCard';
import ro from '../i18n/ro.json';
import accountSource from '../pages/Account.tsx?raw';
import planCardSource from './PlanCard.tsx?raw';
import WithdrawForm from './WithdrawForm';

/**
 * The account's plan tile, in each state it must handle. What the plan is comes from the server; the card is changed on
 * the provider's page (`api.billing.portal`), and the plan is stopped or kept here (`api.billing.renewal`). Nothing here is drawn for an instance with no plans.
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
  enabled: true, plan: 'premium', can_manage: true, can_renew: true,
  subscription: { status: 'active', interval: 'month', founding: false, ends_at: null, renews_at: '2026-12-15T00:00:00.000Z', provider: 'payments', ...sub },
  ...extra,
});
const ACTIONS = ['Change plan', 'Cancel plan', 'Change card'];

describe('the plan tile', () => {
  it('shows nothing where there are no plans', () => {
    expect(draw({ enabled: false })).toBe('');
  });

  it('offers an account that pays its ways on by name: the plans, to change; cancelling, with what it does; and the provider’s page, for the card', () => {
    const page = draw(paid());
    for (const action of ACTIONS) expect(page).toContain(action);
    expect(page).toContain('Renews on');
    expect(page).toContain('Cancelling stops the renewal: you keep Premium until');
    expect(page).not.toContain('Manage subscription');
    expect(page).not.toContain('did not go through');
    expect(page).not.toContain('Premium for');
  });

  it('says what the next payment will be beside its day, as the server was told by the provider, and the day alone where it was not', () => {
    expect(draw(paid({ renews_minor: 249, currency: 'EUR' }))).toMatch(/Renews on 15 Dec(ember)? 2026 at €2\.49\./);
    // A founding subscriber's sum is the one the subscription holds, not the list's: the card shows what it is given.
    expect(draw(paid({ interval: 'year', founding: true, renews_minor: 3900, currency: 'EUR' }))).toContain('at €39. Founding member price');
    const bare = draw(paid());
    expect(bare).toMatch(/Renews on 15 Dec(ember)? 2026\./);
    expect(bare).not.toContain('€');
    // A plan that is ending has no payment to come, whatever was sent.
    expect(draw(paid({ ends_at: '2026-12-15T00:00:00.000Z', renews_at: null, renews_minor: 249, currency: 'EUR' }))).not.toContain('€2.49');
  });

  it('names no renewal while the server has no day for it (the minute after a purchase), and keeps the founding price’s sentence', () => {
    const unsaid = draw(paid({ renews_at: null, renews_minor: 249, currency: 'EUR' }));
    expect(unsaid).not.toContain('Renews on');
    expect(unsaid).not.toContain('€2.49');
    expect(unsaid).not.toContain('Cancelling stops the renewal');
    for (const action of ACTIONS) expect(unsaid).toContain(action);
    const founding = draw(paid({ renews_at: null, founding: true }));
    expect(founding).not.toContain('Renews on');
    expect(founding).toContain('Founding member price');
  });

  it('says when the plan will end, and offers the way to keep it and no change of a plan that is ending', () => {
    const page = draw(paid({ ends_at: '2026-12-15T00:00:00.000Z', renews_at: null }));
    expect(page).toContain('Your subscription ends on');
    expect(page).not.toContain('Change plan');
    expect(page).not.toContain('Cancel plan');
    expect(page).not.toContain('Cancelling stops the renewal');
    expect(page).toContain('Keep Premium');
    expect(page).toContain('Change card');
    expect(draw(paid())).not.toContain('Keep Premium');
  });

  it('puts a payment that is owed before anything it sells and before the allowances, with the way to settle it', () => {
    const prices = { currency: 'EUR', premium: { year: 49, month: 4.99 }, founding: { year: 39 }, addons: { page_topup: 19.99 } };
    const page = draw(paid({ status: 'past_due' }, { prices, addons: { page_topup: { buyable: true, pages_left: 3 } } } as never));
    const at = ['Your last payment did not go through', 'Update payment method', 'Try the payment again', 'Extra pages', 'Add 100 pages for'].map(words => page.indexOf(words));
    expect(at.every(i => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(page.split('Update payment method')).toHaveLength(2);
  });

  it('says a payment did not go through, and puts the card first', () => {
    const page = draw(paid({ status: 'past_due' }));
    expect(page).toContain('Your last payment did not go through');
    expect(page.indexOf('Update payment method')).toBeLessThan(page.indexOf('Cancel plan'));
    // The card's page is offered once, by the button that matters now.
    expect(page).not.toContain('Change card');
    expect(page).toContain('Cancel plan');
    expect(draw(paid())).not.toContain('Update payment method');
    // The renewal that failed is not promised above the sentence that says so, and no number of days is made up for the provider's tries.
    expect(page).not.toContain('Renews on');
    expect(page).not.toContain('a few days');
    expect(page).toContain('It is tried again over the next days, and your plan continues meanwhile');
    // A founding member is still told the price is kept; a plan that is ending keeps its own sentence.
    const founding = draw(paid({ status: 'past_due', founding: true }));
    expect(founding).toContain('Founding member price');
    expect(founding).not.toContain('Renews on');
    expect(draw(paid({ status: 'past_due', ends_at: '2026-12-15T00:00:00.000Z', renews_at: null }))).toContain('Your subscription ends on');
  });

  it('keeps every hook above the card’s early return, so it draws once the plan arrives', () => {
    // A hook after `return null` is skipped on the first draw and run on the next: React then stops the page (a blank account page, found in the sandbox run).
    const early = planCardSource.indexOf('if (!billing?.enabled || !billing.plan) return null;');
    expect(early).toBeGreaterThan(0);
    expect(planCardSource.slice(early).match(/\buse(State|Effect|Ref|Memo|Callback)\b/)).toBeNull();
  });

  it('says a plan paused after its payment failed at every retry, and that paying resumes it', () => {
    // The plan gives nothing while paused: the account is on the free plan, with the subscription still the provider's.
    const page = draw({ enabled: true, plan: 'free', can_manage: true, paused: true, can_renew: true, subscription: null });
    expect(page).toContain('Your paid plan is paused');
    expect(page).toContain('then your plan resumes as it was');
    expect(page.indexOf('Update payment method')).toBeLessThan(page.indexOf('Try the payment again'));
    expect(draw({ enabled: true, plan: 'free', can_manage: true, subscription: null })).not.toContain('paused');
  });

  it('names the day a failing plan stops, and offers the payment again beside the card', () => {
    const page = draw(paid({ status: 'past_due', stops_at: '2026-12-22T10:00:00.000Z' }));
    expect(page).toContain('Your plan stops on 22 Dec 2026 unless it goes through');
    expect(page.indexOf('Update payment method')).toBeLessThan(page.indexOf('Try the payment again'));
    expect(draw(paid())).not.toContain('Try the payment again');
  });

  it('offers the card’s page only while there is a subscription', () => {
    // The billing service knows the account from a plan that has ended: nothing is left to manage, and the invoices are on this page.
    const ended = draw({ enabled: true, plan: 'free', can_manage: true, subscription: null, prices: { currency: 'EUR', premium: { year: 49, month: 4.99 }, founding: { year: 39 } } } as BillingView);
    expect(ended).not.toContain('Change card');
    expect(ended).toContain('Choose a plan');
    expect(draw(paid())).toContain('Change card');
  });

  it('offers no cancelling and no keeping while the billing service does not answer', () => {
    expect(draw(paid({}, { can_manage: false, can_renew: false }))).not.toContain('Cancel plan');
    expect(draw(paid({ ends_at: '2026-12-15T00:00:00.000Z', renews_at: null }, { can_renew: false }))).not.toContain('Keep Premium');
  });

  it('says what the trial becomes without the word “upgrade”', () => {
    const page = draw({ enabled: true, plan: 'trial', trial_ends_at: new Date(Date.now() + 40 * 86_400_000).toISOString(), subscription: null });
    expect(page).toContain('After that you are on the free plan unless you choose a paid one');
    expect(page).not.toContain('upgrade');
  });

  it('tells withdrawing from cancelling, inside the fourteen days only, and keeps the withdrawal off the row of actions', () => {
    const page = draw(paid({}, { withdrawal: { allowed: true, until: '2026-12-12T00:00:00.000Z', requested: false } } as Partial<BillingView>));
    expect(page).toContain('Bought in the last 14 days? You can withdraw instead and get your money back.');
    // The rule as the law has it, said the same as the policy and the mail: carried out, not asked for, less the days gone.
    const source = planCardSource;
    expect(source).toContain('Your plan ends, and within 14 days we pay back what you paid less the days that have passed');
    expect(source).not.toContain('If we accept');
    expect(page.indexOf('Change card')).toBeLessThan(page.indexOf('Withdraw from this purchase'));
    expect(draw(paid())).not.toContain('Withdraw from this purchase');
  });

  it('asks for what the law lists before a withdrawal is sent: the name, the purchase, where the confirmation goes, and a button that says only “Confirm withdrawal”', () => {
    const html = renderToStaticMarkup(<WithdrawForm what="Premium, yearly" name="Ana Exemplu" email="ana@spine.test" busy={false} keep="Keep my plan" onConfirm={() => {}} onClose={() => {}}>x</WithdrawForm>);
    expect(html).toContain('value="Ana Exemplu"');
    for (const said of ['Your name', 'Premium, yearly', 'ana@spine.test']) expect(html).toContain(said);
    expect(html).toMatch(/<button type="submit"[^>]*>Confirm withdrawal<\/button>/);
    // The words the law gives, in the law's own language.
    expect((ro as Record<string, string>)['Confirm withdrawal']).toBe('Confirmați retragerea');
  });

  it('says only that the plan ends once a withdrawal is asked for: no renewal, and nothing to change, cancel or add to; the card and the payments stay', () => {
    const page = draw(paid({ renews_minor: 3900, currency: 'EUR' }, { withdrawal: { allowed: false, until: null, requested: true }, addons: { page_topup: { buyable: true, pages_left: 100 } }, prices: { currency: 'EUR', addons: { page_topup: 5 } } } as Partial<BillingView>));
    expect(page).toContain('You have withdrawn from this purchase. Your plan ends');
    for (const gone of ['Renews on', 'Change plan', 'Cancel plan', 'Cancelling stops the renewal', 'Add 100 pages']) expect(page).not.toContain(gone);
    expect(page).toContain('Change card');
    // Where the renewal was: the first thing under the plan's name.
    expect(page.indexOf('You have withdrawn')).toBeLessThan(page.indexOf('Change card'));
  });

  it('offers no payment actions to a plan the operator granted or a seat in someone else\'s plan', () => {
    for (const view of [paid({ provider: 'operator', ends_at: '2027-01-01T00:00:00.000Z', renews_at: null }, { can_manage: false, can_renew: false }), paid({}, { can_manage: false, can_renew: false, seat: 'member' })]) {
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
    const view = { enabled: true, plan: 'trial', trial_ends_at: inDays(87), can_manage: false, subscription: null, essential: true, prices, founding: { places: { left: 12, total: 500 } } } as BillingView;
    const page = draw(view);
    // The trial is named once, with its days beside the name.
    expect(page).toContain('Your plan: Free trial, 87 days left');
    expect(page.match(/trial/gi)).toHaveLength(1);
    expect(page).toContain('Choose a plan');
    expect(page).not.toContain('Premium for');
    expect(plansLink(html(view))).toContain('border border-gray-300');
    expect(plansLink(html(view))).not.toContain('bg-brand-600');
    for (const action of ACTIONS) expect(page).not.toContain(action);
  });

  it('draws a usage bar with a thin fill at zero, so an empty meter is told from a missing one', () => {
    const meter = { used: 0, allowance: 50 } as never;
    shown.view = { enabled: true, plan: 'trial', trial_ends_at: inDays(87), can_manage: false, subscription: null, essential: true, prices, founding: { places: { left: 12, total: 500 } }, ai: { period: 'trial', reading: { used: 0, allowance: 100 } as never, chat: meter, translation: meter } } as never;
    expect(renderToStaticMarkup(<MemoryRouter><PlanCard /></MemoryRouter>)).toContain('width:1.5%');
  });

  it('makes the way to the plans the main button once the trial is nearly over, and on the free plan, and sells nothing on the card itself', () => {
    for (const view of [{ enabled: true, plan: 'trial', trial_ends_at: inDays(10), can_manage: false, subscription: null, essential: true, prices, founding: { places: { left: 12, total: 500 } } }, { enabled: true, plan: 'free', can_manage: false, subscription: null, prices, founding: null }] as BillingView[]) {
      expect(plansLink(html(view))).toMatch(/bg-brand-600/);
      expect(draw(view)).not.toContain('Premium for');
    }
  });

  it('alarms nobody on the free plan: no trial rows of nought, no warning, only what it gives and the way to the plans', () => {
    const none = { used: 0, allowance: 0 } as never;
    const view = { enabled: true, plan: 'free', can_manage: false, subscription: null, prices, founding: { places: { left: 12, total: 500 } }, ai: { period: 'month', reading: { used: 0, allowance: 3 } as never, chat: none, translation: none } } as never as BillingView;
    const page = draw(view);
    expect(page).toContain('You can add 3 pages this month');
    expect(page).toContain('Choose a plan');
    expect(page).not.toContain('0 of 0');
    expect(page).not.toContain('in the trial');
    expect(page).not.toContain('used up');
    expect(html(view)).not.toContain('text-amber-700');
  });

  it('says a trial’s total is used up, and names the price that is offered and not a title', () => {
    const view = (left: number | null) => ({ enabled: true, plan: 'trial', trial_ends_at: inDays(40), can_manage: false, subscription: null, essential: true, prices, founding: left === null ? null : { places: { left, total: 500 } }, ai: { period: 'trial', reading: { used: 10, allowance: 100 } as never, chat: { used: 50, allowance: 50 } as never, translation: { used: 0, allowance: 50 } as never } }) as never as BillingView;
    const page = draw(view(12));
    expect(page).toContain('Questions in the trial: 50 of 50');
    expect(page).toContain('You have used up one of the trial’s totals');
    expect(page).toContain('Premium by the year is at the founding price while places are left.');
    expect(page).not.toContain('Founding member');
    expect(draw(view(null))).not.toContain('founding price');
  });

  it('sells a top-up from the card, at its price', () => {
    const view = paid({}, { prices: { ...prices, addons: { page_topup: 19.99 } }, addons: { page_topup: { buyable: true, pages_left: 3 } } });
    expect(html(view)).toMatch(/<button[^>]*>Add 100 pages for €19.99<\/button>/);
  });

  it('sells a top-up on every paid plan from its first day, and speaks of running out only to someone who nearly has', () => {
    const view = (plan: 'essential' | 'premium' | 'family', used: number) => paid({}, { plan, ai: { period: 'month', reading: { used, allowance: 30 }, chat: { used: 0, allowance: null }, translation: { used: 0, allowance: null }, import: { used: 0, allowance: 0 } } as never, prices: { ...prices, addons: { page_topup: 19.99 } }, addons: { page_topup: { buyable: true, pages_left: 0 } } });
    for (const plan of ['essential', 'premium', 'family'] as const) {
      const fresh = text(html(view(plan, 0)));
      expect(fresh).toContain('Add 100 pages for €19.99');
      expect(fresh).toContain('100 more pages, bought once. They do not run out at the end of the month.');
      expect(fresh).not.toContain('Running out of pages?');
    }
    const low = text(html(view('essential', 29)));
    expect(low).toContain('Running out of pages?');
    expect(low).not.toContain('bought once');
    expect(low.split('Add 100 pages for')).toHaveLength(2);
    // Not sold to an account it is not for (the free plan, the trial).
    expect(draw(paid({}, { plan: 'free', subscription: null, prices: { ...prices, addons: { page_topup: 19.99 } }, addons: { page_topup: { buyable: false, pages_left: 20 } } }))).not.toContain('Add 100 pages');
  });

  it('keeps the invitation of a friend off the plan’s card: it is a card of its own, after the seats of a shared plan', () => {
    const invite = { token: 'tok-1', pages: 10, reward_pages: 50, rewarded: 1, max: 5 };
    const card = draw(paid({}, { invite }));
    expect(card).not.toMatch(/invit/i);
    const friend = (view: BillingView) => { shown.view = view; return text(renderToStaticMarkup(<InviteCard />)).replace(/\u00a0/g, ' '); };
    const own = friend(paid({}, { invite }));
    expect(own).toContain('Invite a friend');
    expect(own).toContain('When they make an account with your link they get 10 more pages, and you get 50 two weeks after they choose a plan, if they keep it.');
    expect(own).toContain('You can be rewarded for 5 invitations; 1 so far.');
    expect(own).not.toContain('outside your plan');
    expect(own).not.toContain('on their way');
    // A reward that waits is a date, not a silence: friends who chose a plan on the same day are one line, in the order they arrive.
    const waiting = friend(paid({}, { invite: { ...invite, on_the_way: ['2026-12-16T09:00:00.000Z', '2026-12-16T11:30:00.000Z', '2026-12-20T09:00:00.000Z'] } }));
    expect(waiting).toContain('100 pages are on their way: they arrive on 16 Dec 2026, if the plan is kept.');
    expect(waiting).toContain('50 pages are on their way: they arrive on 20 Dec 2026, if the plan is kept.');
    expect(waiting.indexOf('16 Dec 2026')).toBeLessThan(waiting.indexOf('20 Dec 2026'));
    // On a plan with seats the two invitations are told apart, and the family's comes first on the page.
    expect(friend(paid({}, { plan: 'family', seat: 'organizer', invite }))).toContain('This link is for someone outside your plan. A seat in your plan is given above, under “Your family’s seats”.');
    expect(seatsTitle('organizer')).toBe('Your family’s seats');
    expect(seatsTitle('member')).toBe('Shared plan');
    expect(friend(paid())).toBe('');
    const order = ['<PlanCard />', '<SeatsCard />', '<InviteCard />'].map(tag => accountSource.indexOf(tag));
    expect(order.every(at => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('says the extra pages in one line where all of them are the yearly plan’s allowance, and tells a top-up apart from it', () => {
    const ai = (left: number) => ({ period: 'month', reading: { used: 0, allowance: 30 }, chat: { used: 0, allowance: null }, translation: { used: 0, allowance: null }, import: { used: 250 - left, allowance: 250 } }) as never;
    const only = draw(paid({ interval: 'year' }, { ai: ai(250) }));
    expect(only).toContain('Extra pages: 250 left, the one-off allowance for your archive.');
    expect(only).not.toContain('of them are');
    const both = draw(paid({ interval: 'year' }, { ai: ai(250), addons: { page_topup: { buyable: true, pages_left: 100 } } }));
    expect(both).toContain('Extra pages: 350 left');
    expect(both).toContain('250 of them are the one-off allowance');
  });

  it('counts pages as Romanian does: "100 de pagini", and one page is "o pagină"', () => {
    const forms = (key: string) => (ro as Record<string, string>)[key]?.split('|') ?? [];
    for (const key of [
      'You can add {n} page {when}|You can add {n} pages {when}',
      'Shared with your household: you can add {n} page {when}|Shared with your household: you can add {n} pages {when}',
      'You still have {n} page of a top-up: you can add it on the free plan too, beyond the pages it keeps.|You still have {n} pages of a top-up: you can add them on the free plan too, beyond the pages it keeps.',
      'And {n} more page once, to bring in the papers you already have.|And {n} more pages once, to bring in the papers you already have.',
    ]) {
      expect(forms(key)).toHaveLength(3);
      expect(forms(key)[2]).toContain('{n} de pagini');
    }
    expect(forms('You can add {n} page {when}|You can add {n} pages {when}')[2]).toBe('Poți adăuga {n} de pagini {when}');
    expect(draw(paid({}, { ai: { period: 'month', reading: { used: 29, allowance: 30 }, chat: { used: 0, allowance: null }, translation: { used: 0, allowance: null } } as never }))).toContain('You can add 1 page this month');
  });

  it('offers an ending plan the plans to read, by a name that does not ask it to choose', () => {
    const page = draw(paid({ ends_at: '2026-12-15T00:00:00.000Z', renews_at: null }));
    expect(page).toContain('See all plans');
    expect(page).not.toContain('Choose a plan');
    expect(draw(paid())).not.toContain('See all plans');
    expect(draw(paid())).not.toContain('Choose a plan');
  });

  it('writes an amount on the plans page as the pricing page does', async () => {
    const { PricingPage } = await import('../pages/Pricing');
    const { default: Plans } = await import('../pages/Plans');
    const options = { registration: 'open' as const, instance: 'public' as const, billing: true, waitlist: false };
    const pricing = text(renderToStaticMarkup(<MemoryRouter><PricingPage pricing={{ enabled: true, prices, essential: true, founding: { places: { left: 12, total: 500 } } }} authenticated={false} options={options} /></MemoryRouter>));
    shown.view = { enabled: true, plan: 'free', can_manage: false, subscription: null, essential: true, prices, founding: null } as BillingView;
    const plans = text(renderToStaticMarkup(<MemoryRouter><Plans /></MemoryRouter>));
    for (const shownAmount of ['€24.90', '€49']) { expect(pricing).toContain(shownAmount); expect(plans).toContain(shownAmount); }
    expect(plans).not.toContain('€49.00');
  });

});
