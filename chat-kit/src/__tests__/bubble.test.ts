import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { movedBubble, snapBubble, tuckAfter } from '../bubble';

describe('the chat’s button moved on a phone', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  });
  afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });

  it('settles against the nearer edge, at the height it was let go, off the header and the bottom edge', () => {
    expect(snapBubble(60, 400, 390, 844, 44)).toEqual({ side: 'left', bottom: 422 });
    expect(snapBubble(300, 700, 390, 844, 44)).toEqual({ side: 'right', bottom: 122 });
    expect(snapBubble(300, 5, 390, 844, 44).bottom).toBe(844 - 72 - 44);
    expect(snapBubble(300, 840, 390, 844, 44).bottom).toBe(16);
  });

  it('starts where it was left on this device, under the app’s own key, and nowhere when what is kept is not a place', () => {
    expect(movedBubble('app.bubble')).toBeNull();
    localStorage.setItem('app.bubble', JSON.stringify({ side: 'left', bottom: 300 }));
    expect(movedBubble('app.bubble')).toEqual({ side: 'left', bottom: 300 });
    expect(movedBubble('other.bubble')).toBeNull();
    localStorage.setItem('app.bubble', '{"side":"up"}');
    expect(movedBubble('app.bubble')).toBeNull();
    delete (globalThis as { localStorage?: unknown }).localStorage;
    expect(movedBubble('app.bubble')).toBeNull();
  });

  it('steps aside read downwards past the top, comes back read upwards, and a small move changes nothing', () => {
    expect(tuckAfter(0, 300)).toBe(true);
    expect(tuckAfter(300, 200)).toBe(false);
    expect(tuckAfter(0, 60)).toBe(false);
    expect(tuckAfter(300, 304)).toBeNull();
  });
});
