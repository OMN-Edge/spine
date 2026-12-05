// The palette in palette.js: every colour is set in both themes, and the pairs the screens put words on read in both (docs/design.md: 4.5:1).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { HUES, contrast, dark, hex, light } from '../palette.js';
import { LOCK_COLOURS } from './lock-picture';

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
  ['--button-fg', '--button', 'the main button as drawn (in the dark theme, the vertebrae’s green and cream)'],
  ['--button-fg', '--button-hover', 'the main button under the pointer'],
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

/** The labels a reader tells apart by colour: [what it says, its ground, its words] (DocumentCard.tsx, DocumentPage.tsx). */
const LABELS: Array<[string, string, string]> = [
  ['a lab result', 'sky-100', 'sky-800'],
  ['a consultation', 'indigo-100', 'indigo-700'],
  ['imaging', 'purple-100', 'purple-700'],
  ['a prescription', 'yellow-100', 'yellow-700'],
  ['a discharge note', 'orange-100', 'orange-700'],
  ['done', 'green-100', 'green-700'],
  ['to check', 'amber-100', 'amber-700'],
  ['another document', 'gray-100', 'gray-600'],
];

/** A colour in OKLab, where equal distances look about equally different. */
function oklab(colour: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(colour.slice(i, i + 2), 16) / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
/** How different two colours look, on a scale where 100 is black to white. */
const apart = (a: string, b: string) => 100 * Math.hypot(...oklab(a).map((x, i) => x - oklab(b)[i]));
/** A colour's hue in degrees, and the turn between two hues. */
const hue = (colour: string) => (Math.atan2(oklab(colour)[2], oklab(colour)[1]) * 180) / Math.PI;
const turn = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('the palette', () => {
  it('sets every colour in both themes', () => {
    expect(Object.keys(dark).sort()).toEqual(Object.keys(light).sort());
  });

  // A label is told from the others by its colour, so no two may come close, in either theme: with Gruvbox's own hues a prescription and
  // "to check" were one colour and a consultation's label was a grey one.
  it('keeps the labels apart in both themes', () => {
    for (const theme of ['light', 'dark'] as const) {
      const near: string[] = [];
      LABELS.forEach(([a, groundA, wordsA], i) => LABELS.slice(i + 1).forEach(([b, groundB, wordsB]) => {
        const ground = apart(hex(theme, v(groundA)), hex(theme, v(groundB)));
        const words = apart(hex(theme, v(wordsA)), hex(theme, v(wordsB)));
        if (ground < 1.5 || words < 4) near.push(`${theme}: ${a} and ${b} (ground ${ground.toFixed(1)}, words ${words.toFixed(1)})`);
      }));
      expect(near).toEqual([]);
    }
  });

  // A colour means the same in both themes: each name stays in its colour family (green is "done" in both, amber "to check"). The room is
  // wide because the dark theme tells its cool labels apart by hue, where the light one does it by strength.
  it('keeps each hue in the same colour family in both themes', () => {
    const far = ['brand', ...HUES].map(name => ({ name, degrees: Math.round(turn(hue(hex('light', v(`${name}-600`))), hue(hex('dark', v(`${name}-600`))))) })).filter(h => h.degrees > 45);
    expect(far).toEqual([]);
  });

  // A band is the public pages' section that stands out ("Who can see what", what Spine does not protect against): further from the ground
  // than a tinted section, in both themes. In the dark theme it was a shade darker than the ground, and read as more of the page.
  it('sets a band apart from the page, more than a tinted section', () => {
    for (const theme of ['light', 'dark'] as const) {
      const band = apart(hex(theme, '--band'), hex(theme, '--paper')), tint = apart(hex(theme, '--tint'), hex(theme, '--paper'));
      expect({ theme, apart: band > 10 && band > tint }).toEqual({ theme, apart: true });
    }
  });

  // A drawn sheet keeps its ink and its pine stamp in both themes; only the paper turns cream. A choice made on the sheet (the front page's
  // language) is in the stamp's colour, with white words: the page's accent, Gruvbox's aqua in the dark theme, is 1.9:1 on the cream.
  it('keeps the stamp, and a choice made on a drawn sheet, readable on the sheet in both themes', () => {
    for (const theme of ['light', 'dark'] as const) {
      const stamp = hex(theme, '--stamp');
      const ratios = { theme, stamp: contrast(stamp, hex(theme, '--sheet')) >= 4.5, words: contrast('#ffffff', stamp) >= 4.5 };
      expect(ratios).toEqual({ theme, stamp: true, words: true });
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
    // The main button as the app draws it in dark (its own tokens), the address under it in the brand's aqua, the stop link in the footer's grey.
    expect(rule('.btn')).toContain(d('--button'));
    expect(rule('.btn a')).toContain(d('--button-fg'));
    expect(rule('a.link')).toContain(d('brand-600'));
    expect(rule('a.stop')).toContain(d('gray-500'));
    // The lock-screen picture, drawn on a canvas.
    expect(LOCK_COLOURS).toEqual({ ground: d('gray-50'), card: d('white'), line: d('gray-200'), words: d('gray-900'), name: d('gray-950'), label: d('gray-500'), mark: d('brand-600'), alert: d('red-600') });
    expect(file('web/scripts/brand-images.mjs')).toContain(`const MARK_ON_DARK_MAIL = '${d('brand-600')}'`);
  });

  for (const theme of ['light', 'dark'] as const) {
    it(`keeps words readable in the ${theme} theme`, () => {
      const low = PAIRS.map(([fg, bg, where]) => ({ fg, bg, where, ratio: +contrast(hex(theme, v(fg)), hex(theme, v(bg))).toFixed(2) })).filter(p => p.ratio < 4.5);
      expect(low).toEqual([]);
    });
  }
});
