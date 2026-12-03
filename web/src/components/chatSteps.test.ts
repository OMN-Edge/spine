import { describe, expect, it } from 'vitest';
import { stepText } from './chatSteps';

/** The reader of a share is not the patient: the assistant's steps there do not say "your" (T-64). */
const t = (s: string, v: Record<string, string | number> = {}) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''));

describe('what the assistant is doing, said to whom', () => {
  it('speaks of the owner’s own documents in the owner’s chat', () => {
    expect(stepText(t, { kind: 'search' })).toBe('Searching your documents');
    expect(stepText(t, { kind: 'tests' })).toBe('Checking which tests you have');
  });

  it('speaks of the shared documents on a share', () => {
    expect(stepText(t, { kind: 'search' }, true)).toBe('Searching the shared documents');
    expect(stepText(t, { kind: 'tests' }, true)).toBe('Checking which tests are shared');
    expect(stepText(t, { kind: 'open', detail: 'Blood count' }, true)).toBe('Reading “Blood count”');
  });
});
