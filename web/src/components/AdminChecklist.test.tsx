import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import type { AdminChecklist } from '../api';
import { ChecklistPanel } from './AdminChecklist';

/** The admin Overview's checklist, drawn: what needs the operator now, the setup steps left with the next one leading to its page, and nothing once all is in place. */
const draw = (list: Partial<AdminChecklist>) => renderToStaticMarkup(
  <MemoryRouter><I18nProvider><ChecklistPanel list={{ steps: [], issues: [], can_act: true, ...list }} /></I18nProvider></MemoryRouter>,
);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

describe('the admin checklist', () => {
  it('draws nothing once every step is done and nothing waits', () => {
    expect(draw({ steps: [{ id: 'seller', done: true }, { id: 'mail', done: true }] })).toBe('');
  });

  it('numbers the steps, ticks the done ones, says how many are done, and says how to do one that has no page', () => {
    const html = draw({ steps: [{ id: 'seller', done: true }, { id: 'catalog', done: false }, { id: 'live_payments', done: false }, { id: 'ai', done: false, detail: 'the relay did not answer' }] });
    const page = text(html);
    expect(page).toContain('Before you sell');
    expect(page).toContain('1 of 4 done');
    expect(page).toContain('Save the company that issues the invoices (done)');
    expect(page).toContain('Stripe runs on a test key.');
    expect(page).toContain('the relay did not answer');
    expect(html).toContain('href="/admin/billing/products"');
    expect(html).toContain('href="/admin/service/ai"');
    expect(html).not.toContain('href="/admin/billing/company"'); // the seller is done
  });

  it('says each issue in a sentence with its number, and leads to the page that fixes it', () => {
    const html = draw({ issues: [{ id: 'prices_differ', count: 8 }, { id: 'withdrawals', count: 1 }, { id: 'vat_ceiling', count: 72 }, { id: 'check_failed', detail: 'the accounts: the database is busy' }] });
    const page = text(html);
    expect(page).toContain('Needs you now');
    expect(page).toContain('8 prices at Stripe are missing or differ from the catalog');
    expect(page).toContain('1 request to withdraw waits for your decision');
    expect(page).toContain('at 72% of the ceiling for VAT registration');
    expect(page).toContain('Could not check the accounts: the database is busy');
    expect(page).not.toContain('Before you sell');
    for (const to of ['/admin/billing/products', '/admin/billing/withdrawals', '/admin/billing/company']) expect(html).toContain(`href="${to}"`);
  });

  it('leads each person only to the pages of their jobs', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter><I18nProvider><ChecklistPanel list={{ steps: [], can_act: false, issues: [{ id: 'model_prices', count: 2 }, { id: 'invoices_stopped', count: 1 }] }} canOpen={job => job === 'billing'} /></I18nProvider></MemoryRouter>,
    );
    expect(html).not.toContain('href="/admin/service/ai"');
    expect(html).toContain('href="/admin/billing/invoices"');
  });
});
