import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLeftoverSealedCache, clearSealedCache, openSealedCache, STORAGE_WAIT_MS } from './sealed-cache';

// Safari, while something still holds the database open: a request it never answers, neither success nor error nor blocked.
const silent = () => ({ onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null }) as unknown as IDBOpenDBRequest;
// A browser that answers: the request succeeds on the next turn.
const answering = (result?: unknown) => {
  const request = { onsuccess: null as null | (() => void), onerror: null, onblocked: null, onupgradeneeded: null, result };
  setTimeout(() => request.onsuccess?.(), 0);
  return request as unknown as IDBOpenDBRequest;
};

const store = new Map<string, string>();
beforeEach(() => {
  vi.useFakeTimers();
  store.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('removing the local copy at sign-out', () => {
  it('ends when the browser never answers, and is tried again at the next unlock', async () => {
    const deleteDatabase = vi.fn(silent);
    vi.stubGlobal('indexedDB', { deleteDatabase });
    let ended = false;
    const clearing = clearSealedCache().then(() => { ended = true; });
    await vi.advanceTimersByTimeAsync(STORAGE_WAIT_MS - 1);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await clearing;
    expect(ended).toBe(true);

    // The next unlock, with nothing holding the database: it is removed, and nothing is left to try.
    deleteDatabase.mockImplementation(() => answering());
    const again = clearLeftoverSealedCache();
    await vi.advanceTimersByTimeAsync(1);
    await again;
    expect(deleteDatabase).toHaveBeenCalledTimes(2);
    await clearLeftoverSealedCache();
    expect(deleteDatabase).toHaveBeenCalledTimes(2);
  });

  it('leaves nothing to try again when the browser removed it', async () => {
    const deleteDatabase = vi.fn(() => answering());
    vi.stubGlobal('indexedDB', { deleteDatabase });
    const clearing = clearSealedCache();
    await vi.advanceTimersByTimeAsync(1);
    await clearing;
    await clearLeftoverSealedCache();
    expect(deleteDatabase).toHaveBeenCalledTimes(1);
  });
});

describe('opening the local copy', () => {
  it('goes on without it when the browser does not open it in time', async () => {
    vi.stubGlobal('indexedDB', { open: vi.fn(silent) });
    vi.stubGlobal('navigator', {});
    const opening = openSealedCache('profile-1');
    await vi.advanceTimersByTimeAsync(STORAGE_WAIT_MS);
    expect(await opening).toBeNull();
  });

  it('closes a connection the browser opens only after it was given up on', async () => {
    const late = { close: vi.fn() };
    const request = { onsuccess: null as null | (() => void), onerror: null, onblocked: null, onupgradeneeded: null, result: late };
    vi.stubGlobal('indexedDB', { open: vi.fn(() => request) });
    vi.stubGlobal('navigator', {});
    const opening = openSealedCache('profile-1');
    await vi.advanceTimersByTimeAsync(STORAGE_WAIT_MS);
    expect(await opening).toBeNull();
    request.onsuccess!();
    expect(late.close).toHaveBeenCalled();
  });

  it('lets go of the storage when a sign-out asks to remove it', async () => {
    const db = { close: vi.fn(), onversionchange: null as null | (() => void), transaction: () => { throw new Error('no store in this test'); } };
    vi.stubGlobal('indexedDB', { open: vi.fn(() => answering(db)) });
    vi.stubGlobal('navigator', {});
    const opening = openSealedCache('profile-1');
    await vi.advanceTimersByTimeAsync(1);
    await opening;
    expect(db.onversionchange).toBeTypeOf('function');
    db.onversionchange!();
    expect(db.close).toHaveBeenCalled();
  });
});
