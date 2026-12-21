import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EMPTY_CARD, normaliseCard } from 'spine-core/emergency';
import { I18nProvider } from '../i18n';
import PrintCard, { CardFitNotice } from './PrintCard';

/**
 * The printed card as chosen (T-52): the front with the code that opens the card under "Full card", the back words only, its parts named. How the
 * lines are shared between the faces is measured in the browser (`card-fit.ts` holds the order, `check:app` the print); here, what is drawn.
 */
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ');
const draw = (card: Parameters<typeof PrintCard>[0]['card'], online = true) => renderToStaticMarkup(<I18nProvider><PrintCard card={card} qr={{ text: 'https://example.invalid/share/x#k', online }} /></I18nProvider>);
const card = normaliseCard({
  name: 'Ana Exemplu', born: '1988-03-12', blood_type: 'A+', language: 'en', allergies: ['Penicillin'], medications: ['Levothyroxine 75 µg'],
  contacts: [{ name: 'Mihai Exemplu', relation: 'brother', phone: '+40 700 555 0142' }],
  second: { language: 'ro', allergies: ['Penicilină'], medications: ['Levotiroxină 75 µg'], conditions: [], notes: '' },
});

describe('the printed card', () => {
  it('keeps a contact’s phone number on one line', () => {
    const html = draw({ ...EMPTY_CARD, name: 'Ioana Test', contacts: [{ name: 'Mihai Test', relation: 'brother', phone: '+40 700 000 111' }] });
    expect(html).toContain('Mihai Test (brother) <span class="card-phone">+40 700 000 111</span>');
  });

  it('names the code on the front "Full card", and puts the second language on the back under its own name, with its own headings', () => {
    const page = text(draw(card));
    expect(page).toContain('Full card');
    expect(page).toMatch(/Born 1988-03-12 .*Blood A\+/);
    expect(page).toContain('Română');
    expect(page).toContain('Alergii Penicilină');
    // One language a side: the front says which is on the back, and nothing of the first language continues there.
    expect(page).toContain('On the back: Română');
    expect(page).not.toContain('Continued from the front');
    expect(draw(card).split('card-face card-back')[1]).not.toContain('card-side');
    expect(draw(card).split('card-face card-back')[0]).toContain('card-side');
  });

  it('writes the whole front in the card’s own language, whatever the screens are in, and in the page’s where the card has none (T-52)', () => {
    // The screens here are in English; the card was written in Romanian.
    const ro = text(draw({ ...card, language: 'ro', second: null, allergies: ['Penicilină'] }));
    for (const word of ['Card de urgență', 'Cardul complet', 'Data nașterii', 'Alergii', 'Medicamente']) expect(ro).toContain(word);
    for (const word of ['Emergency card', 'Full card', 'Born', 'Allergies', 'Medicines']) expect(ro).not.toContain(word);
    // A card saved before it kept its language: every word in the page's language, none in another.
    const none = text(draw({ ...card, language: '', second: null }));
    for (const word of ['Emergency card', 'Full card', 'Born', 'Allergies', 'Medicines', 'Contact']) expect(none).toContain(word);
    expect(none).not.toContain('Alergii');
  });

  it('writes a card in German all in German on its printed front, whatever the screens are in', () => {
    const de = text(draw({ ...card, language: 'de', second: null, allergies: ['Penicillin'] }));
    for (const word of ['Notfallkarte', 'Allergien']) expect(de).toContain(word);
    for (const word of ['Emergency card', 'Allergies', 'Card de urgență']) expect(de).not.toContain(word);
  });

  it('says nothing of the back when the back has nothing, and puts the code that holds the card on the back when the card is not online', () => {
    const one = { ...card, second: null };
    expect(text(draw(one))).not.toContain('Continues on the back');
    const offline = draw(one, false);
    expect(offline.split('card-face card-back')[0]).not.toContain('card-side');
    expect(offline.split('card-face card-back')[1]).toContain('card-side');
    expect(text(offline)).toContain('This code holds the card.');
  });

  it('tells the page what the print leaves out, row by row, and of which language, before it is printed', () => {
    const say = (left: Parameters<typeof CardFitNotice>[0]['left'], c = card, online = true) => text(renderToStaticMarkup(<I18nProvider><CardFitNotice left={left} card={c} online={online} /></I18nProvider>));
    expect(say([])).toBe('');
    expect(say([{ side: 'first', kind: 'medicines', n: 8 }, { side: 'first', kind: 'notes', n: 1 }])).toContain('The printed card leaves out 9 lines on its side in English: Medicines (8), Notes (1). A card in one language has room for more, on its back.');
    expect(say([{ side: 'first', kind: 'conditions', n: 1 }], { ...card, second: null })).toContain('The printed card leaves out 1 line: Conditions (1). Whoever scans the code on it reads all of it.');
    expect(say([{ side: 'first', kind: 'conditions', n: 1 }], { ...card, second: null }, false)).not.toContain('scans');
  });
});
