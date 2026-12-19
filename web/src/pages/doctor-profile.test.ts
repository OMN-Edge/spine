import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { keyCheck } from './DoctorProfile';

/** A patient who scanned a doctor's sign: the address carries the whole fingerprint of the doctor's key (`practiceAddress`), and both pages compare it whole. */
describe('the key a scanned sign carries', () => {
  const print = 'A'.repeat(21) + 'b'.repeat(22);

  it('is the same as the practice’s whole fingerprint, and different from anything else', () => {
    expect(keyCheck(`#k=${print}`, print)).toBe('same');
    expect(keyCheck(`#k=${print}`, 'c'.repeat(43))).toBe('different');
    expect(keyCheck('', print)).toBe('none');
  });

  it('has no answer while the fingerprint of the practice’s key is still worked out, and Connect waits for one', () => {
    expect(keyCheck(`#k=${print}`, undefined)).toBe('pending');
    expect(keyCheck('', undefined)).toBe('none');
    expect(keyCheck(`#k=${print}`, '')).toBe('none');
    const page = readFileSync(new URL('./DoctorProfile.tsx', import.meta.url), 'utf8');
    expect(page).toContain("disabled={busy || check === 'pending' || check === 'different'}");
    expect(page).toContain("if (!unlocked || !slug || check === 'pending' || check === 'different') return;");
  });

  it('is compared with the fingerprint on the connect page too, not with the eight characters a person reads, which always differed and kept Connect off', () => {
    expect(keyCheck(`#k=${print}`, print.slice(0, 8))).toBe('different');
    const page = readFileSync(new URL('./DoctorProfile.tsx', import.meta.url), 'utf8');
    expect(page.match(/keyCheck\(location\.hash, (\w+)\)/g)).toEqual(['keyCheck(location.hash, print)', 'keyCheck(location.hash, print)']);
  });
});
