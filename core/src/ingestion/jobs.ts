import type { JobStatus } from '../types.js';
import { limiter } from '../concurrency.js';
import { CLAIM_SECONDS, holdWork } from '../work.js';

/**
 * Progress of the work on an upload, by upload id: reading it (`pipeline.ts`) or restoring it from an export
 * (`archive/import-file.ts`). In memory, because a restart ends the work anyway and `resumeStalledJobs`
 * starts the rows it left behind again. The browser polls it through `GET /api/source-files/:id/status`.
 */
const jobs = new Map<string, JobStatus>();

export function getJobStatus(sourceFileId: string): JobStatus | null {
  return jobs.get(sourceFileId) ?? null;
}

/**
 * How many uploads are worked on at once: one. Reading or restoring a file is heavy (its pages drawn, OCR, model calls), and a zip
 * can bring hundreds of files in one request, so the rest wait their turn instead of all starting together. It is done in a browser tab,
 * where two at once were enough, on a phone, for the tab to be ended and every file started over at the next load.
 */
const CONCURRENT_JOBS = 1;

export const runQueued = limiter(CONCURRENT_JOBS);

/** A new job, running. Null if one already is: the caller must not start a second. */
export function beginJob(sourceFileId: string): JobStatus | null {
  if (jobs.get(sourceFileId)?.status === 'processing') return null;
  const job: JobStatus = { source_file_id: sourceFileId, status: 'processing', progress: 0, step: 'queued' };
  jobs.set(sourceFileId, job);
  return job;
}

/**
 * One device works on an upload at a time (`work.ts`). The hold on `key`, or null when another device holds it: then `again` is planned for when
 * that device's claim would have run out, so the work is looked at again and done by one device, which pays for it.
 */
export async function holdOrLookAgain(key: string, again: () => void): Promise<{ release(): void } | null> {
  const held = await holdWork(key);
  if (!held) setTimeout(again, (CLAIM_SECONDS / 2) * 1000);
  return held;
}
