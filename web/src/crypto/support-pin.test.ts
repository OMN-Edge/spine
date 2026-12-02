import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pinnedSupportKey, pinSupportKey, supportKeyChanged } from './support-pin';

/** The support key a browser wrote to, kept so that a different one handed out by the server is not written to unasked (S-80). */
describe('the support key this browser wrote to', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  });
  afterEach(() => vi.unstubAllGlobals());

  const ana = new Uint8Array(32).fill(1);
  const ion = new Uint8Array(32).fill(2);

  it('trusts the first key, and holds each account to the one it wrote to', () => {
    expect(supportKeyChanged(ana, 'key-one')).toBe(false);
    pinSupportKey(ana, 'key-one');
    expect(pinnedSupportKey(ana)).toBe('key-one');
    expect(supportKeyChanged(ana, 'key-one')).toBe(false);
    // A different key handed out later is a change, until the person has compared its code and it is kept in its place.
    expect(supportKeyChanged(ana, 'key-two')).toBe(true);
    pinSupportKey(ana, 'key-two');
    expect(supportKeyChanged(ana, 'key-two')).toBe(false);
    // Another account in the same browser has its own.
    expect(supportKeyChanged(ion, 'key-one')).toBe(false);
  });

  it('remembers nothing, and refuses nothing, where the browser keeps nothing', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    pinSupportKey(ana, 'key-one');
    expect(pinnedSupportKey(ana)).toBeNull();
    expect(supportKeyChanged(ana, 'key-two')).toBe(false);
  });
});
