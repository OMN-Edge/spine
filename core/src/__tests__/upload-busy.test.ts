import { describe, expect, it } from 'vitest';
import { BUSY, type UploadActivity } from '../routes/upload-busy.js';

// Each route's condition as it was written before the questions were named, to hold that every route answers as it did, in every state.
type Old = (a: UploadActivity) => boolean;
const pendingOrProcessing = (a: UploadActivity) => a.status === 'pending' || a.status === 'processing';
const ROUTES: Array<[string, keyof typeof BUSY, Old]> = [
  ['GET /api/documents/:id (reading)', 'editing', a => a.reading || pendingOrProcessing(a)],
  ['POST /api/documents/:id/reextract', 'editing', a => a.reading || pendingOrProcessing(a)],
  ['POST /api/documents/:id/boundary', 'editing', a => a.reading || pendingOrProcessing(a)],
  ['POST /api/pages/:id/move', 'editing', a => a.reading || pendingOrProcessing(a)],
  ['POST /api/pages/:id/rotate', 'editing', a => a.reading || pendingOrProcessing(a)],
  ['DELETE /api/source-files/:id', 'deleting', a => a.preparing || a.reading || (pendingOrProcessing(a) && !a.waiting)],
  ['POST /api/source-files/:id/grouping/confirm', 'confirming', a => a.status !== 'done' || a.preparing || a.reading],
  ['POST /api/source-files/:id/read-again', 'confirming', a => a.status !== 'done' || a.preparing || a.reading],
  ['POST /api/source-files/:id/regroup/analyze', 'confirming', a => a.status !== 'done' || a.preparing || a.reading],
  ['POST /api/source-files/:id/extract', 'reading', a => pendingOrProcessing(a) || a.preparing || a.reading],
  ['POST /api/source-files/:id/ai-reading', 'reading', a => pendingOrProcessing(a) || a.preparing || a.reading],
  ['POST /api/source-files/:id/regroup', 'regrouping', a => a.status !== 'done' || a.preparing || a.reading || a.analysing],
];

function* states(): Generator<UploadActivity> {
  for (const status of [null, 'pending', 'processing', 'done', 'error'] as const)
    for (const preparing of [false, true]) for (const waiting of [false, true]) for (const reading of [false, true]) for (const analysing of [false, true])
      yield { status, preparing, waiting, reading, analysing };
}

describe('whether an upload is busy, as each route asks it', () => {
  it.each(ROUTES)('%s answers as it did in every state', (_route, question, old) => {
    for (const a of states()) expect(BUSY[question](a), JSON.stringify(a)).toBe(old(a));
  });

  it('lets an upload that waits for the model be deleted, and nothing else that is unfinished', () => {
    const waiting: UploadActivity = { status: 'processing', preparing: false, waiting: true, reading: false, analysing: false };
    expect(BUSY.deleting(waiting)).toBe(false);
    expect(BUSY.editing(waiting)).toBe(true);
    expect(BUSY.confirming({ ...waiting, status: 'error' })).toBe(true);
    expect(BUSY.reading({ ...waiting, status: 'error' })).toBe(false);
  });
});
