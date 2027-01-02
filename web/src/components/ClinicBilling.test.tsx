import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { CLINIC_PLANS } from 'spine-core/billing/clinic-plans';
import { ClinicBillingCard, suggestedMaximum, type Shown } from './ClinicBilling';
import { appPays } from './operator/ClinicAppsPage';
import { DevelopersPage } from '../pages/Developers';
import { formatBytes, formatNumber } from '../format-core';

// What the developers' page reads while it is drawn: the theme and the address. There is no DOM in these tests.
Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '', origin: 'https://spine.example' } },
});

const DAY = 86_400_000;
const on = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const clinic = (name: string, over: Partial<Shown['clinics'][number]> = {}) => ({ id: name, name, treated: 40, patients: 90, stored_bytes: 60 * 1024 ** 3, read_bytes: 2 * 1024 ** 3, charge: { plan: 'small' as const, extra: 1, total_minor: 3400 }, ...over });
const view = (over: Partial<Shown> = {}): Shown => ({
  enabled: true, currency: 'EUR', prices: { small: 1900, medium: 4900, large: 9900, storage: 1500 }, free_until: on(60), period: { from: on(-5), to: on(25), free: true },
  clinics: [clinic('Clinica Nord'), clinic('Clinica Goală', { charge: null, stored_bytes: 0 })], total_minor: 3400, ceiling_minor: null, over: null, subscription: null, had_plan: false, month_unpaid: false, unpaid_since: null, stops_at: null, stopped: false, ...over,
});
const live = (over: Partial<Shown> = {}) => view({ free_until: on(-60), period: { from: on(-5), to: on(25), free: false }, subscription: { status: 'active', live: true, ends_at: null }, had_plan: true, ceiling_minor: 7000, ...over });
const nothing = () => undefined;
const draw = (v: Shown, waiting = false) => renderToStaticMarkup(<MemoryRouter><ClinicBillingCard view={v} busy={false} waiting={waiting} retried={null} onSetUp={nothing} onAgree={nothing} onCard={nothing} onRenew={nothing} onRetry={nothing} /></MemoryRouter>).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

/** What an app's developer reads of paying for its clinics (docs/billing.md, "Clinics"). */
describe('what an app’s clinics cost, on its card', () => {
  it('shows each clinic’s month, and asks for the most a month may cost while nothing is set up', () => {
    const html = draw(view());
    expect(html).toContain('Free until');
    expect(html).toMatch(/Clinica Nord Patients treated: 40. Keeps 60 GB, downloaded 2 GB. Small \+ 1 × 100 GB 40 60 GB 2 GB Small \+ 1 × 100 GB €34/);
    expect(html).toMatch(/Clinica Goală .* 40 0 MB 2 GB Free €0/);
    expect(html).toContain('would come to €34 a month');
    expect(html).toContain('Set up billing');
    expect(html).toContain('Nothing is charged today');
  });

  it('says the maximum and what can be changed once it runs, and nothing to set up', () => {
    const html = draw(live());
    expect(html).toContain('up to €70');
    expect(html).toContain('This month so far: €34');
    for (const words of ['Change the maximum', 'Update payment method', 'Stop billing']) expect(html).toContain(words);
    expect(html).not.toContain('Set up billing');
    expect(draw(live({ subscription: { status: 'active', live: true, ends_at: on(20) } }))).toContain('Go on paying each month');
  });

  it('puts what is owed first: a month to agree to, a payment that failed, and the day writing stops or that it has', () => {
    const over = draw(live({ over: { total_minor: 9900 }, unpaid_since: on(-1), stops_at: on(29) }));
    expect(over).toContain('Last month came to €99');
    expect(over).toContain('Agree to the sum');
    expect(over).toContain('Its clinics work as before until');
    expect(draw(live({ subscription: { status: 'past_due', live: true, ends_at: null } }))).toContain('Try the payment again');
    const stopped = draw(view({ free_until: on(-60), unpaid_since: on(-40), stops_at: on(-10), stopped: true }));
    expect(stopped).toContain('add none until billing is set up');
    expect(draw(live({ stopped: true, subscription: { status: 'paused', live: true, ends_at: null } }))).toMatch(/add none until what they used is paid for.*Try the payment again/);
    const owes = draw(view({ month_unpaid: true, stopped: true }));
    expect(owes).toContain('Write to a person');
    expect(owes).not.toContain('Set up billing');
    expect(stopped).toContain('Set up billing');
  });

  it('waits, and sells nothing again, just after the payment page', () => {
    const html = draw(view(), true);
    expect(html).toContain('Waiting for the payment page');
    expect(html).not.toContain('Set up billing');
  });

  it('suggests a maximum with room to grow', () => {
    expect(suggestedMaximum(null)).toBe(50);
    expect(suggestedMaximum(1900)).toBe(50);
    expect(suggestedMaximum(3400)).toBe(70);
    expect(suggestedMaximum(18150)).toBe(370);
  });
});

it('tells the support job how an app stands in a line', () => {
  const t = (s: string) => s;
  const at = (over: object) => appPays({ free_until: on(-1), status: null, unpaid_since: null, stops_at: null, ...over }, t, d => d);
  expect(at({ free_until: on(3) })).toBe('Free until {date}');
  expect(at({})).toBe('Nothing to pay');
  expect(at({ status: 'active' })).toBe('Billing is set up');
  expect(at({ unpaid_since: on(-3), stops_at: on(27) })).toContain('can add records until');
  expect(at({ unpaid_since: on(-33), stops_at: on(-3) })).toContain('can add no records');
});

it('shows a developer the sizes as the product keeps them, and no price where clinic plans are not on sale', () => {
  const page = (clinics: Parameters<typeof DevelopersPage>[0]['clinics']) => renderToStaticMarkup(<MemoryRouter><DevelopersPage clinics={clinics} /></MemoryRouter>).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  expect(page(null)).not.toContain('What it costs');
  const html = page({ currency: 'EUR', prices: { small: 1900, medium: 4900, large: 9900, storage: 1500 } });
  for (const p of CLINIC_PLANS) { expect(html).toContain(`up to ${formatNumber(p.patients, 'en')}`); expect(html).toContain(formatBytes(p.bytes, 'en')); }
  expect(html).toContain('100 GB more is €15 a month');
  expect(html).toContain('The first 3 months of an app are free.');
});
