import { describe, expect, it } from 'vitest';
import { appWords, controlsFrom, describeControls, pickControl, quotedWords, type Seen } from './screen-controls';

/** Stage 9b's measure, as built: the screen's controls in the screens' own words, and nothing from the records ever. */
const app = appWords({ 'Upload': 'Încarcă', 'New link': 'Link nou', 'Show documents ({n})': 'Arată documentele ({n})', 'Open the menu': 'Deschide meniul', 'Share links': 'Linkuri de partajare', 'Your name': 'Numele tău' }, false);
const seen = (tag: string, more: Partial<Seen<string>> = {}): Seen<string> => ({ el: more.text ?? more.label ?? tag, tag, label: null, text: '', placeholder: null, title: null, href: null, className: '', type: null, inBar: false, top: 100, ...more });

describe('what the assistant is told of a screen', () => {
  const screen = [
    seen('button', { label: 'Deschide meniul', inBar: true }), seen('button', { text: 'Maria Exemplu ▾', inBar: true }),
    seen('h1', { text: 'Linkuri de partajare' }), seen('h2', { text: 'Ecografie abdominală' }),
    seen('button', { text: 'Link nou', className: 'rounded bg-brand-600 text-white' }),
    seen('button', { text: 'Arată documentele (2)' }),
    seen('a', { text: 'Ecografie abdominală\n03.10.2025', href: '/documents/d1' }),
    seen('a', { text: 'Dr. Dana Tipar', href: '/doctors/x1' }),
    seen('input', { label: 'Numele tău' }),
    seen('button', { text: 'Încarcă', top: 2000 }),
    // A link that makes a new share link is a control with its words, not a share link of the records.
    seen('a', { text: 'Link nou', href: '/share-links/new', className: 'bg-brand-600' }),
    seen('a', { text: 'Pentru dr. Rossi', href: '/share-links/abc' }),
  ];

  it('says each control in the screens’ own words, and a record’s only by its kind', () => {
    const told = describeControls(controlsFrom(screen, app, 844));
    expect(told).toContain('button "Deschide meniul" (top bar)');
    expect(told).toContain('heading "Linkuri de partajare" (first screen)');
    expect(told).toContain('button "Link nou", the main button (filled) (first screen)');
    expect(told).toContain('button "Arată documentele (2)"');
    expect(told).toContain('a document card (first screen)');
    expect(told).toContain('a doctor (first screen)');
    expect(told).toContain('field "Numele tău"');
    expect(told).toContain('button "Încarcă" (screen 3, further down)');
    // Nothing from the records: a title, a person's name, a doctor. A field's value is never read.
    expect(told).toContain('link "Link nou", the main button (filled)');
    expect(told).toContain('a share link (first screen)');
    expect(told).not.toMatch(/Ecografie|Maria|Tipar|2025|Rossi/);
  });

  it('reads the words an answer quotes, the controls it names', () => {
    expect(quotedWords('Apasă pe butonul „Link nou”, apoi pe "Arată documentele (2)" sau « Încarcă ».')).toEqual(['Link nou', 'Arată documentele (2)', 'Încarcă']);
    const controls = controlsFrom(screen, app, 844);
    expect(controls.find(c => c.words === 'Link nou')?.main).toBe(true);
    expect(controls.some(c => c.words === 'Ecografie abdominală')).toBe(false);
    // A heading with the same words as the button under it ("Activează cardul"): the button is shown.
    const card = controlsFrom([seen('h2', { text: 'Link nou' }), seen('button', { text: 'Link nou' }), seen('button', { text: 'Link nou', className: 'bg-brand-600', top: 900 })], app, 844);
    expect(pickControl(card, 'link nou')).toMatchObject({ kind: 'button', main: true });
  });
});
