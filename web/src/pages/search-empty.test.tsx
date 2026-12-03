import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import { NoAnswer } from './Search';

const say = (props: Parameters<typeof NoAnswer>[0]) => renderToStaticMarkup(<I18nProvider><NoAnswer {...props} /></I18nProvider>).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('a search that finds nothing', () => {
  it('says what to try, or, with filters set, that they may leave it out', () => {
    expect(say({ query: 'zzqqx', filtered: false, onClear: () => {} })).toBe('No document has “zzqqx”. Try one word, or the name of a test, a medicine or a doctor as the paper writes it.');
    expect(say({ query: 'zzqqx', filtered: true, onClear: () => {} })).toBe('No document has “zzqqx”. The filters may leave it out. Clear the filters');
  });
});
