import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api/http';

const mocks = vi.hoisted(() => ({
  studySize: vi.fn(), accept: vi.fn(), remove: vi.fn(), dropStudy: vi.fn(), told: vi.fn(), list: vi.fn(), entry: vi.fn(),
}));
vi.mock('./api', () => ({
  api: { inboxes: { studySize: mocks.studySize, studyRange: vi.fn(), dropStudy: mocks.dropStudy }, keptFiles: { accept: mocks.accept, piece: vi.fn(), finish: vi.fn(), remove: mocks.remove, list: mocks.list, entry: mocks.entry, readPiece: vi.fn(), told: mocks.told } },
}));

import { keepAsking, makeMissingEntries, takeIn, tellTaken, tellUntold } from './kept-files';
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

describe('a file kept before each was an entry among the documents', () => {
  it('has its entry made from what is held of it, once, and one that has an entry is left alone', async () => {
    const old = file({ id: 'study-kept-before-0001', name: 'CBCT exemplu', state: 'ready', offer: null, source_file_id: null });
    mocks.list.mockResolvedValue({ files: [old, file({ id: 'study-with-entry-0001', source_file_id: 'upload-1' })] });
    // Another person was opened between the list and the asking: not found there, and asked for again once this one is open.
    mocks.entry.mockRejectedValueOnce(new ApiError('not found', 404));
    expect(await makeMissingEntries(k => k)).toBe(0);
    mocks.entry.mockResolvedValue({ file: { ...old, source_file_id: 'upload-2' } });
    expect(await makeMissingEntries(k => k)).toBe(1);
    expect(mocks.entry).toHaveBeenLastCalledWith(old.id, expect.objectContaining({ doc_type: 'imaging', title: 'CBCT exemplu', date: '2026-12-09', provider: old.sent_by, fields: [expect.objectContaining({ label: 'Images' })] }));
    expect(await makeMissingEntries(k => k)).toBe(0);
    expect(mocks.entry).toHaveBeenCalledTimes(2);
  });
});

describe('telling Spine a file was taken in', () => {
  const untold = { inbox: 'inbox-of-sofia-0001', study: 'study-0123456789abcdef', delivery: '0f6a1c2e-9d3b-4c8a-8e51-3b7f2a9d4c10' };
  beforeEach(() => { mocks.told.mockResolvedValue({ ok: true }); });

  it('is made again at the next look when the call failed, and the row forgets it only once Spine has been told, so the study is not reported as run out', async () => {
    const ready = file({ state: 'ready', offer: null, untold });
    mocks.dropStudy.mockRejectedValueOnce(new ApiError('the server is away', 503));
    await tellUntold([ready]);
    expect(mocks.dropStudy).toHaveBeenCalledWith(untold.inbox, untold.study, 'taken', untold.delivery);
    expect(mocks.told).not.toHaveBeenCalled();
    // The next look: the call goes through, and only then is it forgotten.
    mocks.dropStudy.mockResolvedValueOnce({ ok: true });
    await tellUntold([ready]);
    expect(mocks.dropStudy).toHaveBeenCalledTimes(2);
    expect(mocks.told).toHaveBeenCalledWith(ready.id);
  });

  it('has nothing to tell for a study Spine no longer has, and forgets it', async () => {
    mocks.dropStudy.mockRejectedValue(new ApiError('no such study, or its time has passed', 404, 'not_found'));
    expect(await tellTaken('study-0123456789abcdef', untold)).toBe(true);
    expect(mocks.told).toHaveBeenCalledWith('study-0123456789abcdef');
  });

  it('tells only a file that is whole and has something untold', async () => {
    mocks.dropStudy.mockResolvedValue({ ok: true });
    await tellUntold([file({ state: 'ready', offer: null, untold: null }), file({ id: 'study-offered-000001', state: 'offered', untold }), file({ id: 'study-ready-0000001', state: 'ready', offer: null, untold })]);
    expect(mocks.dropStudy).toHaveBeenCalledTimes(1);
    expect(mocks.told).toHaveBeenCalledWith('study-ready-0000001');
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
