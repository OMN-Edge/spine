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
    expect(draw({ steps: [{ id: 'billing', done: true }, { id: 'mail', done: true }] })).toBe('');
  });

  it('numbers the steps, ticks the done ones, says how many are done, and says how to do one that has no page', () => {
    const html = draw({ steps: [{ id: 'mail', done: true }, { id: 'billing', done: false }, { id: 'ai', done: false, detail: 'the relay did not answer' }] });
    const page = text(html);
    expect(page).toContain('Before you sell');
    expect(page).toContain('1 of 3 done');
    expect(page).toContain('Send mail (done)');
    expect(page).toContain('Set them on its dashboard.');
    expect(page).toContain('the relay did not answer');
    expect(html).toContain('href="/admin/service/ai"');
    // Where the billing service said why, its words stand instead.
    expect(text(draw({ steps: [{ id: 'billing', done: false, detail: 'the key is not valid' }] }))).toContain('the key is not valid');
  });

  it('says each issue in a sentence with its number, and leads to the page that fixes it', () => {
    const html = draw({ issues: [{ id: 'model_prices', count: 8 }, { id: 'approvals', count: 1 }, { id: 'check_failed', detail: 'the accounts: the database is busy' }] });
    const page = text(html);
    expect(page).toContain('Needs you now');
    expect(page).toContain('8 model prices on the providers’ pages differ from the ones in use');
    expect(page).toContain('1 account waits for approval');
    expect(page).toContain('Could not check the accounts: the database is busy');
    expect(page).not.toContain('Before you sell');
    for (const to of ['/admin/service/ai', '/admin/support/accounts']) expect(html).toContain(`href="${to}"`);
  });

  it('leads each person only to the pages of their jobs', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter><I18nProvider><ChecklistPanel list={{ steps: [], can_act: false, issues: [{ id: 'model_prices', count: 2 }, { id: 'approvals', count: 1 }] }} canOpen={job => job === 'support'} /></I18nProvider></MemoryRouter>,
    );
    expect(html).not.toContain('href="/admin/service/ai"');
    expect(html).toContain('href="/admin/support/accounts"');
  });
});
