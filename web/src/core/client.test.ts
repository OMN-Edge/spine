import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { appFetch, device, deviceFetch, reader, readingShare, SAVE_STATE_CHANGED, UnsavedChangesError } from './client';

/** A stand-in for the core's worker: it answers what the page sends, and refuses to lock while it says it has unsaved changes. */
class FakeWorker {
  static last: FakeWorker;
  static refuseLock = true;
  static failLockWith: { name: string; message: string; code?: string } | null = null;
  /** A worker whose script could not be loaded: it says so with an error, never with 'loaded'. */
  static failsToLoad = false;
  /** Requests for records are answered by the test, as a stream. */
  static holdRequests = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  sent: Array<Record<string, unknown>> = [];
  constructor() {
    FakeWorker.last = this;
    if (FakeWorker.failsToLoad) queueMicrotask(() => this.onerror?.({ message: 'the script could not be loaded' } as ErrorEvent));
    else queueMicrotask(() => this.say({ id: 0, trace: 'loaded' }));
  }
  say(data: unknown) { this.onmessage?.({ data } as MessageEvent); }
  postMessage(message: Record<string, unknown>) {
    this.sent.push(message);
    const id = message.id as number;
    if (message.type === 'request' && FakeWorker.holdRequests) return;
    queueMicrotask(() => {
      if (message.type === 'lock' && FakeWorker.failLockWith) this.say({ id, ok: false, error: FakeWorker.failLockWith });
      else if (message.type === 'lock' && FakeWorker.refuseLock && !message.force) this.say({ id, ok: false, error: { name: 'Error', message: 'some changes are not saved yet', code: 'unsaved' } });
      else this.say({ id, ok: true });
    });
  }
  terminate() { this.terminated = true; }
}

beforeEach(() => {
  FakeWorker.refuseLock = true;
  FakeWorker.failLockWith = null;
  FakeWorker.failsToLoad = false;
  FakeWorker.holdRequests = false;
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('window', new EventTarget());
});
afterEach(async () => { await device.lock(true).catch(() => undefined); vi.unstubAllGlobals(); });

describe('opening the device’s core', () => {
  it('first removes the local copy a sign-out left behind, whichever way the person came in', async () => {
    const marks = new Map([['spine-sealed-leftover', '1']]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => marks.get(k) ?? null, setItem: (k: string, v: string) => marks.set(k, v), removeItem: (k: string) => marks.delete(k) });
    const deleteDatabase = vi.fn(() => { const r = { onsuccess: null as null | (() => void), onerror: null, onblocked: null }; setTimeout(() => r.onsuccess?.(), 0); return r; });
    vi.stubGlobal('indexedDB', { deleteDatabase });
    await device.unlock(new Uint8Array(32));
    expect(deleteDatabase).toHaveBeenCalledTimes(1);
    expect(marks.has('spine-sealed-leftover')).toBe(false);
    await device.lock(true);
    marks.set('spine-sealed-leftover', '1');
    await device.unlockWithPasskey({ credentialId: 'c', wrapped: 'w', prf: new Uint8Array(32) } as never);
    expect(deleteDatabase).toHaveBeenCalledTimes(2);
  });
});

describe('locking the device’s core from the page', () => {
  it('stops with UnsavedChangesError, and keeps the core open, when the worker holds changes the vault does not have', async () => {
    await device.unlock(new Uint8Array(32));
    const worker = FakeWorker.last;
    await expect(device.lock()).rejects.toBeInstanceOf(UnsavedChangesError);
    expect(worker.terminated).toBe(false);
    expect(device.isOpen()).toBe(true);
    expect(worker.sent.at(-1)).toMatchObject({ type: 'lock', force: false });
  });

  it('locks anyway when the person chose to lose them', async () => {
    await device.unlock(new Uint8Array(32));
    const worker = FakeWorker.last;
    await device.lock(true);
    expect(worker.sent.at(-1)).toMatchObject({ type: 'lock', force: true });
    expect(worker.terminated).toBe(true);
    expect(device.isOpen()).toBe(false);
  });

  it('locks when there is nothing unsaved', async () => {
    FakeWorker.refuseLock = false;
    await device.unlock(new Uint8Array(32));
    const worker = FakeWorker.last;
    await device.lock();
    expect(worker.terminated).toBe(true);
  });

  it('refuses what is asked of a worker that never started, and still signs out, rather than waiting for ever', async () => {
    FakeWorker.failsToLoad = true;
    await expect(device.unlock(new Uint8Array(32))).rejects.toThrow('the script could not be loaded');
    const worker = FakeWorker.last;
    // Asked after the failure was said: before, this waited on a start that would never come.
    await expect(device.profiles()).rejects.toThrow('the script could not be loaded');
    await device.lock();
    expect(worker.terminated).toBe(true);
    expect(device.isOpen()).toBe(false);
  });

  it('still lets go of a worker that is gone, which has nothing left to save', async () => {
    FakeWorker.failLockWith = { name: 'CoreError', message: 'the core could not start' };
    await device.unlock(new Uint8Array(32));
    const worker = FakeWorker.last;
    await device.lock();
    expect(worker.terminated).toBe(true);
    expect(device.isOpen()).toBe(false);
  });
});

describe('a streamed reply from the core', () => {
  it('ends in an error where it broke off, not as a whole reply', async () => {
    await device.unlock(new Uint8Array(32));
    const worker = FakeWorker.last;
    FakeWorker.holdRequests = true;
    const asked = deviceFetch('/api/chat/ask', { method: 'POST', body: '{}' });
    await new Promise(r => setTimeout(r, 0));
    const id = worker.sent.at(-1)!.id as number;
    // A streamed reply comes as its head, then its pieces, then its end.
    worker.say({ id, ok: true, status: 200, headers: { 'content-type': 'application/x-ndjson' }, stream: true });
    const res = await asked;
    const reading = res.text();
    worker.say({ id, chunk: new TextEncoder().encode('{"type":"step"}\n').buffer });
    worker.say({ id, end: true, error: 'the model service answered 500' });
    await expect(reading).rejects.toThrow('the model service answered 500');
  });
});

describe('what the page is told about saving', () => {
  it('keeps the state the worker announces and says on the window that it changed', async () => {
    await device.unlock(new Uint8Array(32));
    const told: string[] = [];
    (window as unknown as EventTarget).addEventListener(SAVE_STATE_CHANGED, () => told.push(JSON.stringify(device.saveState)));
    FakeWorker.last.say({ id: 0, save: { unsaved: true, error: 'offline' } });
    expect(device.saveState).toEqual({ unsaved: true, error: 'offline' });
    expect(told).toEqual([JSON.stringify({ unsaved: true, error: 'offline' })]);
  });

  it('forgets it when the core is locked', async () => {
    FakeWorker.refuseLock = false;
    await device.unlock(new Uint8Array(32));
    FakeWorker.last.say({ id: 0, save: { unsaved: true, error: 'offline' } });
    await device.lock();
    expect(device.saveState).toEqual({ unsaved: false, error: null, older: false });
  });
});

describe('what the owner of a share is told of its reading', () => {
  it('notes a question the support desk’s assistant answers from the records, as it notes a page opened (SECURITY.md S-121)', async () => {
    const told = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', told);
    vi.spyOn(reader, 'fetch').mockResolvedValue(new Response('{}'));
    readingShare('link-1', 'check-1');
    await appFetch('/api/share/link-1/desk-assist', { method: 'POST', body: '{}' });
    expect(told).toHaveBeenCalledWith('/api/shared/link-1/opened', expect.objectContaining({ method: 'POST', body: JSON.stringify({ check: 'check-1' }) }));
    readingShare(null);
  });
});
