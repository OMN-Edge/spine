import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { action, buttonClass, outlinedButtonClass, secondaryButtonClass } from './buttons';

/**
 * An action button is asked of `action()` (docs/design.md, "Shapes"), never written out by hand: about 140 were, in 68 files, and had drifted into some
 * seventy looks (six paddings, three greys of outline, the card's corner on a button). A string in the page's code that spells out a filled, a red or an
 * outlined action fails here, with where it is.
 */
const src = join(__dirname, '..');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const path = join(dir, e.name);
  if (e.isDirectory()) return files(path);
  return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path] : [];
});

/** The pieces of class text in a file: its quoted strings, and a template's text between its `${...}`. */
const pieces = (code: string): string[] => [...code.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g)].flatMap(m => (m[1] ?? m[2] ?? m[3] ?? '').split(/\$\{[^}]*\}/));

/** What spells out an action by hand. An icon in a circle (`rounded-full` with its size) and the top bar's control are kinds of their own. */
function handWritten(piece: string): string | null {
  const t = piece.split(/\s+/);
  if (t.includes('rounded-full')) return null;
  if (t.includes('bg-brand-600') && t.includes('hover:bg-brand-700')) return 'a filled action';
  if (t.includes('bg-red-600') && t.includes('hover:bg-red-700')) return 'a red action';
  const outline = t.some(x => /^border-gray-[234]00$/.test(x)) && t.some(x => /^hover:bg-(gray-50|gray-100|white)$/.test(x));
  if (outline && t.some(x => /^px-/.test(x)) && t.some(x => /^rounded(-lg)?$/.test(x))) return 'an outlined action';
  return null;
}

const ALLOWED = new Set(['components/buttons.ts', 'components/LanguageSwitcher.tsx']);

describe('action buttons', () => {
  it('are asked of action(), not written out by hand', () => {
    const found: string[] = [];
    for (const file of files(src)) {
      const name = relative(src, file);
      if (ALLOWED.has(name)) continue;
      for (const piece of pieces(readFileSync(file, 'utf8'))) {
        const kind = handWritten(piece);
        if (kind) found.push(`${name}: ${kind} written by hand ("${piece.trim().slice(0, 80)}")`);
      }
    }
    expect(found).toEqual([]);
  });

  it('finds one written by hand', () => {
    expect(handWritten('mt-2 rounded bg-brand-600 px-4 py-1.5 text-sm text-white hover:bg-brand-700')).toBe('a filled action');
    expect(handWritten('rounded-lg border border-gray-300 px-3 py-1.5 text-gray-600 hover:bg-white')).toBe('an outlined action');
    expect(handWritten('flex h-8 w-8 rounded-full bg-brand-600 hover:bg-brand-700')).toBeNull();
  });

  it('have the 4px corner of an action, two weights and three sizes', () => {
    for (const cls of [action(), action({ kind: 'outlined', size: 'sm' }), action({ kind: 'danger', size: 'lg', full: true }), action({ kind: 'onBand' }), buttonClass, secondaryButtonClass, outlinedButtonClass]) {
      expect(cls.split(' ')).toContain('rounded');
      expect(cls).not.toMatch(/rounded-(lg|full)/);
      expect(cls).toContain('disabled:opacity-50');
    }
    expect(buttonClass.split(' ')).toContain('w-full');
    expect(outlinedButtonClass).toBe(action({ kind: 'outlined', size: 'sm' }));
  });
});
