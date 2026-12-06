import { getJobStatus } from '../ingestion/pipeline.js';
import { isReadingPages } from '../ingestion/ai-reading.js';
import { isAnalysingPages } from '../regroup/jobs.js';
import type { SourceFile } from '../types.js';

/**
 * What is happening to an upload now, gathered once: its row's status, whether its pages are being prepared (the pipeline or a restore, `ingestion/jobs.ts`),
 * whether that work waits for the model, whether its pages or documents are being read (`isReadingPages`, which includes the reading of its documents), and
 * whether its grouping is being analysed. Each route that refuses to touch a busy upload asks one of `BUSY`'s questions of it, so the routes that mean the same
 * thing ask the same, and the ones that differ say how.
 */
export interface UploadActivity {
  status: SourceFile['status'] | null;
  preparing: boolean;
  waiting: boolean;
  reading: boolean;
  analysing: boolean;
}

export function activityOf(sourceFileId: string | null, upload: Pick<SourceFile, 'status'> | null | undefined): UploadActivity {
  const job = sourceFileId ? getJobStatus(sourceFileId) : null;
  return {
    status: upload?.status ?? null,
    preparing: job?.status === 'processing',
    waiting: !!job?.waiting,
    reading: sourceFileId ? isReadingPages(sourceFileId) : false,
    analysing: sourceFileId ? isAnalysingPages(sourceFileId) : false,
  };
}

const unfinished = (a: UploadActivity) => a.status === 'pending' || a.status === 'processing';

export const BUSY = {
  /** A document or page of it changes (read again, split or joined, a page moved or turned), and the document's page says it is being read. */
  editing: (a: UploadActivity): boolean => a.reading || unfinished(a),
  /** Some of its documents or pages are read now (the "Done" of regrouping, Read with AI): also not while its pages are being prepared. */
  reading: (a: UploadActivity): boolean => unfinished(a) || a.preparing || a.reading,
  /** The grouping is confirmed, its documents are read again after a failure, or it is analysed: only once it is done (not one that failed). */
  confirming: (a: UploadActivity): boolean => a.status !== 'done' || a.preparing || a.reading,
  /** Its pages are regrouped: as `confirming`, and not while the analysis of its grouping runs. */
  regrouping: (a: UploadActivity): boolean => BUSY.confirming(a) || a.analysing,
  /** It is deleted: refused only while something runs on it; one that waits for the model goes, and its wait is forgotten with it. */
  deleting: (a: UploadActivity): boolean => a.preparing || a.reading || (unfinished(a) && !a.waiting),
};
