import { describe, expect, it } from 'vitest';
import { emailParts } from './EmailAddress';

describe('where an address may wrap', () => {
  it('after the "@" and before each dot, and nowhere else', () => {
    expect(emailParts('ioana.m.ro.dark@example.com')).toEqual(['ioana', '.m', '.ro', '.dark@', 'example', '.com']);
    expect(emailParts('ioana@example.com').join('')).toBe('ioana@example.com');
  });
});
