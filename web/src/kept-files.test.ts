import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api/http';

const mocks = vi.hoisted(() => ({
  studySize: vi.fn(), accept: vi.fn(), remove: vi.fn(), dropStudy: vi.fn(),
}));
vi.mock('./api', () => ({
  api: { inboxes: { studySize: mocks.studySize, studyRange: vi.fn(), dropStudy: mocks.dropStudy }, keptFiles: { accept: mocks.accept, piece: vi.fn(), finish: vi.fn(), remove: mocks.remove, list: vi.fn(), readPiece: vi.fn() } },
}));

import { keepAsking, takeIn } from './kept-files';
import type { KeptFileView } from './api/records';

/**
 * The files a clinic sent with a visit, kept and not read (docs/integrations.md, "A large file in a visit"): one whose clinic copy is gone from Spine cannot
 * be read on, and is removed, not left to be tried again for ever; a list that could not be read is asked for again. Invented file.
 */
const file = (over: Partial<KeptFileView> = {}): KeptFileView => ({
  id: 'study-0123456789abcdef', name: 'cbct-exemplu.zip', type: 'application/zip', size: 9_000_000, pieces: 1, sent_by: 'Cabinet Dr. Exemplu via Mesiodens', sent_at: '2026-12-09T10:00:00.000Z',
  state: 'saving', created_at: '2026-12-09T10:05:00.000Z',
  offer: { inbox: 'inbox-of-sofia-0001', study: 'study-0123456789abcdef', key: 'k'.repeat(43), hash: 'h'.repeat(43), chunks: 3, sealed: 9_000_220 }, ...over,
});

describe('a kept file being saved', () => {
  beforeEach(() => { Object.values(mocks).forEach(m => m.mockReset()); mocks.accept.mockResolvedValue({ file: file(), held: [] }); mocks.remove.mockResolvedValue({ ok: true }); mocks.dropStudy.mockResolvedValue({ ok: true }); });

  it('is removed, with what was saved of it, when Spine no longer has the clinic’s copy', async () => {
    mocks.studySize.mockRejectedValue(new ApiError('no such study, or its time has passed', 404, 'not_found'));
    await takeIn(file());
    expect(mocks.remove).toHaveBeenCalledWith('study-0123456789abcdef');
    expect(mocks.dropStudy).toHaveBeenCalledWith('inbox-of-sofia-0001', 'study-0123456789abcdef', 'declined', undefined);
  });

  it('is left to be tried again when Spine could not be reached', async () => {
    mocks.studySize.mockRejectedValue(new ApiError('the server is away', 503));
    await takeIn(file({ id: 'study-another-00000001' }));
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});

describe('asking for the list of kept files', () => {
  it('asks again until it is read, and no longer once stopped', async () => {
    vi.useFakeTimers();
    try {
      const answers = [false, false, true];
      const read = vi.fn(async () => answers.shift() ?? true);
      const stop = keepAsking(read, 10_000, (fn, ms) => setTimeout(fn, ms), clearTimeout);
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(read).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read).toHaveBeenCalledTimes(3);
      const failing = vi.fn(async () => false);
      const stop2 = keepAsking(failing, 10_000, (fn, ms) => setTimeout(fn, ms), clearTimeout);
      await vi.advanceTimersByTimeAsync(0);
      stop2();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(failing).toHaveBeenCalledTimes(1);
      stop();
    } finally { vi.useRealTimers(); }
  });
});
