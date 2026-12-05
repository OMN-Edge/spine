import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A date is written one way across the owner's screens (T-84, then the stage 6 render): Spine's box (`DateInput`) wherever a date is typed, never the
 * browser's own date box beside it, which writes it its way (16/09/2025 above 2025-09-16). The admin pages are the operator's and are left out.
 */
describe('the owner’s date boxes', () => {
  it('are all Spine’s box', () => {
    const dirs = ['pages', 'components'].map(d => join(__dirname, '..', d));
    const offenders = dirs.flatMap(dir => readdirSync(dir).filter(f => f.endsWith('.tsx') && !/test|Admin|DateInput/.test(f))
      .filter(f => readFileSync(join(dir, f), 'utf8').includes('type="date"')).map(f => f));
    expect(offenders).toEqual([]);
    expect(readFileSync(join(__dirname, '..', 'components', 'DocumentReviewForm.tsx'), 'utf8')).toMatch(/<DateInput id="d-date"/);
  });
});
