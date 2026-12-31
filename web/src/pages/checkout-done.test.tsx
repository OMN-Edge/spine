import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { BillingView } from '../api';
import { AuthContext } from '../auth';
import type { Bought } from './CheckoutDone';
import type { InvoiceRow } from '../components/InvoiceList';

/**
 * The page a person comes back to after paying. It is the first thing they read, before the password: that the payment arrived, the sum, the invoice and the renewal, each
 * from what the server said; and it is drawn while the records are locked, asking nothing of the device's core.
 */
const shown = vi.hoisted(() => ({ view: null as BillingView | null, core: [] as string[] }));
vi.mock('../billing', async importOriginal => ({ ...(await importOriginal<typeof import('../billing')>()), useBilling: () => shown.view }));
// The device's core: anything asked of it is written down, and the page must leave the list empty.
vi.mock('../core/client', () => ({ device: new Proxy({}, { get: (_, name) => { shown.core.push(String(name)); return () => Promise.reject(new Error('locked')); } }), coreStep: () => null }));
Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '', origin: 'https://spine.example' } },
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const premium = (extra: Partial<BillingView> = {}): BillingView => ({
  enabled: true, plan: 'premium',
  subscription: { status: 'active', interval: 'year', founding: true, ends_at: null, renews_at: '2027-11-28T10:00:00.000Z', renews_minor: 3900, currency: 'EUR', provider: 'payments' },
  ...extra,
});
const INVOICE: InvoiceRow = { ref: 'inv_1', number: 'TST-00004', at: '2026-11-28T10:00:00.000Z', credit_note: false, what: 'Spine Premium', total_minor: 3120, currency: 'EUR' };

describe('the page after paying', () => {
  const draw = async (props: { bought?: Bought; billing: BillingView | null; invoice?: InvoiceRow | null; invoiceWaited?: boolean; late?: boolean; locked?: boolean; contact?: string | null }) => {
    const { DoneView } = await import('./CheckoutDone');
    return renderToStaticMarkup(<MemoryRouter><DoneView bought={props.bought ?? 'premium'} billing={props.billing} invoice={props.invoice ?? null} invoiceWaited={props.invoiceWaited ?? !props.invoice} late={props.late ?? false} locked={props.locked ?? true} contact={props.contact ?? null} /></MemoryRouter>);
  };

  it('says the plan is active, what was paid today, where the invoice is and what the renewal will be, with one way on', async () => {
    const page = text(await draw({ billing: premium(), invoice: INVOICE }));
    expect(page).toContain('Premium is active.');
    expect(page).toContain('You paid €31.20 today.');
    expect(page).toContain('Spine Premium');
    expect(page).toContain('Invoice TST-00004 is on your account page.');
    expect(page).toMatch(/Renews on 28 Nov(ember)? 2027 at €39\./);
    expect(page).toContain('Open your records');
    // What it used to say, and was not so: no invoice is sent by mail.
    expect(page).not.toContain('sent to you by email');
    // In the order it happens: paid, the invoice, the renewal.
    expect(page.indexOf('You paid')).toBeLessThan(page.indexOf('Invoice TST-00004'));
    expect(page.indexOf('Invoice TST-00004')).toBeLessThan(page.indexOf('Renews on'));
  });

  it('says the password comes next only while the records are locked', async () => {
    expect(text(await draw({ billing: premium(), invoice: INVOICE }))).toContain('Your password is asked next');
    expect(text(await draw({ billing: premium(), invoice: INVOICE, locked: false }))).not.toContain('Your password is asked next');
  });

  it('says the payment arrived and the invoice is being made until the invoice is in the account, and names no sum it was not given', async () => {
    const page = text(await draw({ billing: premium() }));
    expect(page).toContain('Your payment arrived.');
    expect(page).toContain('Your invoice is being made.');
    expect(page).not.toContain('You paid');
    // One that does not come (a purchase a code made free has none) is no longer spoken of.
    expect(text(await draw({ billing: premium(), invoiceWaited: false }))).not.toMatch(/invoice/i);
  });

  it('adds the yearly plan’s pages for an archive while they are left', async () => {
    const withImport = premium({ ai: { period: 'month', reading: { used: 0, allowance: 30 }, chat: { used: 0, allowance: null }, translation: { used: 0, allowance: null }, import: { used: 0, allowance: 250 } } });
    expect(text(await draw({ billing: withImport, invoice: INVOICE }))).toContain('And 250 more pages once, to bring in the papers you already have.');
    expect(text(await draw({ billing: premium(), invoice: INVOICE }))).not.toContain('more pages once');
  });

  it('waits under its heading, at the heading’s size, and names nothing as bought', async () => {
    const html = await draw({ billing: { enabled: true, plan: 'trial', subscription: null } });
    expect(html).toMatch(/<h1[^>]*>Confirming your payment…<\/h1>/);
    const page = text(html);
    expect(page).toContain('Waiting for the payment to be confirmed');
    expect(page).not.toContain('is active');
    expect(page).not.toContain('You paid');
  });

  it('after a minute says how it will know, with the operator’s address to write to, and corrects itself when the plan arrives', async () => {
    const waiting = { enabled: true, plan: 'trial', subscription: null } as BillingView;
    const html = await draw({ billing: waiting, late: true, contact: 'help@spine.example' });
    expect(text(html)).toContain('The payment is not confirmed yet.');
    expect(html).toContain('<a href="mailto:help@spine.example"');
    // The same page, once the billing service's word is in: what it says is the plan, whatever was said before.
    const after = text(await draw({ billing: premium(), invoice: INVOICE, late: true }));
    expect(after).toContain('Premium is active.');
    expect(after).not.toContain('not confirmed yet');
  });

  it('says a top-up’s pages were added, its sum and its invoice, and no renewal', async () => {
    const page = text(await draw({ bought: 'page_topup', billing: premium({ addons: { page_topup: { buyable: true, pages_left: 100, arrived: true } } }), invoice: { ...INVOICE, number: 'TST-00005', what: 'Spine 100 pages', total_minor: 500 } }));
    expect(page).toContain('100 pages added.');
    expect(page).toContain('You paid €5 today.');
    expect(page).not.toContain('Renews on');
    expect(page).not.toContain('is active');
  });

  it('names no renewal until the server has the day from the provider, and goes on asking for it only then', async () => {
    const { renewalAwaited } = await import('./CheckoutDone');
    const unsaid = premium({ subscription: { status: 'active', interval: 'month', founding: false, ends_at: null, renews_at: null, renews_minor: 499, currency: 'EUR', provider: 'payments' } });
    const page = text(await draw({ billing: unsaid, invoice: INVOICE }));
    expect(page).toContain('Premium is active.');
    expect(page).not.toContain('Renews on');
    expect(renewalAwaited('premium', unsaid)).toBe(true);
    // Known, ending, not a plan, or not here yet: there is nothing to ask again for.
    expect(renewalAwaited('premium', premium())).toBe(false);
    expect(renewalAwaited('premium', premium({ subscription: { ...unsaid.subscription!, ends_at: '2026-12-30T00:00:00.000Z' } }))).toBe(false);
    expect(renewalAwaited('page_topup', unsaid)).toBe(false);
    expect(renewalAwaited('premium', { enabled: true, plan: 'trial' })).toBe(false);
  });

  it('is drawn while the records are locked, and asks the core nothing', async () => {
    shown.view = premium();
    shown.core.length = 0;
    const { default: CheckoutDone } = await import('./CheckoutDone');
    const auth = { authenticated: true, demo: false, deviceState: 'locked' } as never;
    const page = text(renderToStaticMarkup(<AuthContext.Provider value={auth}><MemoryRouter initialEntries={['/checkout/done?onorat=done&bought=premium']}><CheckoutDone /></MemoryRouter></AuthContext.Provider>));
    expect(page).toContain('Premium is active.');
    expect(page).not.toContain('Password');
    expect(shown.core).toEqual([]);
    // And nothing in the page's own file reaches for the core or the vault.
    const source = readFileSync(new URL('./CheckoutDone.tsx', import.meta.url), 'utf8');
    expect(source).not.toMatch(/from '\.\.\/(core|crypto)\//);
  });
});
