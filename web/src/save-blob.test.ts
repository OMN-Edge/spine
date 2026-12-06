import { afterEach, describe, expect, it, vi } from 'vitest';
import { REVOKE_AFTER_MS, saveBlob } from './save-blob';

describe('saving a file made on the device', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('clicks a link to it inside the page and takes its address back only a minute later, never at once (Safari cancelled the download)', () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const link = { click: () => events.push('click'), remove: () => events.push('remove'), href: '', download: '' };
    vi.stubGlobal('document', { createElement: () => link, body: { appendChild: () => events.push('append') } });
    const blobs: Blob[] = [];
    vi.stubGlobal('URL', { createObjectURL: (b: Blob) => { blobs.push(b); return 'blob:x'; }, revokeObjectURL: (h: string) => events.push(`revoke ${h}`) });

    saveBlob(new Uint8Array([1, 2, 3]), 'paper.pdf', 'application/pdf');
    expect(link.download).toBe('paper.pdf');
    expect(blobs[0]!.type).toBe('application/pdf');
    expect(events).toEqual(['append', 'click', 'remove']);
    vi.advanceTimersByTime(REVOKE_AFTER_MS - 1);
    expect(events).not.toContain('revoke blob:x');
    vi.advanceTimersByTime(1);
    expect(events).toContain('revoke blob:x');
    expect(REVOKE_AFTER_MS).toBeGreaterThanOrEqual(60_000);
  });
});
