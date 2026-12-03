import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { BillingView } from '../api';

let billing: BillingView | null = null;
vi.mock('../billing', () => ({ useBilling: () => billing, requestUpgrade: () => undefined }));
vi.mock('../operator', () => ({ useOperator: () => ({ ids: [], contact: 'help@example.test' }) }));
const { default: ModelWaitNote } = await import('./ModelWaitNote');

const meter = (allowance: number, used: number) => ({ allowance, used });
const trial = { enabled: true, plan: 'trial', prices: { currency: 'EUR' }, ai: { period: 'trial', reading: meter(100, 100) } } as unknown as BillingView;
const monthly = (buyable: boolean) => ({ enabled: true, plan: 'essential', ai: { period: 'month', reading: meter(10, 10) }, addons: { page_topup: { buyable, pages_left: 0 } } }) as unknown as BillingView;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const draw = (reason: 'plan' | 'fair_use' | 'limit', view: BillingView | null) => {
  billing = view;
  return renderToStaticMarkup(<MemoryRouter><ModelWaitNote waiting={{ reason, retry_at: '2026-11-26T00:05:00.000Z' }} /></MemoryRouter>);
};

/** At a limit the note says which one, that the file is kept, and the one thing that reads it sooner; never an hour of trying again, nor next month to a trial. */
describe('what a file that waits on a limit says', () => {
  it('on a trial: its pages are used, the file is kept, and a plan is the way on', () => {
    const html = draw('plan', trial);
    expect(text(html)).toBe('You have used the 100 pages of the trial. This file is kept and is read when you choose a plan. See the plans');
    expect(html).toContain('href="/plans"');
    expect(html).not.toMatch(/next month|Tried again/);
    // Where no plan can be bought here, there is no link to plans that are not sold.
    expect(draw('plan', { ...trial, prices: null } as BillingView)).not.toContain('/plans');
  });

  it('on a monthly plan: the month’s pages, the day they start again, and pages to add', () => {
    const html = draw('plan', monthly(true));
    expect(text(html)).toMatch(/^You have used this month’s 10 pages\. This file is kept and is read on .+, or now if you add pages\. Add pages$/);
    expect(html).toContain('href="/checkout?addon=page_topup"');
    // Where no top-up is sold, the way to more pages is a bigger plan.
    expect(draw('plan', monthly(false))).toContain('<button');
  });

  it('at the fair-use ceiling: paused, kept, and whom to write to; no plan is offered, since none lifts it', () => {
    const html = draw('fair_use', trial);
    expect(text(html)).toBe('Reading is paused on this account. This file is kept. Write to us and we will look at it. help@example.test');
    expect(html).toContain('href="mailto:help@example.test"');
    expect(html).not.toContain('/plans');
  });

  it('where the plan cannot be read: kept, and read when there is room, with no promise of a time', () => {
    expect(text(draw('plan', null))).toBe('The reading your plan gives is used up. This file is kept and is read when there is room again.');
  });
});
