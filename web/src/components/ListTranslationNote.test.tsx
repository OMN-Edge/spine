import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { BillingView, TranslationStop } from '../api';

let billing: BillingView | null = null;
vi.mock('../billing', () => ({ useBilling: () => billing }));
const { default: ListTranslationNote } = await import('./ListTranslationNote');

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const draw = (translating: boolean, stopped: TranslationStop | null, view: BillingView | null = null) => {
  billing = view;
  return renderToStaticMarkup(<MemoryRouter><ListTranslationNote translating={translating} stopped={stopped} /></MemoryRouter>);
};

/** A list half in one language and half in another always says why, in one line above it. */
describe('the line above a list that is not all translated', () => {
  it('says nothing when there is nothing to say, and that the titles are being translated while they are', () => {
    expect(draw(false, null)).toBe('');
    expect(text(draw(true, null))).toBe('Translating the titles…');
  });

  it('says why it stopped, and offers the plans only where they are sold', () => {
    const sold = { enabled: true, prices: { currency: 'EUR' } } as unknown as BillingView;
    expect(text(draw(true, 'plan', sold))).toBe('Your plan does not translate lists. The documents are shown as they were written. See the plans');
    expect(draw(false, 'plan', null)).not.toContain('/plans');
    expect(text(draw(false, 'service'))).toBe('Translation is not available right now. The documents are shown as they were written, and are translated when it is back.');
    expect(text(draw(false, 'fair_use'))).toBe('Translation has stopped for this account. The documents are shown as they were written.');
  });
});
