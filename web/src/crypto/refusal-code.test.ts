import { describe, expect, it } from 'vitest';
import { refusalCode } from './vault-client';

/** A refusal read at once, as bytes (the core's file system reads an object so): its code reaches the caller, so a damaged object is told apart (S-159). */
describe('the code of a refusal read as bytes', () => {
  const bytes = (text: string) => new TextEncoder().encode(text).buffer;
  it('is the code the server gave', () => {
    expect(refusalCode(bytes(JSON.stringify({ error: 'this object’s stored bytes are damaged', code: 'damaged' })))).toBe('damaged');
  });
  it('is none for a body that is not a refusal', () => {
    expect(refusalCode(bytes('not json'))).toBeUndefined();
    expect(refusalCode(bytes('{"error":"x"}'))).toBeUndefined();
    expect(refusalCode(bytes('{"code":7}'))).toBeUndefined();
    expect(refusalCode(null)).toBeUndefined();
  });
});
