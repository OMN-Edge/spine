import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The package is for any app: it imports React and its own files, nothing of the app that uses it (Spine's or another's). */
describe('what chat-kit imports', () => {
  const dir = join(import.meta.dirname, '..');
  const files = readdirSync(dir).filter(f => /\.tsx?$/.test(f));

  it('is React and its own files only', () => {
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      // An import or export from a module, a bare import of one for its effects, and a dynamic import.
      const imports = [...readFileSync(join(dir, file), 'utf8').matchAll(/(?:^|\n)\s*(?:import|export)\s[^'"\n]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => (m[1] ?? m[2] ?? m[3])!);
      for (const from of imports) expect(from, `${file} imports ${from}`).toMatch(/^(react|\.\/[\w-]+\.js)$/);
    }
  });

  it('names no app: no Spine, no route of one, no colour of one', () => {
    for (const file of [...files, 'style.css']) {
      const text = readFileSync(join(dir, file), 'utf8');
      expect(text, file).not.toMatch(/spine|brand-\d|\/documents\/|\/checkout/i);
    }
  });
});
