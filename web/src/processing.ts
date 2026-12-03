import { msg } from './i18n';

/**
 * Whether a document can be opened yet. A document that is being processed has nothing to show (no title, no details), so "View document" is not offered for it, and its page says it is being
 * read and opens it when it is ready: the upload is still being read, its documents are being read, or they wait for the reading service or for the grouping to be confirmed.
 */
export interface Processing {
  /** The upload's status: pending and processing are not done. */
  status?: string;
  /** Its documents are being read now. */
  reading?: boolean;
  /** It waits for the reading service. */
  waiting?: unknown;
}

/** What the page needs of a document to say whether it has been read. */
interface Unread { needs_reading?: boolean | number; read_failure?: string | null }

/**
 * The model was asked about this document and gave nothing that could be kept: it is not being read and will not be until the owner asks, so it
 * says "Could not be read" and offers "Read again" where an unread document says it is being read.
 */
export const couldNotBeRead = (doc: Unread): boolean => !!doc.needs_reading && !!doc.read_failure;

/** Still to be read: being read now, or waiting for the reading service or for the grouping. */
export const awaitsReading = (doc: Unread): boolean => !!doc.needs_reading && !doc.read_failure;

/**
 * Why, and what to do, for the documents of one upload that could not be read. One sentence for all of them: the particular one when they share
 * it, the general one otherwise. An answer that ran away and one that could not be understood are the same to the person: reading again often works.
 * A document's length is never one of them: a long one is read in parts, and nobody is asked to make it shorter.
 */
export const UNREAD_REASON = {
  refused: msg('The AI model declined to read this text. Its pages are kept as they are.'),
  other: msg('The reading gave no answer that could be kept. Reading it again often works.'),
} as const;
/** How the reading of an upload's documents ended, for the sentence that says so: all of them read, some of them, or none. */
export function readingOutcome(docs: Unread[]): 'read' | 'partly' | 'unread' {
  if (!docs.some(couldNotBeRead)) return 'read';
  return docs.some(d => !d.needs_reading) ? 'partly' : 'unread';
}
export function unreadReason(docs: Unread[]): keyof typeof UNREAD_REASON {
  const kinds = new Set(docs.filter(couldNotBeRead).map(d => (d.read_failure === 'refused' ? d.read_failure : 'other')));
  return kinds.size === 1 ? [...kinds][0] : 'other';
}

export const uploadIsProcessing = (job: Processing): boolean => (job.status !== undefined && job.status !== 'done' && job.status !== 'error') || !!job.reading || !!job.waiting;

/** A document of an upload is ready to open once the upload is not being processed and the document itself has been read. */
export const documentIsReady = (doc: Unread, job: Processing): boolean => !uploadIsProcessing(job) && !doc.needs_reading;
