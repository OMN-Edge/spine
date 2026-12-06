import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Only the plugins name a provider (docs/billing-service.md, "Plugins"): the rest of billing reaches a payment provider through `plugins/payments/index.ts` and an invoicing plugin
 * through `plugins/invoicing/index.ts`, and compares no provider's id. The files that still do are listed with the reason, and the list can only shrink.
 */
const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p: string) => path.relative(src, p);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) { if (name !== '__tests__') walk(p, out); } else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(p);
  }
  return out;
}
const outside = walk(src).filter(f => !rel(f).startsWith('plugins/'));
/** The code of a file without its comments, so prose that names a provider is not a use of one. */
const code = (file: string) => fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');

/** A file outside plugins/ that may still name a provider, and why. */
const NAMES_A_PROVIDER: Record<string, string> = {
  // The providers' settings are read from the environment of the process until they are a company's connections in billing's database (step 2).
  'settings.ts': 'reads the settings of the payment provider and the invoicing plugin',
  // The checklist's step for the link to the tax authority, by the id the operator's page knows.
  'domain/checklist.ts': 'the id of the checklist step for the tax authority link',
  // The tax authority's state of a document, a field of the archive the operator's page filters by.
  'domain/invoices/archive.ts': 'the field the archive is filtered by',
};

describe('only the plugins name a provider', () => {
  it('reaches a provider only through its kind’s registry or interface, never its file', () => {
    const offenders: string[] = [];
    for (const file of outside) {
      for (const m of code(file).matchAll(/from\s+'([^']+)'/g)) {
        const target = path.relative(src, path.resolve(path.dirname(file), m[1]!)).replace(/\.js$/, '.ts');
        if (/^plugins\/(payments\/(?!index|provider)|invoicing\/(?!index|issuer))/.test(target)) offenders.push(`${rel(file)} -> ${target}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('compares no provider’s id outside the plugins, but in the files listed with their reason', () => {
    const offenders = outside.filter(f => /['"`](stripe|billyou|efactura|anaf)['"`]/i.test(code(f))).map(rel).filter(f => !NAMES_A_PROVIDER[f]);
    expect(offenders).toEqual([]);
  });

  it('keeps the list honest: every file on it still names one', () => {
    for (const file of Object.keys(NAMES_A_PROVIDER)) expect(/['"`](stripe|billyou|efactura|anaf)['"`]/i.test(code(path.join(src, file))), file).toBe(true);
  });
});
