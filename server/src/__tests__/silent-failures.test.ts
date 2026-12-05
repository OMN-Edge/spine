import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * S9 (docs/structure-rules.md): work whose failure nobody waits on still says why it failed. A rejection swallowed with `() => undefined` or
 * `() => {}` hides a lost count, a mail never sent or a copy never removed; the production code uses `logFailure(what)` (`failure.ts`) instead.
 * The few places that may swallow one are listed here with the reason.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const ROOTS = ['server/src', 'packages/anaf/src', 'packages/billing/src'];

/** `file: the line's text, trimmed` → why swallowing is right there. */
const ALLOWED: Record<string, string> = {
  // An error answer's body is read only to learn Stripe's code; a body that is not JSON has none, and the status is reported either way.
  'packages/billing/src/providers/stripe.ts': 'res.json().then(b => (b as { error?: { code?: unknown } } | null)?.error?.code, () => undefined)',
};

const SILENT = /(?:\.catch\(\s*|,\s*)\(\s*\)\s*=>\s*(?:undefined|\{\s*\})\s*\)/;

function productionFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['__tests__', '__integration__', 'testing'].includes(entry.name)) continue;
      out.push(...productionFiles(full));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

describe('no failure is swallowed in silence (S9)', () => {
  it('production code of the server and the packages does not catch a rejection with () => undefined or () => {}, outside the reasoned list', () => {
    const found: string[] = [];
    for (const root of ROOTS)
      for (const file of productionFiles(path.join(repo, root))) {
        const rel = path.relative(repo, file);
        for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
          if (!SILENT.test(line)) continue;
          const allowed = ALLOWED[rel];
          if (allowed && line.includes(allowed)) continue;
          found.push(`${rel}: ${line.trim()}`);
        }
      }
    expect(found).toEqual([]);
  });

  it('the pattern catches both spellings, so the check above can fail', () => {
    expect(SILENT.test('x.catch(() => undefined);')).toBe(true);
    expect(SILENT.test('x.catch(() => {});')).toBe(true);
    expect(SILENT.test('x.then(ok, () => undefined);')).toBe(true);
    expect(SILENT.test('x.catch(logFailure(\'a mail\'));')).toBe(false);
  });
});
