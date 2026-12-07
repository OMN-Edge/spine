import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { forgetInvite, keepInvite, pendingInvite, rememberJoined, recentlyJoined, rememberTookOver, recentlyTookOver, whereGone } from './invite';

/** A tab's session storage, as far as the helpers use it. */
function fakeSession() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
}

describe('that joining worked, for the page of people', () => {
  beforeEach(() => { (globalThis as { sessionStorage?: unknown }).sessionStorage = fakeSession(); });
  afterEach(() => { delete (globalThis as { sessionStorage?: unknown }).sessionStorage; });

  it('is there for a page drawn again right after, and for a minute', () => {
    expect(recentlyJoined(1_000)).toBe('');
    rememberJoined('owner@example.com', 1_000);
    expect(recentlyJoined(1_000)).toBe('owner@example.com');
    expect(recentlyJoined(1_000 + 59_999)).toBe('owner@example.com');
  });

  it('is not shown on a later visit', () => {
    rememberJoined('owner@example.com', 1_000);
    expect(recentlyJoined(1_000 + 60_000)).toBe('');
    expect(recentlyJoined(500)).toBe(''); // a clock that went back is not a reason to show it
  });

  it('says nothing, and breaks nothing, where the browser keeps nothing or what was kept is not ours', () => {
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    expect(() => rememberJoined('owner@example.com')).not.toThrow();
    expect(recentlyJoined()).toBe('');
    (globalThis as { sessionStorage?: unknown }).sessionStorage = { getItem: () => '{"owner":42,"at":"x"}', setItem: () => undefined, removeItem: () => undefined };
    expect(recentlyJoined()).toBe('');
    (globalThis as { sessionStorage?: unknown }).sessionStorage = { getItem: () => 'not json', setItem: () => undefined, removeItem: () => undefined };
    expect(recentlyJoined()).toBe('');
  });
});

describe('that records were just taken over, for the page of people', () => {
  beforeEach(() => { (globalThis as { sessionStorage?: unknown }).sessionStorage = fakeSession(); });
  afterEach(() => { delete (globalThis as { sessionStorage?: unknown }).sessionStorage; });

  it('is there for a minute after, and not before or later, and breaks nothing where nothing is kept', () => {
    expect(recentlyTookOver(1_000)).toBe(false);
    rememberTookOver('p-alex', 1_000);
    expect(recentlyTookOver(1_000 + 59_999)).toBe(true);
    expect(recentlyTookOver(1_000 + 60_000)).toBe(false);
    expect(recentlyTookOver(500)).toBe(false);
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    expect(() => rememberTookOver('p-alex')).not.toThrow();
    expect(recentlyTookOver()).toBe(false);
  });

  it('sends the page of records just taken over, drawn again at their old address, to their new page, and any other gone person to the list', () => {
    rememberTookOver('p-alex', 1_000);
    expect(whereGone('grant:g-1', ['p-own', 'p-alex'], 2_000)).toBe('/people/p-alex');
    expect(whereGone('grant:g-1', ['p-own'], 2_000)).toBe('/profiles');
    expect(whereGone('p-alex', ['p-own'], 2_000)).toBe('/profiles');
    expect(whereGone('grant:g-1', ['p-own', 'p-alex'], 61_000)).toBe('/profiles');
  });
});

describe('an invitation followed from its link', () => {
  beforeEach(() => { (globalThis as { localStorage?: unknown }).localStorage = fakeSession(); });
  afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });

  it('is kept in the browser for a day, so the tab the confirmation link opens still has it', () => {
    keepInvite('ABCD-EFGH', 1_000);
    expect(pendingInvite(1_000 + 23 * 3_600_000)).toBe('ABCD-EFGH');
    expect(pendingInvite(1_000 + 24 * 3_600_000)).toBeNull();
    expect(pendingInvite(1_000)).toBeNull(); // gone once it ran out
  });

  it('is forgotten once used or declined', () => {
    keepInvite('ABCD-EFGH', 1_000);
    forgetInvite();
    expect(pendingInvite(1_000)).toBeNull();
  });
});

