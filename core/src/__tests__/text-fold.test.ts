import { describe, expect, it } from 'vitest';
import { fold, foldWords, stripAccents } from '../text-fold.js';

// The copies the helpers replaced, as they were written, to hold that every call site gives what it gave before.
const COMBINING = /[̀-ͯ]/g;
const old = {
  stripAccents: (t: string) => t.normalize('NFD').replace(COMBINING, ''),
  fold: (t: string) => t.normalize('NFD').replace(COMBINING, '').toLowerCase(),
  nfkdWords: (t: string) => t.normalize('NFKD').replace(COMBINING, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(),
  specialty: (t: string) => t.normalize('NFD').replace(COMBINING, '').toLowerCase().replace(/\./g, '').replace(/[^a-z0-9]+/g, ' ').trim(),
  password: (t: string) => t.toLowerCase().normalize('NFKD').replace(COMBINING, ''),
  pdfName: (t: string) => `${t.normalize('NFKD').replace(COMBINING, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).toLowerCase() || 'document'}.pdf`,
};

const SAMPLES = [
  'Ștefănescu Țărână Îngrijire Âmbră', 'ştefănescu (cedilla forms) ţ', 'Dr. Müller-Lüdenscheid, Straße 5', 'Göß Weißbier ẞ',
  'Hôpital Saint-Éloïse, Cœur à cœur', 'Kőrösi Csoma Sándor Ő ű Ű', 'O.R.L. / ATI', 'ﬁbrinogen², ½ doză', 'İstanbul ı', '  spaced   out  ', '', 'Ελληνικά ά', '①②',
];

describe('text folding', () => {
  it('gives what each copy it replaced gave, on Romanian, German, French and Hungarian names', () => {
    for (const s of SAMPLES) {
      expect(stripAccents(s)).toBe(old.stripAccents(s));
      expect(fold(s)).toBe(old.fold(s));
      expect(foldWords(s.normalize('NFKD'))).toBe(old.nfkdWords(s));
      expect(foldWords(s.replace(/\./g, ''))).toBe(old.specialty(s));
      expect(stripAccents(s.toLowerCase().normalize('NFKD'))).toBe(old.password(s));
      expect(`${stripAccents(s.normalize('NFKD')).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).toLowerCase() || 'document'}.pdf`).toBe(old.pdfName(s));
    }
  });

  it('takes the marks off and keeps letters of their own', () => {
    expect(fold('Ștefan Țăran Îâ')).toBe('stefan taran ia');
    expect(fold('Kőrösi Ű')).toBe('korosi u');
    expect(fold('Straße')).toBe('straße');
    expect(foldWords('Dr. Müller-Lüdenscheid, Straße 5')).toBe('dr muller ludenscheid stra e 5');
  });
});
