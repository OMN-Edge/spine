import { guessTitle } from '../ingestion/title-guess.js';
import { v4 as uuidv4 } from 'uuid';
import { chatEnabled } from '../config.js';
import { getStore } from '../store/index.js';
import { logger } from '../logger.js';
import { describeError } from '../failure.js';
import { refOf, type DocRef } from './proposals.js';
import { suggestDuplicates } from '../doctors.js';
import { openQuestions, testsIntroduced } from '../matching/index.js';

/**
 * The app writes to the owner (in their Activity conversation, or the one a file was attached in) when something they are waiting for
 * has finished: an upload has been read. The message is not
 * written by a model: it is a fact about the upload, stored as data the page draws in the owner's language, with `content` saying the
 * same in English for the model to read when the owner replies (so "is this right?" has something to be about). It is unread until the
 * owner opens it. Nothing here leaves the host.
 *
 * Why only uploads: it is the one thing that finishes while the owner is elsewhere, takes minutes, and is followed by work only the
 * owner can do (check the grouping, look at what was read). Links found in the background are shown where the document is, and a
 * message out of the blue about them would be noise.
 */
export interface UploadNoticeData {
  upload_id: string;
  state: 'done' | 'failed';
  file_name: string | null;
  pages: number;
  documents: DocRef[];
  /** Documents beyond the ones listed. */
  more_documents: number;
  /** Pages with no text read from them. */
  unread_pages: number;
  /** Documents with no date. */
  undated_documents: number;
  /** Documents the model was asked about and that could not be read (`read_failure`): they are out of the list above, and read again from the Upload page. */
  unread_documents?: number;
  /** Whether the grouping still waits for the owner to confirm it. */
  grouping_pending: boolean;
  /** Whether the documents still have to be read (the first notice of an upload: that waits for the grouping to be confirmed). */
  reading_pending: boolean;
  /** Doctors this upload added to the directory, and how many it found already there (matched by name or professional code). */
  doctors_added: string[];
  doctors_matched: number;
  /** Pairs of doctors that may be one person, where one of them is new from this upload (the app never merges these itself). */
  possible_duplicates: Array<[string, string]>;
  /** Tests this upload introduced, by name, that no other document has. */
  tests_new: string[];
  /** Tests shown under one name and unit that reading this upload left as two rows, joined by themselves (`joinSameTests`); each can be separated. */
  tests_joined?: string[];
  /** The pages' own text suggests some of them belong with pages of other documents. A cheap local look, not the analysis. */
  /** Matches that wait for the owner's answer when the report is written (the page asks again, live, for the ones still open). */
  matches_open: number;
}

const LISTED = 12;

/** What `joinSameTests` joined after an upload was read, held until its notice is written (right after). */
const joinedFor = new Map<string, string[]>();
export function rememberJoined(userId: string, sourceFileId: string, joined: Array<{ name: string }>): void {
  joinedFor.set(`${userId}:${sourceFileId}`, [...new Set(joined.map(j => j.name))]);
}

/** What an unread document looks like from its first page, for the notice: a guess, or nothing. */
const firstLine = (d: { needs_reading?: unknown; title: string | null; page_start: number; page_end: number }, pages: Array<{ page_number: number; raw_text: string | null; hidden?: boolean | number }>) =>
  d.needs_reading && !d.title ? guessTitle(pages.find(p => p.page_number >= d.page_start && p.page_number <= d.page_end && !p.hidden)?.raw_text) : null;

/**
 * `grouped`: the pages are read and grouped, nothing has been read from the documents yet. `read`: the documents have been read, which
 * happens after the owner confirms the grouping. A failed upload is reported the first way.
 */
export async function announceUpload(userId: string, sourceFileId: string, stage: 'grouped' | 'read' = 'grouped'): Promise<void> {
  if (!chatEnabled()) return;
  const store = getStore();
  const file = await store.sourceFiles.findFor(userId, sourceFileId);
  if (!file || (file.status !== 'done' && file.status !== 'error')) return;

  const pages = await store.pages.listForSourceFile(userId, sourceFileId);
  const held = file.status === 'done'
    ? (await store.documents.listFor(userId, { sourceFileId, includeUnconfirmed: true, limit: 1000, offset: 0 })).sort((a, b) => a.page_start - b.page_start)
    : [];
  // A document given up on (`read_failure`) is not waiting to be read: it is counted, and left out of what was read.
  const failed = held.filter(d => d.needs_reading && d.read_failure);
  const docs = held.filter(d => !failed.includes(d));
  const waiting = file.status === 'done' && docs.some(d => d.needs_reading);
  // Before the documents are read there are no doctors, tests or dates to report.
  const unreadExtras = {
    doctors_added: [] as string[], doctors_matched: 0, possible_duplicates: [] as Array<[string, string]>, tests_new: [] as string[], matches_open: 0,
  };
  const extras = file.status === 'done' && waiting ? unreadExtras : file.status === 'done' ? await whatItFound(userId, sourceFileId, file.uploaded_at, docs, pages) : { doctors_added: [], doctors_matched: 0, possible_duplicates: [] as Array<[string, string]>, tests_new: [], matches_open: 0 };
  const data: UploadNoticeData = {
    upload_id: sourceFileId,
    state: file.status === 'done' ? 'done' : 'failed',
    file_name: file.original_filename,
    pages: pages.length,
    documents: docs.slice(0, LISTED).map(d => ({ ...refOf(d), title: d.title ?? firstLine(d, pages) })),
    more_documents: Math.max(0, docs.length - LISTED),
    unread_pages: pages.filter(p => !p.hidden && !p.raw_text?.trim()).length,
    undated_documents: waiting ? 0 : docs.filter(d => !d.doc_date).length,
    ...(failed.length > 0 ? { unread_documents: failed.length } : {}),
    grouping_pending: file.status === 'done' && !file.grouping_confirmed,
    reading_pending: waiting,
    ...extras,
    ...(joinedFor.has(`${userId}:${sourceFileId}`) ? { tests_joined: joinedFor.get(`${userId}:${sourceFileId}`)! } : {}),
  };
  joinedFor.delete(`${userId}:${sourceFileId}`);

  // What the model is told this conversation began with. The page draws its own version of it from `data`.
  const name = file.original_filename ? `“${file.original_filename}”` : 'The upload';
  const content = data.state === 'failed'
    ? `The upload ${name} could not be read. The owner can try it again from the Upload page.`
    : [
      stage === 'read'
        ? `The documents of the upload ${name} have been read: ${docs.length} document${docs.length === 1 ? '' : 's'} from ${pages.length} page${pages.length === 1 ? '' : 's'}.`
        : `The pages of the upload ${name} have been read and grouped into ${docs.length} document${docs.length === 1 ? '' : 's'} from ${pages.length} page${pages.length === 1 ? '' : 's'}.`,
      waiting ? `Nothing has been read from the documents yet: their titles, dates, fields and results are read once the owner confirms the grouping. They cover pages ${docs.slice(0, LISTED).map(d => `${d.page_start}-${d.page_end}${firstLine(d, pages) ? ` (starts with “${firstLine(d, pages)}”)` : ''}`).join('; ')}${data.more_documents ? `, and ${data.more_documents} more` : ''}.` : docs.length > 0 ? `They are: ${docs.slice(0, LISTED).map(d => d.title ?? 'untitled').join('; ')}${data.more_documents ? `; and ${data.more_documents} more` : ''}.` : '',
      data.grouping_pending ? 'The grouping is waiting for the owner to confirm it; until then the documents are out of the timeline and search.' : '',
      data.unread_pages ? `${data.unread_pages} page${data.unread_pages === 1 ? ' has' : 's have'} no text that could be read.` : '',
      failed.length ? `${failed.length} more document${failed.length === 1 ? '' : 's'} (pages ${failed.slice(0, LISTED).map(d => `${d.page_start}-${d.page_end}`).join('; ')}) could not be read: the model gave no answer that could be kept. The owner can have ${failed.length === 1 ? 'it' : 'them'} read again from the Upload page.` : '',
      data.undated_documents ? `${data.undated_documents} document${data.undated_documents === 1 ? ' has' : 's have'} no date.` : '',
      data.doctors_added.length || data.doctors_matched ? `Doctors: ${data.doctors_added.length} new (${data.doctors_added.slice(0, 6).join('; ')}), ${data.doctors_matched} already in the directory.` : '',
      data.matches_open ? `${data.matches_open} match${data.matches_open === 1 ? '' : 'es'} need the owner's answer (the same doctor, test, tag or clinic written two ways, or a professional code that differs); the report asks them one by one.` : '',
      data.tests_new.length ? `New tests (named by no other document): ${data.tests_new.slice(0, 10).join(', ')}.` : '',
      data.tests_joined?.length ? `Shown as one test, having been read under two names with the same shown name and unit: ${data.tests_joined.slice(0, 10).join(', ')}. The owner can separate them on the test's page in Trends.` : '',
    ].filter(Boolean).join(' ');

  // In the conversation the file was attached in, if there is one: the person is waiting for it there. Else in Activity.
  if (file.chat_conversation_id && await store.conversations.appendNotice(userId, file.chat_conversation_id, { id: uuidv4(), content, kind: 'upload', data, createdAt: new Date().toISOString() })) return;
  await toActivity(userId, content, 'upload', data);
}

/**
 * The app's reports go into one conversation, Activity, rather than a conversation each, so the history stays the owner's questions. It is
 * unread until opened; a full one is left as it is and a new one started.
 */
export const ACTIVITY_TITLE = 'Activity';

async function toActivity(userId: string, content: string, kind: 'upload' | 'regroup', data: unknown): Promise<void> {
  const store = getStore();
  const createdAt = new Date().toISOString();
  const activity = await store.conversations.findByOrigin(userId, 'activity');
  if (activity && await store.conversations.appendNotice(userId, activity.id, { id: uuidv4(), content, kind, data, createdAt })) return;
  await store.conversations.createNotice(userId, { id: uuidv4(), title: ACTIVITY_TITLE, origin: 'activity', createdAt, message: { id: uuidv4(), content, kind, data } });
}

/** Fire and forget from the pipeline: a notice that cannot be written never fails an upload. */
export function announceUploadLater(userId: string, sourceFileId: string, stage: 'grouped' | 'read' = 'grouped'): void {
  void announceUpload(userId, sourceFileId, stage).catch(err => logger.warn('could not write the upload notice', { sourceFileId, error: describeError(err) }));
}

/** What the notice says about a finished analysis of a mixed upload. */
export interface RegroupNoticeData {
  upload_id: string;
  file_name: string | null;
  pages_considered: number;
  /** Groups that would change something, and how many of them the model was sure of. */
  groups_changed: number;
  groups_validated: number;
  unchanged_groups: number;
  groups: Array<{ page_numbers: number[]; title: string | null; status: string; confidence: number }>;
}

/**
 * Tells the owner an analysis is ready: in the conversation they asked for it in (`conversationId`, which must be theirs), else the one the
 * upload came in with, else in Activity.
 */
export async function announceRegroup(userId: string, sourceFileId: string, conversationId: string | null = null): Promise<void> {
  if (!chatEnabled()) return;
  const store = getStore();
  const file = await store.sourceFiles.findFor(userId, sourceFileId);
  const saved = await store.regroupPlans.get(userId, sourceFileId);
  if (!file || !saved) return;
  const plan = saved.plan as { pages_considered: number; unchanged_groups: number; groups: Array<{ page_numbers: number[]; title: string | null; status: string; confidence: number }> };
  const data: RegroupNoticeData = {
    upload_id: sourceFileId,
    file_name: file.original_filename,
    pages_considered: plan.pages_considered,
    groups_changed: plan.groups.length,
    groups_validated: plan.groups.filter(g => g.status === 'validated').length,
    unchanged_groups: plan.unchanged_groups,
    groups: plan.groups.slice(0, 12).map(g => ({ page_numbers: g.page_numbers, title: g.title, status: g.status, confidence: g.confidence })),
  };
  const name = file.original_filename ? `“${file.original_filename}”` : 'The upload';
  const content = plan.groups.length === 0
    ? `The analysis of ${name} is finished: the pages already sit with the pages they belong to, nothing would change.`
    : `The analysis of ${name} is finished: ${plan.groups.length} group${plan.groups.length === 1 ? '' : 's'} of pages would change the grouping (${data.groups_validated} confirmed by the model, the rest uncertain or unchecked), and ${plan.unchanged_groups} already hold together. Nothing has been changed; the owner decides.`;
  for (const target of [conversationId, file.chat_conversation_id]) {
    if (target && await store.conversations.appendNotice(userId, target, { id: uuidv4(), content, kind: 'regroup', data, createdAt: new Date().toISOString() })) return;
  }
  await toActivity(userId, content, 'regroup', data);
}

export function announceRegroupLater(userId: string, sourceFileId: string, conversationId: string | null = null): void {
  void announceRegroup(userId, sourceFileId, conversationId).catch(err => logger.warn('could not write the regrouping notice', { sourceFileId, error: describeError(err) }));
}

/**
 * What reading an upload added to the archive, for the owner to see at once: the doctors it brought (and how many it found already
 * there), pairs that may be duplicates, and the tests no other document has.
 * A doctor is "new" if the directory entry was made while this upload was being read.
 */
async function whatItFound(userId: string, sourceFileId: string, since: string, docs: Array<{ id: string; page_start: number; page_end: number }>, pages: Array<{ id: string; page_number: number; raw_text: string | null; hidden?: boolean | number }>) {
  const store = getStore();
  const linked = new Map<string, { name: string; created_at: string }>();
  for (const d of docs) for (const doctor of await store.doctors.forDocument(userId, d.id)) linked.set(doctor.id, { name: doctor.name, created_at: doctor.created_at });
  const added = [...linked].filter(([, v]) => v.created_at >= since);
  const addedIds = new Set(added.map(([id]) => id));

  const directory = await store.doctors.listFor(userId);
  const nameOf = new Map(directory.map(d => [d.id, d.name]));
  const possible_duplicates = suggestDuplicates(directory)
    .filter(p => addedIds.has(p.keep.id) || addedIds.has(p.other.id))
    .slice(0, 6)
    .map(p => [nameOf.get(p.keep.id)!, nameOf.get(p.other.id)!] as [string, string]);

  const file = await store.sourceFiles.findFor(userId, sourceFileId);
  const tests_new = (await testsIntroduced(userId, { grouping_confirmed: file?.grouping_confirmed ?? true }, docs)).introduced.map(t => t.canonical).slice(0, 12);

  return { doctors_added: added.map(([, v]) => v.name).slice(0, 12), doctors_matched: linked.size - added.length, possible_duplicates, tests_new, matches_open: (await openQuestions(userId, sourceFileId)).length };
}
