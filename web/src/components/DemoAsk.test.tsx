import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import DemoAsk, { demoAnswer } from './DemoAsk';

const t = (s: string, v?: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v?.[k] ?? ''));

describe('the assistant in the demo', () => {
  it('answers its one question from every TSH the demo’s papers hold (the four Trends draws), as printed, places each value against the printed range, and gives no verdict', () => {
    expect(demoAnswer(t, iso => iso)).toEqual([
      'On 2025-02-17: 9.80 µIU/mL, above the range the sheet prints (0.40 – 4.00).',
      'On 2025-06-02: 5.10 µIU/mL, above the range the sheet prints (0.40 – 4.00).',
      'On 2025-11-24: 2.30 µIU/mL, within the range the sheet prints.',
      'On 2025-12-15: 2.1 µIU/mL, within the range the sheet prints.',
      'What this means for you is your doctor’s to say.',
    ]);
  });

  it('is a button until opened', () => {
    const html = renderToStaticMarkup(<MemoryRouter><I18nProvider><DemoAsk /></I18nProvider></MemoryRouter>);
    expect(html).toContain('aria-label="Ask your records"');
    expect(html).not.toContain('How has my TSH changed?');
  });
});
