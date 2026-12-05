import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import { VatQuestion } from './AdminVat';

/** The owner's finding: one empty box stood for "no" and for "not answered yet", so saying no was saving a page where nothing was ticked. */
const marked = (answer: boolean | null) =>
  [...renderToStaticMarkup(<I18nProvider><VatQuestion answer={answer} canEdit onAnswer={() => undefined} /></I18nProvider>).matchAll(/<input[^>]*type="radio"[^>]*>/g)].map(m => m[0].includes('checked'));

describe('whether the company is registered for VAT', () => {
  it('is asked with No and Yes, and neither is marked until one is said', () => {
    expect(marked(null)).toEqual([false, false]);
    expect(marked(false)).toEqual([true, false]);
    expect(marked(true)).toEqual([false, true]);
  });
});
