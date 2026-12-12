import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { KeptFileView } from '../api/records';

const shown = vi.hoisted(() => ({ files: [] as unknown[] }));
vi.mock('../kept-files', () => ({
  useKeptFiles: () => ({ files: shown.files, reload: async () => true, progress: () => null, failure: () => null }),
  continueSaving: async () => undefined, takeIn: async () => undefined, decline: async () => undefined, removeKept: async () => undefined, downloadFile: async () => undefined,
}));

import KeptFiles from './KeptFiles';

Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '' } },
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ');
const base: KeptFileView = { id: 'study-0123456789abcdef', name: 'cbct-exemplu.zip', type: 'application/zip', size: 9_000_000, pieces: 1, sent_by: 'Cabinet Dr. Exemplu via Mesiodens', sent_at: '2026-12-09T10:00:00.000Z', state: 'offered', offer: null, created_at: '2026-12-09T10:05:00.000Z' };

describe('the large files a clinic sent, on the Upload page', () => {
  it('offers one to take in or decline, with its size and who sent it', () => {
    shown.files = [base];
    const html = text(renderToStaticMarkup(<KeptFiles />));
    expect(html).toContain('cbct-exemplu.zip');
    expect(html).toContain('Take it in');
    expect(html).toContain('Decline');
    expect(html).toContain('Sent by Cabinet Dr. Exemplu via Mesiodens');
  });

  it('lets a file being saved be removed as well as continued, so one whose clinic copy is gone is not stuck', () => {
    shown.files = [{ ...base, state: 'saving' }];
    const html = text(renderToStaticMarkup(<KeptFiles />));
    expect(html).toContain('Continue saving');
    expect(html).toContain('Remove');
  });

  it('lets a file that is whole be downloaded or removed', () => {
    shown.files = [{ ...base, state: 'ready' }];
    const html = text(renderToStaticMarkup(<KeptFiles />));
    expect(html).toContain('Download');
    expect(html).toContain('Remove');
  });
});
