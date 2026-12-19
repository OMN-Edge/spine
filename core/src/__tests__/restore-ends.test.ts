import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ingestion/rasterize.js', () => ({ rasterizePdf: vi.fn(async () => [{ image_path: '/nowhere/page-1.png' }]) }));

import { startRestore } from '../archive/import-file.js';
import { getJobStatus } from '../ingestion/jobs.js';
import { getStore } from '../store/index.js';
import { logger } from '../logger.js';
import type { ManifestFile } from '../archive/manifest.js';

/** A one-page file with no documents: enough for a restore to run to its end without a page image on disk. */
const file = { page_count: 1, pages: [{ source_page: 1, number: 1, rotation: 0 }], documents: [], grouping_confirmed: true } as unknown as ManifestFile;

async function ended(id: string): Promise<void> {
  await vi.waitFor(() => expect(getJobStatus(id)?.status).not.toBe('processing'));
}

afterEach(() => { vi.restoreAllMocks(); });

describe('a restore', () => {
  it('ends its job and tells the import, with the reason logged, when recording its own failure fails too', async () => {
    const store = getStore();
    vi.spyOn(store.sourceFiles, 'setStatus').mockRejectedValue(new Error('the disk is full'));
    const errors = vi.spyOn(logger, 'error');
    const finished = vi.fn();
    startRestore('user-restore-a', 'upload-restore-a', '/nowhere/a.pdf', false, file, new Set(), [], finished);
    await ended('upload-restore-a');
    await vi.waitFor(() => expect(finished).toHaveBeenCalledWith(null));
    expect(finished).toHaveBeenCalledTimes(1);
    expect(getJobStatus('upload-restore-a')).toMatchObject({ status: 'error', step: 'failed', error: 'the disk is full' });
    await vi.waitFor(() => expect(errors).toHaveBeenCalledWith('restoring an upload from an export stopped', expect.objectContaining({ sourceFileId: 'upload-restore-a', error: 'the disk is full' })));
  });

  it('stays restored when what the import does with the news throws, and the throw is logged', async () => {
    const store = getStore();
    const statuses: string[] = [];
    vi.spyOn(store.sourceFiles, 'setStatus').mockImplementation(async (_u, _id, status) => { statuses.push(status); });
    vi.spyOn(store.sourceFiles, 'setPageCount').mockResolvedValue(undefined as never);
    vi.spyOn(store, 'transaction').mockResolvedValue(undefined as never);
    const errors = vi.spyOn(logger, 'error');
    const finished = vi.fn(() => { throw new Error('the import went away'); });
    startRestore('user-restore-b', 'upload-restore-b', '/nowhere/b.pdf', false, file, new Set(), [], finished);
    await ended('upload-restore-b');
    expect(getJobStatus('upload-restore-b')?.status).toBe('done');
    expect(statuses).toEqual(['processing', 'done']);
    expect(finished).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledWith('an import could not take a restored upload', expect.objectContaining({ sourceFileId: 'upload-restore-b', error: 'the import went away' }));
  });
});
