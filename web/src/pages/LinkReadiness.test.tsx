import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import { LinkReadiness } from './ShareLinks';

/** A link in a language says it is ready only when its documents are translated, or which are not (T-66). */
const draw = (link: Parameters<typeof LinkReadiness>[0]['link'], open = true) =>
  renderToStaticMarkup(<I18nProvider><LinkReadiness link={link} open={open} onRetry={() => {}} /></I18nProvider>).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('whether a link is ready to send', () => {
  it('counts the documents while they are translated', () => {
    expect(draw({ language: 'it', preparing: { done: 12, total: 41 } })).toBe('Being translated into Italian, 12 of 41. You can send it now: the rest appears as it is translated.');
  });

  it('says which could not be translated, that their reader sees the original, and offers to try again', () => {
    expect(draw({ language: 'it', untranslated: 1 })).toBe('Ready, except 1 document that could not be translated; its reader will see the original. Try again');
  });

  it('is ready to send when all are, said on the link just made and not repeated on the others', () => {
    expect(draw({ language: 'it' })).toBe('Ready to send.');
    expect(draw({ language: 'it' }, false)).toBe('');
  });
});
