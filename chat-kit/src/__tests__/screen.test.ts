import { describe, expect, it } from 'vitest';
import { appWords, asksToErase, controlsFrom, controlsToShow, describeControls, pickControl, quotedWords, type ScreenRules, type Seen } from '../screen';

/** The screen in the app's own words, and nothing of its records: with the defaults, and with an app's rules. */
const app = appWords({ 'Upload': 'Încarcă', 'New link': 'Link nou', 'Show documents ({n})': 'Arată documentele ({n})', 'Open the menu': 'Deschide meniul', 'Your name': 'Numele tău' }, false);
const seen = (tag: string, more: Partial<Seen<string>> = {}): Seen<string> => ({ el: more.text ?? more.label ?? tag, tag, label: null, text: '', placeholder: null, title: null, href: null, className: '', type: null, inBar: false, top: 100, ...more });

describe('what an assistant is told of a screen', () => {
  const screen = [
    seen('button', { label: 'Deschide meniul', inBar: true }),
    seen('h2', { text: 'Ecografie abdominală' }),
    seen('button', { text: 'Link nou', className: 'chat-main' }),
    seen('button', { text: 'Arată documentele (2)' }),
    seen('a', { text: 'Ecografie abdominală\n03.10.2025', href: '/documents/d1' }),
    seen('input', { label: 'Numele tău' }),
    seen('button', { text: 'Încarcă', top: 2000 }),
  ];

  it('says each control in the app’s own words, a heading or link of the records not at all, with the default rules', () => {
    const told = describeControls(controlsFrom(screen, app, 844));
    expect(told).toContain('button "Deschide meniul" (top bar)');
    expect(told).toContain('button "Link nou", the main button (first screen)');
    expect(told).toContain('button "Arată documentele (2)"');
    expect(told).toContain('field "Numele tău"');
    expect(told).toContain('button "Încarcă" (screen 3, further down)');
    expect(told).toContain('link (first screen)');
    expect(told).not.toMatch(/Ecografie|2025/);
  });

  it('tells a link to one of the app’s records by the kind the app gives it, and the main button and one that erases by the app’s own marks', () => {
    const rules: ScreenRules = { records: [[/^\/documents\//, 'a document card']], isMain: e => /\bbg-brand-600\b/.test(e.className), erases: e => /\btext-red-600\b/.test(e.className) };
    const told = controlsFrom([...screen, seen('button', { text: 'Încarcă', className: 'bg-brand-600' }), seen('button', { text: 'Link nou', className: 'text-red-600', top: 2000 })], app, 844, rules);
    expect(describeControls(told)).toContain('a document card (first screen)');
    expect(told.find(c => c.words === 'Încarcă' && c.where === 'first screen')?.main).toBe(true);
    expect(told.find(c => c.words === 'Link nou' && c.erases)).toBeTruthy();
  });

  it('reads the words an answer quotes, and shows the button before a heading of the same words', () => {
    expect(quotedWords('Apasă pe butonul „Link nou”, apoi pe "Arată documentele (2)" sau « Încarcă ».')).toEqual(['Link nou', 'Arată documentele (2)', 'Încarcă']);
    const card = controlsFrom([seen('h2', { text: 'Link nou' }), seen('button', { text: 'Link nou' }), seen('button', { text: 'Link nou', className: 'chat-main', top: 900 })], app, 844);
    expect(pickControl(card, 'link nou')).toMatchObject({ kind: 'button', main: true });
  });

  it('offers to show a control that erases only to a question about deleting', () => {
    const words = appWords({ 'Change password': 'Schimbă parola', 'Delete my account': 'Șterge-mi contul' }, false);
    const account = controlsFrom([seen('button', { text: 'Schimbă parola' }), seen('button', { text: 'Șterge-mi contul', className: 'chat-erases' })], words, 844);
    expect(describeControls(account)).toContain('button "Șterge-mi contul", erases (red)');
    expect(controlsToShow(account, ['Schimbă parola', 'Șterge-mi contul'], 'ce fac eu aici?')).toEqual(['Schimbă parola']);
    expect(controlsToShow(account, ['Schimbă parola', 'Șterge-mi contul'], 'Cum îmi șterg contul?')).toEqual(['Schimbă parola', 'Șterge-mi contul']);
    for (const q of ['How do I delete my account?', 'Comment supprimer mon compte ?', 'Wie lösche ich mein Konto?']) expect(asksToErase(q)).toBe(true);
  });
});
