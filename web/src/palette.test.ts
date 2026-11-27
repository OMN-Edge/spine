// The palette in palette.js: every colour is set in both themes, and the pairs the screens put words on read in both (docs/design.md: 4.5:1).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrast, dark, hex, light } from '../palette.js';

const v = (name: string) => (name.startsWith('--') ? name : `--c-${name}`);

/** Words on their ground, as the screens use them: [the words, the ground, where]. */
const PAIRS: Array<[string, string, string]> = [
  ['gray-900', 'gray-50', 'text on the page'],
  ['gray-900', 'white', 'text on a card'],
  ['gray-500', 'gray-50', 'the palest words on the page'],
  ['gray-500', 'white', 'the palest words on a card'],
  ['brand-600', 'white', 'a link'],
  ['red-600', 'white', 'an error'],
  ['red-700', 'white', 'an error'],
  ['amber-700', 'white', 'something to check'],
  ['green-700', 'white', 'done'],
  ['white', 'brand-600', 'the main button'],
  ['white', 'gray-900', 'a dark button'],
  ['white', 'red-600', 'a button that deletes'],
  ['amber-900', 'amber-50', 'a warning panel'],
  ['amber-800', 'amber-100', 'a warning label'],
  ['green-800', 'green-100', 'a done label'],
  ['red-700', 'red-50', 'an error panel'],
  ['sky-900', 'sky-50', 'a notice'],
  ['sky-800', 'sky-100', 'a lab result label'],
  ['indigo-700', 'indigo-100', 'a consultation label'],
  ['purple-700', 'purple-100', 'an imaging label'],
  ['orange-700', 'orange-100', 'a discharge note label'],
  ['yellow-700', 'yellow-100', 'a prescription label'],
  ['--ink', '--paper', 'a public page'],
  ['--accent', '--paper', 'a public page link'],
  ['--band-fg', '--band', 'the band'],
  ['--sheet-ink', '--sheet', 'a drawn sheet'],
  ['--brass', '--sheet', 'the small marks on a sheet'],
];

describe('the palette', () => {
  it('sets every colour in both themes', () => {
    expect(Object.keys(dark).sort()).toEqual(Object.keys(light).sort());
  });

  it('tells a lab result from a consultation in both themes (Gruvbox has one blue)', () => {
    for (const theme of ['light', 'dark'] as const) {
      expect(hex(theme, v('sky-100'))).not.toBe(hex(theme, v('indigo-100')));
      expect(hex(theme, v('sky-800'))).not.toBe(hex(theme, v('indigo-700')));
    }
  });

  // What cannot read a variable copies the dark theme's values: the browser's bar, the mails' dark scheme, the mark in a dark mail.
  it('is what the copies of its dark colours say', () => {
    const file = (f: string) => fs.readFileSync(path.resolve(__dirname, '../..', f), 'utf8');
    const d = (name: string) => hex('dark', v(name));
    expect(file('web/index.html')).toContain(`<meta name="theme-color" content="${d('gray-50')}" media="(prefers-color-scheme: dark)" />`);
    const mail = file('server/src/mail/layout.ts');
    const scheme = mail.slice(mail.indexOf('prefers-color-scheme: dark'));
    const rule = (selector: string) => scheme.split('\n').find(l => l.trim().startsWith(`${selector} {`)) ?? '';
    expect(rule('.bg')).toContain(d('gray-50'));
    expect(rule('.card')).toContain(`background:${d('white')}`);
    expect(rule('.card')).toContain(`border-color:${d('gray-200')}`);
    expect(rule('.tint')).toContain(d('gray-100'));
    expect(rule('.ink')).toContain(d('gray-900'));
    expect(rule('.muted')).toContain(d('gray-500'));
    expect(rule('.rule')).toContain(d('gray-200'));
    expect(rule('.btn')).toContain(d('brand-600'));
    expect(rule('.btn a')).toContain(d('gray-50'));
    expect(rule('a.link')).toContain(d('brand-600'));
    expect(file('web/scripts/brand-images.mjs')).toContain(`const MARK_ON_DARK_MAIL = '${d('brand-600')}'`);
  });

  for (const theme of ['light', 'dark'] as const) {
    it(`keeps words readable in the ${theme} theme`, () => {
      const low = PAIRS.map(([fg, bg, where]) => ({ fg, bg, where, ratio: +contrast(hex(theme, v(fg)), hex(theme, v(bg))).toFixed(2) })).filter(p => p.ratio < 4.5);
      expect(low).toEqual([]);
    });
  }
});
