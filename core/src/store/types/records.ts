import type { Turn } from '../../geometry.js';
import type {
  Doctor,
  DoctorRole,
  Document,
  DocType,
  ExtractedField,
  Measurement,
  MeasurementFlag,
  Page,
  ReadFailure,
  ShareLink,
  SourceFile,
  UnstructuredElement,
} from '../../types.js';

/** The store interface, part of `../types.ts`: the person's records, which only the device keeps. */

/** What a client may see of an upload: no server path, no checksum. */
export type SourceFileSummary = Omit<SourceFile, 'file_path' | 'checksum'>;

export interface SourceFileRepository {
  listFor(userId: string): Promise<SourceFileSummary[]>;
  /** How many unprocessed photos are kept beside this upload's PDF. */
  setRawCount(userId: string, id: string, count: number): Promise<void>;
  /** The full row, including the server path. For the pipeline — not for a response. */
  findFor(userId: string, id: string): Promise<SourceFile | null>;
  /** Upload de-duplication. Per user: the same scan may reach two accounts. */
  findByChecksumFor(userId: string, checksum: string): Promise<SourceFile | null>;
  create(userId: string, input: NewSourceFile): Promise<void>;
  setStatus(userId: string, id: string, status: SourceFile['status'], errorMessage?: string | null): Promise<void>;
  /**
   * A visit replaces an earlier one of the same inbox: the files that came in `replaced` (its latest version, if that was replaced already) are marked as
   * replaced by `by`. Nothing else is touched, and a visit never replaces itself. Returns how many files were marked.
   */
  retireVisit(userId: string, replaced: string, by: string): Promise<number>;
  /** The files around one, by visit: those of the visits it replaced (all earlier versions, nearest first), and those of the latest visit of its chain the owner still holds, in the order they came. */
  versionsAround(userId: string, id: string): Promise<{ earlier: string[]; later: string[] }>;
  /** Whether the owner holds a file that came in the visit with this key. */
  holdsVisit(userId: string, key: string): Promise<boolean>;
  setPageCount(userId: string, id: string, pageCount: number): Promise<void>;
  /** The owner confirming (or an upload being read, which unconfirms) how an upload's pages are grouped. */
  setGroupingConfirmed(userId: string, id: string, confirmed: boolean): Promise<void>;
  /** Ties a file to the conversation it was attached in. Nothing happens if either is not the user's. */
  setChatConversation(userId: string, id: string, conversationId: string): Promise<void>;
  /**
   * Removes what ingestion produced from this upload — its documents, their fields and
   * tag links, and its pages — and keeps the upload itself and the user's tags. Returns
   * how many documents went. For re-reading a file.
   */
  clearDerived(userId: string, id: string): Promise<number>;
  /**
   * Removes the upload and everything made from it, in one transaction. The user's tags and
   * doctors stay. Returns false, and changes nothing, if the upload is not theirs. Files on
   * disk are the caller's.
   */
  delete(userId: string, id: string): Promise<boolean>;
}

export interface NewSourceFile {
  id: string;
  uploadedAt: string;
  originalFilename: string | null;
  filePath: string;
  mimeType: string | null;
  checksum: string;
  /** Set when the file is attached in a chat conversation. */
  chatConversationId?: string | null;
  /** Several photos bundled into one PDF. */
  photoSet?: boolean;
  /** One of the invented sample records. */
  sample?: boolean;
  /** Made by restoring an export. */
  fromExport?: boolean;
  /** When a restored file arrived here, where `uploadedAt` is when it was first uploaded (`SourceFile.received_at`). */
  receivedAt?: string | null;
  /** What a clinic sent with the file, as `clinic-record.ts` parsed it (JSON): read in place of the file (docs/integrations.md, step 4). */
  clinicRecord?: string | null;
  /** Who sent it: the name of the clinic's inbox it came to. */
  sentBy?: string | null;
  /** The visit it came in, as '<inbox id>/<delivery id>', and (from an export) the visit that replaced it. */
  deliveryId?: string | null;
  replacedBy?: string | null;
}

export interface PageRepository {
  create(userId: string, page: NewPage): Promise<void>;
  /** Ordered by page number — ingestion depends on that order. */
  listForSourceFile(userId: string, sourceFileId: string): Promise<PageSummary[]>;
  /** How many pages the person keeps, hidden ones and those of documents set aside or waiting to be read included: what a plan's limit on pages counts. */
  count(userId: string): Promise<number>;
  /** The document's pages the owner has not hidden. */
  listForDocument(userId: string, documentId: string): Promise<PageWithoutPath[]>;
  /**
   * Hides or shows a page. Returns the ids of the documents whose range holds it, or null, changing
   * nothing, if the page is not the user's.
   */
  setHidden(userId: string, pageId: string, hidden: boolean): Promise<string[] | null>;
  /**
   * Hides or shows every page of one document (the pages its range holds). Returns how many pages that was:
   * 0 if the document is not the user's or holds no pages, and nothing is changed then.
   */
  setHiddenForDocument(userId: string, documentId: string, hidden: boolean): Promise<number>;
  /** The upload a page is in; null if it is not the user's. */
  sourceFileOf(userId: string, pageId: string): Promise<string | null>;
  /**
   * Puts an upload's pages in this order: the first id becomes page 1, and so on. Every page of the upload must be
   * named, once. The file index (`source_page`) is untouched.
   */
  renumber(userId: string, sourceFileId: string, orderedPageIds: string[]): Promise<void>;
  findGroundingContext(userId: string, pageId: string): Promise<GroundingContext | null>;
  /** The absolute path is never returned to a client (S-8); this is for streaming. */
  findImagePathFor(userId: string, pageId: string): Promise<string | null>;
  /**
   * The page image was turned clockwise by `turn` (the file is already rewritten; this is the caller's transaction): its size
   * is now `width` by `height`, the boxes drawn on it (its text elements, and the fields and results read from it) are moved
   * with it, and it remembers how far it has turned. False if it is not the user's.
   */
  rotate(userId: string, pageId: string, turn: Turn, size: { width: number; height: number }): Promise<boolean>;
  /**
   * A page whose stored size was not its picture's gets the true one (`ingestion/page-size-repair.ts`; the caller's transaction), and
   * what was placed by the wrong one is placed again: the text layer's boxes, which were scaled to it, are scaled to the true one, and a
   * box of a field or a result that was placed against it from OCR's boxes (the picture's own pixels) is the fraction of the true one.
   * False if it is not the user's.
   */
  remeasure(userId: string, pageId: string, size: { width: number; height: number }): Promise<boolean>;
  /** A page read again: its text, where it is, and how it was read. False if it is not the user's. */
  updateReading(
    userId: string,
    pageId: string,
    reading: { rawText: string; elements: UnstructuredElement[]; extractionSource: Page['extraction_source'] },
  ): Promise<boolean>;
}

export interface NewPage {
  id: string;
  sourceFileId: string;
  pageNumber: number;
  imagePath: string;
  imageWidth: number;
  imageHeight: number;
  rawText: string | null;
  elements: UnstructuredElement[];
  extractionSource: Page['extraction_source'];
  isContinuation: boolean | null;
  continuationConfidence: number | null;
  continuationReasoning: string | null;
  /** How far its picture is turned already (a page restored from an export); 0 unless said. */
  rotation?: number;
}

export type PageSummary = Pick<
  Page,
  'id' | 'page_number' | 'source_page' | 'raw_text' | 'is_continuation' | 'continuation_confidence' | 'image_width' | 'image_height' | 'extraction_source' | 'hidden' | 'rotation'
>;

export type PageWithoutPath = Omit<Page, 'image_path'>;

export interface GroundingContext {
  elements: UnstructuredElement[];
  imageWidth: number;
  imageHeight: number;
}

export interface DocumentFilter {
  /** Full-text query. Must stay owner-aware when FTS does (M-2). */
  q?: string;
  /** With `q`: the language the screens are in, whose kept translations are searched beside the paper's own words; none, only the paper's. */
  qLanguage?: string;
  tag?: string;
  docType?: string;
  /** The facility (the document's provider), a part of its name. */
  provider?: string;
  /** A specialty (a part of its name) of a doctor named on the document. */
  specialty?: string;
  dateFrom?: string;
  dateTo?: string;
  reviewed?: boolean;
  /** The documents one upload produced. */
  sourceFileId?: string;
  /** The documents of one episode. */
  episodeId?: string;
  /** Also the documents whose every page the owner has hidden. Only the regrouping screen asks for them. */
  includeHidden?: boolean;
  /** Also the documents of an upload whose grouping the owner has not confirmed yet (not the set-aside ones). For the upload screens. */
  includeUnconfirmed?: boolean;
  limit: number;
  offset: number;
}

export interface RelatedSignal {
  document_id: string;
  /** The names of tests both have values for. */
  shared_tests: string[];
  shared_doctors: string[];
  shared_tags: string[];
  same_provider: boolean;
}

export interface DocumentRepository {
  /**
   * The user's documents that match, and nothing else's. **Order is part of the contract** (`__tests__/contract/store-contract.ts` holds every store to it):
   * without `q`, newest document date first, undated last, and documents with equal dates (or none) newest *created* first; with `q`, best
   * match first, a hit in the title ahead of one in a page, and each result carries `snippet` (the text around the match, each matched word
   * between \u0001 and \u0002, never markup). A `q` with no word in it matches nothing. Which documents are shown is `store/visibility.ts`.
   */
  listFor(userId: string, filter: DocumentFilter): Promise<Document[]>;
  findFor(userId: string, id: string): Promise<Document | null>;
  create(userId: string, doc: NewDocument): Promise<void>;
  /** Only the columns a client may write; the caller cannot name a column. */
  update(userId: string, id: string, patch: DocumentPatch): Promise<void>;
  setPageEnd(userId: string, id: string, pageEnd: number): Promise<void>;
  /** After pages were moved: the page numbers the document now holds. */
  setRange(userId: string, id: string, pageStart: number, pageEnd: number): Promise<void>;
  /** Removes the document and everything of its (`DOCUMENT_CHILDREN` of the SQLite adapter): what was read, its links, tags, translations, reminders. */
  delete(userId: string, id: string): Promise<void>;
  /**
   * Folds one document into another of the user's, in one transaction: what was read from `from` moves to `into`, its doctors are linked to
   * `into` as well, and `from` is removed with the rest of what was its (its tags among them). What a join, a regrouping and a moved page do.
   */
  foldInto(userId: string, from: string, into: string): Promise<void>;
  /**
   * What each other document has in common with this one, from the data alone: tests (by canonical name), doctors, tags
   * and provider. Documents set aside are left out. For "related documents"; meaning is added by `similarity/`.
   */
  relatedSignals(userId: string, documentId: string): Promise<RelatedSignal[]>;
  /** The headline columns (title, doc_date, provider, doc_type, ai_summary) the owner has set, and `tags` or `doctors` where the owner changed the document's tags or doctors: a new reading leaves them alone. */
  editedColumns(userId: string, id: string): Promise<string[]>;
  setEditedColumns(userId: string, id: string, columns: string[]): Promise<void>;
  /** Each provider name used on the user's shown documents, with how many (one set aside is neither listed nor counted, as the timeline's filter counts and S-142 asks of what a model is given). */
  providers(userId: string): Promise<Array<{ name: string; document_count: number }>>;
  /** Every document of the user whose provider is `from` gets `to` (null clears it). How many changed. */
  renameProvider(userId: string, from: string, to: string | null): Promise<number>;
  /** Those of these documents that are the user's and shown (not set aside, grouping confirmed), in the order given. */
  listShownByIds(userId: string, ids: string[]): Promise<Document[]>;
  /** Which of these ids are the user's. For checking a share link names only their own. */
  ownedIds(userId: string, ids: string[]): Promise<string[]>;
  /** Resolved from the link and scoped by the link's owner — P12's exception. */
  listForShare(link: ResolvedShareLink): Promise<Document[]>;
}

export interface NewDocument {
  id: string;
  sourceFileId: string;
  pageStart: number;
  pageEnd: number;
  title?: string | null;
  docDate?: string | null;
  provider?: string | null;
  docType?: DocType | null;
  aiSummary?: string | null;
  language?: string | null;
  /** Made from the pages' grouping alone: nothing is read from its text until the owner confirms the grouping. */
  needsReading?: boolean;
}

export interface DocumentPatch {
  title?: string | null;
  doc_date?: string | null;
  provider?: string | null;
  doc_type?: string;
  ai_summary?: string | null;
  summary_by?: 'clinic' | null;
  user_notes?: string | null;
  reviewed?: boolean;
  language?: string | null;
  /** Setting it (a document whose pages changed, or that is to be read again) clears `read_failure` unless the patch names that too. */
  needs_reading?: boolean;
  /** Why it could not be read; null once it is read, or is to be read again. */
  read_failure?: ReadFailure | null;
}

export interface ExtractedFieldRepository {
  listForDocument(userId: string, documentId: string): Promise<ExtractedField[]>;
  /** The same without those of a page set aside: what may go to a model (SECURITY.md S-142). */
  listShown(userId: string, documentId: string): Promise<ExtractedField[]>;
  create(userId: string, field: NewExtractedField): Promise<void>;
  /** Merging two documents moves the fields of one onto the other. */
  reassignDocument(userId: string, fromDocumentId: string, toDocumentId: string): Promise<void>;
  /**
   * Splitting a document moves the fields on its pages from `fromPageNumber` on to the new
   * document, so each field stays with the page it was read from.
   */
  reassignFromPage(userId: string, fromDocumentId: string, toDocumentId: string, fromPageNumber: number): Promise<void>;
  /** A page moved to another document: the values read from it go with it. */
  reassignPage(userId: string, pageId: string, toDocumentId: string): Promise<void>;
  /** Before a document is read again, its old fields go. */
  deleteForDocument(userId: string, documentId: string): Promise<void>;
  /** The same, except what the owner added or changed (and so keeps through a new reading). */
  deleteUnedited(userId: string, documentId: string): Promise<void>;
  /** Keys (`reading-keys.ts`) of the fields the owner removed, so a new reading does not bring them back. */
  removedKeys(userId: string, documentId: string): Promise<Set<string>>;
  /** Ids of the fields the owner added or changed, which a new reading keeps (for an export, which carries the flag). */
  editedIds(userId: string, documentId: string): Promise<Set<string>>;
  /** Fields the owner removed, restored from an export so a new reading still does not bring them back. */
  rememberRemoved(userId: string, documentId: string, keys: string[]): Promise<void>;
  /** The owner correcting a field. False if it is not this user's, or not on this document. */
  update(userId: string, documentId: string, fieldId: string, change: { label: string; value: string }): Promise<boolean>;
  /** The owner removing a field. False if it is not this user's, or not on this document. */
  remove(userId: string, documentId: string, fieldId: string): Promise<boolean>;
}

export interface NewExtractedField {
  id: string;
  documentId: string;
  pageId: string;
  label: string;
  value: string;
  /** Fields that belong together share a number within a document; null if on its own. */
  groupNo?: number | null;
  sourceSnippet: string | null;
  bbox: { x0: number; y0: number; x1: number; y1: number } | null;
  confidence: number | null;
  /** Added or changed by the owner: reading the document again keeps it. */
  ownerEdited?: boolean;
}

export interface NewMeasurement {
  id: string;
  documentId: string;
  pageId: string;
  name: string;
  canonical: string;
  valueText: string;
  valueNum: number | null;
  unit: string | null;
  refLow: number | null;
  refHigh: number | null;
  flag: MeasurementFlag | null;
  takenOn: string | null;
  sourceSnippet: string | null;
  bbox: { x0: number; y0: number; x1: number; y1: number } | null;
  confidence: number | null;
  /** Added or changed by the owner: reading the document again keeps it. */
  ownerEdited?: boolean;
  /** The test it was read as, when a remembered join filed it under another (`resolveCanonical`): what "Separate" takes it back to. */
  mergedFrom?: string | null;
}

/** What the owner can correct on a measurement. */
export interface MeasurementChange {
  name: string;
  canonical: string;
  valueText: string;
  valueNum: number | null;
  unit: string | null;
  refLow: number | null;
  refHigh: number | null;
  flag: MeasurementFlag | null;
  takenOn: string | null;
}

/** One test across all documents: what the list of trends shows. */
export interface MeasurementName {
  canonical: string;
  /** The name as most recently printed. */
  name: string;
  unit: string | null;
  count: number;
  latest_value_text: string;
  latest_taken_on: string | null;
  latest_flag: MeasurementFlag | null;
  /** How many of its values are numbers, which is what a trend is made of. */
  numeric_count: number;
  /** The owner hid it from Trends: listed apart there, and left out of a share's. */
  hidden: boolean;
}

/** One value of one test, with the document it came from: one point on a chart. */
export interface MeasurementPoint {
  id: string;
  document_id: string;
  document_title: string | null;
  taken_on: string | null;
  name: string;
  value_text: string;
  value_num: number | null;
  unit: string | null;
  ref_low: number | null;
  ref_high: number | null;
  flag: MeasurementFlag | null;
}

export interface MeasurementRepository {
  listForDocument(userId: string, documentId: string): Promise<Measurement[]>;
  /** The same without those of a page set aside: what may go to a model (SECURITY.md S-142). */
  listShown(userId: string, documentId: string): Promise<Measurement[]>;
  create(userId: string, measurement: NewMeasurement): Promise<void>;
  /** The owner correcting a value. False if it is not this user's, or not on this document. */
  update(userId: string, documentId: string, id: string, change: MeasurementChange): Promise<boolean>;
  remove(userId: string, documentId: string, id: string): Promise<boolean>;
  /** Before a document is read again. */
  deleteForDocument(userId: string, documentId: string): Promise<void>;
  /** The same, except what the owner added or changed (and so keeps through a new reading). */
  deleteUnedited(userId: string, documentId: string): Promise<void>;
  /** Keys (`reading-keys.ts`) of the values the owner removed, so a new reading does not bring them back. */
  removedKeys(userId: string, documentId: string): Promise<Set<string>>;
  /** Ids of the values the owner added or changed, which a new reading keeps (for an export, which carries the flag). */
  editedIds(userId: string, documentId: string): Promise<Set<string>>;
  /** Values the owner removed, restored from an export so a new reading still does not bring them back. */
  rememberRemoved(userId: string, documentId: string, keys: string[]): Promise<void>;
  /** Every name the person merged into another (`alias` is filed under `canonical`), for an export. */
  aliases(userId: string): Promise<Array<{ alias: string; canonical: string }>>;
  /** An alias restored from an export. An alias that is already held keeps the owner's choice. */
  addAlias(userId: string, alias: string, canonical: string): Promise<void>;
  /**
   * A document's date was corrected: its values that carried the old one take the new one, and a value with a date of its own keeps it.
   * It is not a change to the value by the owner, so a new reading may still replace it. How many values moved.
   */
  redate(userId: string, documentId: string, from: string | null, to: string | null): Promise<number>;
  /** Merging two documents. */
  reassignDocument(userId: string, fromDocumentId: string, toDocumentId: string): Promise<void>;
  /** Splitting a document: the values on its pages from this one on go with them. */
  reassignFromPage(userId: string, fromDocumentId: string, toDocumentId: string, fromPageNumber: number): Promise<void>;
  /** A page moved to another document: the values read from it go with it. */
  reassignPage(userId: string, pageId: string, toDocumentId: string): Promise<void>;
  /** The name a test is filed under: the name given, or the one it was merged into. */
  resolveCanonical(userId: string, canonical: string): Promise<string>;
  /**
   * Two names for one test become one: every value under `from` moves to `into`, and `from` is
   * remembered so later documents that use it land under `into`. Both must be tests this user has.
   */
  mergeTests(userId: string, from: string, into: string): Promise<'ok' | 'same' | 'not_found'>;
  /**
   * A test called something else everywhere: its values take the new name, and later documents that use the old one are
   * filed under the new. `merged` if that name is another test's, whose values then include these. The old name must be a
   * test this user has.
   */
  renameTest(userId: string, from: string, to: string): Promise<'ok' | 'merged' | 'same' | 'not_found' | 'invalid'>;
  /** Removes every value of a test and what remembers its old names. How many values went. One hidden from Trends stays hidden, for the values a later document brings. */
  removeTest(userId: string, canonical: string): Promise<number>;
  /** The tests joined into this one, each with how many of its values came from it and the name they carry most: what "Separate" offers. */
  joinedInto(userId: string, canonical: string): Promise<Array<{ canonical: string; name: string; count: number }>>;
  /** Takes a join back: the values that came from `part` are filed under it again, and later documents that use it are no longer filed here. */
  separate(userId: string, canonical: string, part: string): Promise<number>;
  /** The pairs of tests (canonical names) that have values on one and the same document that is not set aside, each pair once. */
  testsTogether(userId: string): Promise<Array<[string, string]>>;
  /** Hides a test from Trends, with the values later documents add to it, or shows it again. It holds for the name, whether or not it has a value now. */
  setHidden(userId: string, canonical: string, hidden: boolean): Promise<void>;
  /** The tests hidden from Trends. */
  hiddenTests(userId: string): Promise<Set<string>>;
  /** Every test this user has a value for on a page that is shown, named by the name most of its values carry. */
  names(userId: string): Promise<MeasurementName[]>;
  /** Every value of one test on a page that is shown, oldest first. */
  series(userId: string, canonical: string): Promise<MeasurementPoint[]>;
}

export interface DoctorWithCounts extends Doctor {
  document_count: number;
  /** The newest document date they appear on. */
  last_seen: string | null;
}

export interface DoctorOnDocument extends Doctor {
  role: DoctorRole;
  /** A digital signature on the file named this person and its certificates chain to an anchor the operator trusts. */
  signature_verified: boolean;
}

export interface DoctorDocument {
  id: string;
  title: string | null;
  doc_type: DocType | null;
  doc_date: string | null;
  provider: string | null;
  role: DoctorRole;
}

export interface DoctorRepository {
  /**
   * The directory entry for this name, made if there is none. A name that reduces to the same key as an
   * existing doctor is that doctor, and so is a doctor with the same professional code under another spelling
   * (the code wins); a blank specialty, clinic or code is filled in from what is now known, never overwritten.
   * Two people may share a name: with several of that name the one without a code is taken, then the oldest.
   * `id` is exactly that entry (the owner chose it), `newPerson` makes another entry even though the name is held, and
   * `exactCode` says a code that differs from the namesake's is a different person (a restore).
   */
  upsert(userId: string, doctor: { name: string; specialty?: string | null; clinic?: string | null; licenseCode?: string | null; id?: string; newPerson?: boolean; exactCode?: boolean }, now: string): Promise<string | null>;
  /**
   * Names a doctor on a document. False if either is not the user's. `source` is where it came from: a
   * stamp wins over text if both name the same doctor in the same role.
   */
  link(userId: string, documentId: string, doctorId: string, role: DoctorRole, source?: 'text' | 'stamp' | 'signature' | 'verified_signature', printedCode?: string | null): Promise<boolean>;
  /**
   * Doctors whom one of these documents gave a professional code other than the one the directory holds (the directory keeps one per
   * doctor, and a name match leaves it as it is). One row per doctor and printed code.
   */
  codeClashes(userId: string, documentIds: string[]): Promise<Array<{ doctor_id: string; name: string; directory_code: string; printed_code: string; document_ids: string[] }>>;
  /** Every link, however it was made: the owner replacing the list. */
  /** How each doctor is tied to the document now: the role, where it was read (text, a stamp, a signature) and the code the document printed. For keeping them through an edit. */
  linkInfo(userId: string, documentId: string): Promise<Array<{ doctor_id: string; role: DoctorRole; source: 'text' | 'stamp' | 'signature' | 'verified_signature'; printed_code: string | null }>>;
  unlinkAll(userId: string, documentId: string): Promise<void>;
  /** Only the links made from the document's text, so reading the text again leaves what a stamp gave. */
  unlinkRead(userId: string, documentId: string): Promise<void>;
  forDocument(userId: string, documentId: string): Promise<DoctorOnDocument[]>;
  /** Splitting a document: the new half names the same doctors. */
  copyLinks(userId: string, fromDocumentId: string, toDocumentId: string): Promise<void>;
  listFor(userId: string): Promise<DoctorWithCounts[]>;
  find(userId: string, id: string): Promise<Doctor | null>;
  documentsFor(userId: string, doctorId: string): Promise<DoctorDocument[]>;
  /** 'code_taken' if the new code is another doctor's. A name may be another's: two people can share one. */
  update(userId: string, id: string, change: { name?: string; specialty?: string | null; clinic?: string | null; licenseCode?: string | null }): Promise<'ok' | 'not_found' | 'code_taken'>;
  /** Two entries for one person become one. False if either is not the user's, or they are the same. */
  merge(userId: string, fromId: string, intoId: string): Promise<boolean>;
  /**
   * Only a doctor no document names, unless `evenIfNamed`: then the entry is taken off every document that names it and deleted, in one
   * transaction (a role read as a name, "de familie", is not a doctor). False if it is not the user's.
   */
  remove(userId: string, id: string, options?: { evenIfNamed?: boolean }): Promise<boolean>;
}

/** What the owner answered when asked whether two entries are the same. Kept so the question is not asked again. */
export interface MatchDecisionRepository {
  has(userId: string, kind: string, pairKey: string): Promise<boolean>;
  add(userId: string, kind: string, pairKey: string, at: string): Promise<void>;
  /** Every pair key decided for a kind, to filter a list of questions in one read. */
  list(userId: string, kind: string): Promise<Set<string>>;
  /** Forgets every answer, so the questions are asked afresh. */
  removeAll(userId: string): Promise<number>;
}

/** A value in a change: what a column holds. A blob is its hex digits. */
export type Cell = string | number | null;

/**
 * One row changing: `t` the table, `k` its key columns, `r` the whole row after the change (null: it was deleted) and `h` when, as a
 * hybrid logical clock that sorts as text and that no two devices produce twice. This is the form in which records travel between
 * devices; it names tables and columns of the domain, not an engine's pages (docs/crypto-design.md, "Syncing devices").
 */
export interface Change {
  t: string;
  k: Record<string, Cell>;
  r: Record<string, Cell> | null;
  h: string;
  /**
   * The columns this write changed, when it changed some of an existing row (`r` is still the whole row). A device that holds a newer value
   * for a column not named here keeps it. Absent: the write is of the whole row (a new row, a restored one, or a change made before this field
   * existed), and every column of it competes at `h`.
   */
  c?: string[];
}

/** The writes this device has made and the writes other devices made, kept apart from how the store holds them. */
export interface ChangeLog {
  /** The writes made here since the last call, each row once with its last state, stamped. Empty when nothing changed. Not inside a transaction. */
  drain(): Promise<Change[]>;
  /** Whether a transaction is open. A save waits for it to end, so that what it writes is not part of someone else's half-done work. */
  busy(): Promise<boolean>;
  /** Whether writes were made that no `drain` has taken yet: what a device that must not lose them (it holds the only copy) asks before it lets go. */
  pending(): Promise<boolean>;
  /** The latest time any row held was written, deletions included ('' for none). Written inside the records, so only rises as long as nothing is taken away. */
  newest(): string;
  /**
   * Brings other devices' changes in: a row changes only if the change is newer than what is held for it (a deletion is a change too).
   * Drain first: it refuses while unsent local changes wait. Returns how many rows it changed.
   */
  apply(changes: Change[]): Promise<number>;
  /** Every row held as a change, and every deletion remembered: what a new device or a snapshot starts from. */
  dump(): Promise<Change[]>;
}

/** A file the device holds, as the vault keeps it: the sealed object that has its bytes, and what the bytes must hash to. */
export interface RegisteredFile { path: string; objectId: string; hash: string; size: number; seq: number }

export interface FileRegistryRepository {
  list(userId: string): Promise<RegisteredFile[]>;
  put(userId: string, file: RegisteredFile): Promise<void>;
  remove(userId: string, path: string): Promise<void>;
}

export interface TagWithCount { id: number; name: string; document_count: number }

export interface TagRepository {
  /** Each tag with how many documents carry it (set aside ones included). */
  listWithCounts(userId: string): Promise<TagWithCount[]>;
  /**
   * Renames a tag. If another tag already has the new name the two become one (`merged`): the documents keep
   * their tag, none twice. Links that share by this tag follow it. `invalid` for a name with nothing in it.
   */
  rename(userId: string, id: number, name: string): Promise<'ok' | 'merged' | 'not_found' | 'invalid'>;
  /** One tag folded into another. Links that share by the first now share by the second. */
  merge(userId: string, fromId: number, intoId: number): Promise<'ok' | 'same' | 'not_found'>;
  /** Removes the tag from every document and from the vocabulary. Links that share by it then share nothing. */
  remove(userId: string, id: number): Promise<boolean>;
  /** Per-user vocabulary: a shared one would leak other users' categories. */
  listFor(userId: string): Promise<Array<{ id: number; name: string }>>;
  namesForDocument(userId: string, documentId: string): Promise<string[]>;
  /** Replaces the document's tags, creating any that do not exist yet. */
  setForDocument(userId: string, documentId: string, names: string[]): Promise<void>;
  removeAllForDocument(userId: string, documentId: string): Promise<void>;
  /** Adds tags to the vocabulary with no document (a restore brings the ones no document carries). Existing ones are left. */
  ensure(userId: string, names: string[]): Promise<void>;
}

export interface ShareLinkRepository {
  listFor(userId: string): Promise<ShareLinkSummary[]>;
  create(userId: string, link: NewShareLink): Promise<void>;
  /** False if the link is not the user's (or does not exist). `now` is when, for the link's history. */
  revoke(userId: string, id: string, now: string): Promise<boolean>;
  /** A link that is not revoked and has not ended at `now`, by its id. No user: the link is the identity, and the recipient's copy holds one. */
  findLive(id: string, now: string): Promise<ResolvedShareLink | null>;
  /** P7. The reader is unauthenticated by definition. */
  logAccess(linkId: string, accessedAt: string, ipAddress: string | null, countView: boolean, where?: { country?: string | null; documentId?: string | null }): Promise<void>;
  /**
   * The audit trail for one of the owner's links, oldest first and at most `limit` reads. SECURITY.md's operational
   * response for a leaked link is to read this.
   */
  accessLogFor(userId: string, linkId: string, limit: number): Promise<AccessLogEntry[]>;

  /**
   * Approval of a visitor's browser (SECURITY.md M-19). `createRequest` is how the owner's device records a request the server held for
   * it; it is keyed by the link and can reach only that one row. The rest are the owner's and take the acting user.
   */
  /**
   * Records a first request. False, and nothing written, when the link already holds `maxPending` waiting requests,
   * so a visitor cannot make the owner's list or inbox grow without bound.
   */
  createRequest(linkId: string, request: NewShareRequest, maxPending: number): Promise<boolean>;
  listRequests(userId: string, now: string, linkId?: string): Promise<ShareRequest[]>;
  getRequest(userId: string, id: string, now: string): Promise<ShareRequest | null>;
  /** False if the request is not the user's. Deciding again is allowed, so an approval can be withdrawn. */
  decideRequest(userId: string, id: string, status: 'approved' | 'denied', at: string): Promise<boolean>;

  /** One of the user's links, or null. */
  findFor(userId: string, id: string): Promise<ShareLinkSummary | null>;
  /** The key the link's sealed copy was made with (kept in the owner's own records), or null. */
  keyFor(userId: string, linkId: string): Promise<string | null>;
  /** `madeUnder`: the mark of the key the records have now (`ShareHost.recordsMark`). */
  setKey(userId: string, linkId: string, key: string, madeUnder?: string | null): Promise<void>;
  /** The mark the link's key was made under, or null where it is not known. */
  keyMadeUnder(userId: string, linkId: string): Promise<string | null>;
  /** A keyed hash of the copy last sent for the link, or null if none was. */
  copyDigest(userId: string, linkId: string): Promise<string | null>;
  setCopyDigest(userId: string, linkId: string, digest: string): Promise<void>;
  /** What a request holds in place of the cookie digest: the visitor browser's public key, for wrapping the share key to it. Null if not the user's. */
  requestKey(userId: string, id: string): Promise<string | null>;
  /**
   * Changes a link after it was made. A revoked link cannot be changed. What changed is written to the link's history, and
   * turning approval on drops the requests it already held, so a browser approved under an earlier setting is not let back in.
   */
  update(userId: string, id: string, patch: ShareLinkPatch, at: string): Promise<'ok' | 'not_found' | 'revoked'>;
  /** Who has read the link: counts, addresses and the latest reads. */
  accessSummary(userId: string, linkId: string): Promise<AccessSummary>;
  /** What happened to the link, newest first. */
  eventsFor(userId: string, linkId: string, limit: number): Promise<ShareLinkEvent[]>;
}

export interface ShareLinkPatch {
  label?: string | null;
  expiresAt?: string;
  includeScans?: boolean;
  requireApproval?: boolean;
  allowChat?: boolean;
  allowDownload?: boolean;
  language?: string | null;
  scope?: ShareLink['scope'];
  scopeValue?: string | null;
  /** The stored text of the overview (`share-overview.ts`), or null to clear it. */
  overview?: string | null;
}

export interface AccessSummary {
  total: number;
  first_at: string | null;
  last_at: string | null;
  /** The addresses that read it, most reads first. */
  addresses: Array<{ ip_address: string | null; country: string | null; count: number; last_at: string }>;
  recent: AccessLogEntry[];
}

export interface ShareLinkEvent {
  at: string;
  kind: 'created' | 'changed' | 'revoked' | 'approved' | 'denied';
  /** JSON: for `changed`, `{ changes: [{ field, from, to }] }`. */
  detail: string | null;
}

export interface NewShareRequest {
  id: string;
  visitorHash: string;
  note: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  requestedAt: string;
}

/** What the owner sees of a request. Never the visitor's digest. */
export interface ShareRequest {
  id: string;
  share_link_id: string;
  link_label: string | null;
  /** The link can still be opened: not revoked, not expired. Approving a request on a dead link changes nothing. */
  link_active: boolean;
  status: 'pending' | 'approved' | 'denied';
  note: string | null;
  ip_address: string | null;
  user_agent: string | null;
  requested_at: string;
  decided_at: string | null;
}

export interface AccessLogEntry {
  accessed_at: string;
  ip_address: string | null;
  /** ISO 3166-1 alpha-2, from the address; null when unknown or from before countries were recorded. */
  country: string | null;
  /** The shared document this read opened; null for any other read. */
  document_id: string | null;
}

/** What the owner's list view may see. */
export type ShareLinkSummary = ShareLink & { pending_requests: number };

export interface NewShareLink {
  id: string;
  label: string | null;
  scope: ShareLink['scope'];
  scopeValue: string | null;
  createdAt: string;
  expiresAt: string;
  includeScans: boolean;
  language: string | null;
  requireApproval: boolean;
  allowChat: boolean;
  /** The reader may download a document's pages as a PDF (only with scans; T-68). */
  allowDownload?: boolean;
  overview?: string | null;
  /** When the link starts to open; null or left out: at once. */
  opensAt?: string | null;
}

/** A live link with its owner resolved, which is what scopes a share read. */
export interface ResolvedShareLink {
  id: string;
  /** The owner's own name for the link. Context for the shared chat; never shown to the recipient. */
  label?: string | null;
  userId: string;
  scope: string;
  scopeValue: string | null;
  expiresAt: string;
  includeScans: boolean;
  language: string | null;
  requireApproval: boolean;
  allowChat: boolean;
  /** The reader may download a document's pages as a PDF (T-68). */
  allowDownload?: boolean;
  /** When the link was made, for the page the recipient opens. */
  createdAt?: string;
  /** What the owner tells the doctor (`share-overview.ts`), as stored. */
  overview?: string | null;
}

/** A document's details in another language, kept until what was translated changes (see the schema files). */
/** What a doctor's specialty or a test's name is called in a language, by the text it translates. */
/** `title`: a document's title as printed, so two papers with the same heading have the same name in a language (never in a share's copy). */
/** `overview`: what the patient wrote for a link's reader (its note, what they take and have now), translated when the link is prepared (T-65). */
export type TermKind = 'specialty' | 'test' | 'tag' | 'episode' | 'reminder' | 'title' | 'overview' | 'card';

export interface TermTranslationRepository {
  forLanguage(userId: string, language: string): Promise<Array<{ kind: TermKind; sourceText: string; translated: string }>>;
  /** Adds or replaces these (by kind, language and text). */
  put(userId: string, language: string, rows: Array<{ kind: TermKind; sourceText: string; translated: string }>, createdAt: string): Promise<void>;
}

export interface TranslationRepository {
  get(userId: string, documentId: string, language: string): Promise<{ sourceHash: string; content: string; createdAt: string } | null>;
  /** The languages a document has a translation kept in. */
  languagesFor(userId: string, documentId: string): Promise<string[]>;
  /** Replaces any earlier translation into that language. Nothing is written if the document is not the user's. */
  put(userId: string, documentId: string, language: string, sourceHash: string, content: string, createdAt: string): Promise<void>;
}

/** A document's vector from one model. `vector` is float32 bytes; `textHash` is a digest of the text that was embedded. */
export interface StoredEmbedding {
  documentId: string;
  model: string;
  dims: number;
  textHash: string;
  vector: Buffer;
}

export interface EmbeddingRepository {
  /** The vectors of one model for the user's documents that are not set aside. */
  listFor(userId: string, model: string): Promise<StoredEmbedding[]>;
  /** What a document has from a model, to tell whether it is current. */
  hashesFor(userId: string, model: string): Promise<Map<string, string>>;
  /** Replaces the document's vector from that model. Nothing is written if the document is not the user's. */
  put(userId: string, embedding: StoredEmbedding, createdAt: string): Promise<void>;
  /** Vectors from any other model: after a switch is complete, the old space is not kept. How many. */
  pruneOtherModels(userId: string, keepModel: string): Promise<number>;
}

/** What the analysis of a mixed upload found, kept until the owner applies it or the upload changes. The plan is JSON the analysis owns. */
export interface RegroupPlanRepository {
  /** Replaces any earlier plan for the upload. Nothing is written if the upload is not the user's. */
  save(userId: string, sourceFileId: string, plan: unknown, createdAt: string): Promise<boolean>;
  get(userId: string, sourceFileId: string): Promise<{ plan: unknown; created_at: string } | null>;
  remove(userId: string, sourceFileId: string): Promise<void>;
}

/** What the app has shown the owner to help them start, by a key of the app's (`welcome`, `tip.grouping`, ...). */
export interface GuideMark {
  key: string;
  /** How many times it was shown: once per time the app is opened, not per page drawn. */
  shown: number;
  last_shown_at: string | null;
  /** When they acted on it or put it away; it is not shown again. */
  done_at: string | null;
}

/** The owner's emergency card and the record of its being opened (src/emergency.ts). Owner only. */
export interface EmergencyCardRow {
  /** The card's JSON (`CardContent`), as normalised when it was saved. */
  content: string;
  card_id: string | null;
  card_key: string | null;
  published_at: string | null;
  updated_at: string;
  /** When the owner last saved the card or said it is still right. */
  reviewed_at: string | null;
}

export interface EmergencyScan { id: string; at: string; country: string | null }

/** A reminder: a follow-up a document asks for, as the document words it, and when. */
export interface ReminderRow {
  id: string;
  document_id: string;
  text: string;
  due_on: string;
  /**
   * `proposed` until the owner confirms its date and words; `dismissed` is never proposed again; `done` is kept for the record; `passed` is what a
   * document asked for on a date already behind when it was read: listed, never sent, and a reminder only if the owner sets one.
   */
  status: 'proposed' | 'confirmed' | 'dismissed' | 'done' | 'passed';
  on_page: number | null;
  created_at: string;
  updated_at: string;
}

export interface ReminderRepository {
  list(userId: string): Promise<ReminderRow[]>;
  get(userId: string, id: string): Promise<ReminderRow | null>;
  /** Proposes reminders for a document. One with the same words is left as it is, whatever became of it, so a document read again proposes nothing twice. Answers how many were new. */
  propose(userId: string, documentId: string, items: Array<{ id: string; text: string; dueOn: string; sourcePage: number | null; status?: 'proposed' | 'passed' }>, now: string): Promise<number>;
  /** Changes the words, the date or the state; answers the row, or null when there is none. */
  update(userId: string, id: string, changes: { text?: string; dueOn?: string; status?: ReminderRow['status'] }, now: string): Promise<ReminderRow | null>;
  remove(userId: string, id: string): Promise<boolean>;
  /** The confirmed ones whose document is still shown: what the server is told (a date, never the words). */
  confirmed(userId: string): Promise<Array<{ id: string; due_on: string }>>;
}

export interface EmergencyRepository {
  get(userId: string): Promise<EmergencyCardRow | null>;
  /** Saves what is written on the card; the published id and key are kept. */
  save(userId: string, content: string, now: string): Promise<void>;
  /** The owner looked at the card and it is still right. */
  markReviewed(userId: string, now: string): Promise<void>;
  /** Records that the card is published under an id and key, or (null) that it is not. */
  setPublished(userId: string, published: { id: string; key: string } | null, now: string): Promise<void>;
  addScan(userId: string, scan: EmergencyScan): Promise<void>;
  scans(userId: string, limit: number): Promise<EmergencyScan[]>;
}

/** A file kept and not read (a scan a clinic sent): who sent it, what it is, and how many vault files (`kept/<user>/<id>/<n>`) hold it. */
export interface KeptFile {
  id: string;
  name: string;
  type: string;
  /** The file's bytes, whole. */
  size: number;
  /** How many pieces of at most 16 MiB it is in. */
  pieces: number;
  sent_by: string | null;
  sent_at: string;
  state: 'offered' | 'saving' | 'ready';
  /** What taking it in needs from the visit, as JSON, while it is offered or being saved; null once it is ready. */
  offer: string | null;
  created_at: string;
  /** Once it is ready: the inbox, study and delivery of the visit, as JSON, while Spine has not been told it was taken in; null once told (or for a file that was never offered). */
  untold?: string | null;
  /** The visit it came with, as '<inbox id>/<delivery id>' (the form of a source file's `delivery_id`): its entry is proposed as one episode with that visit's documents; null when not known. */
  delivery_id?: string | null;
  /** Its entry among the documents: the upload made from what the visit said of it (`entryRecord`), whose page shows the scan; null until it is made. */
  source_file_id?: string | null;
}

export interface KeptFileRepository {
  list(userId: string): Promise<KeptFile[]>;
  get(userId: string, id: string): Promise<KeptFile | null>;
  /** Adds it, or leaves the one that is there: false when there was one already. */
  add(userId: string, file: KeptFile): Promise<boolean>;
  /** The person took it in: it is being saved. False when there is none, or it was not offered. */
  accept(userId: string, id: string): Promise<boolean>;
  /** Marks it whole and drops what taking it in needed, keeping `untold` (what Spine is to be told) until it has been; false when there is none, or it was ready already. */
  ready(userId: string, id: string, untold?: string | null): Promise<boolean>;
  /** Spine has been told: forgets what was to be told. */
  told(userId: string, id: string): Promise<boolean>;
  /** Ties it to its entry among the documents. False when there is none. */
  setSource(userId: string, id: string, sourceFileId: string): Promise<boolean>;
  /** The file an entry stands for, if the upload is one. */
  forSource(userId: string, sourceFileId: string): Promise<KeptFile | null>;
  remove(userId: string, id: string): Promise<boolean>;
}

/** What became of one file of a zip, or of one document of it (docs/scenarios.md 9.5, "What an import says"). */
export type ImportOutcome =
  | 'restored'   // a file of a Spine export, put back as it was read
  | 'added'      // a file of a plain zip, uploaded to be read
  | 'unread'     // a file of an export that had not been read: read now, as an upload is
  | 'already'    // a file, or all its documents, already in the archive: the archive's copy kept
  | 'set_aside'  // some documents of a restored file already in the archive: restored, set aside
  | 'repeated'   // a document or a file the zip holds twice: one copy kept, the other left out, for the person to check
  | 'skipped'    // a file not added, with the reason
  | 'failed';    // a file whose restore failed after the zip was accepted

export interface ImportItem {
  /** The file's name, as it was uploaded. */
  file: string | null;
  outcome: ImportOutcome;
  /** Why it was skipped (the reasons an upload is refused for). */
  reason?: string | null;
  /** How many documents this is about. */
  documents?: number;
  /** The document's title, for one document. */
  document?: string | null;
  /** The file of the zip that holds the copy kept, for one repeated. */
  also?: string | null;
  /** The file's place in an export's manifest, which a restore that fails later is found by. */
  at?: number;
}

/** What an uploaded zip turned out to be and what became of each of its files: shown on the Upload page until the person ticks it as seen. */
export interface ImportReport {
  id: string;
  filename: string | null;
  kind: 'spine' | 'plain' | 'refused';
  /** The counts the page's line says, and for a refused zip the reason. */
  summary: Record<string, unknown>;
  items: ImportItem[];
  created_at: string;
  seen_at: string | null;
}

export interface ImportReportRepository {
  create(userId: string, report: Omit<ImportReport, 'seen_at'>): Promise<void>;
  /** The reports not yet ticked as seen, newest first. */
  unseen(userId: string): Promise<ImportReport[]>;
  /** Ticks one as seen; false when there is no such report of this person's. */
  seen(userId: string, id: string, at: string): Promise<boolean>;
  /** A restore that failed after the zip was accepted: the file at `at` in the manifest is marked failed, and counted. */
  fileFailed(userId: string, id: string, at: number): Promise<void>;
  /** A restore run again that ended well: the file at `at`, marked failed, is restored again, and counted so. */
  fileRestored(userId: string, id: string, at: number): Promise<void>;
}

/** What an export said of one file, kept until the file is restored (`archive/restore-again.ts`): the store keeps it as text and reads nothing of it. */
export interface ExportRestoreRepository {
  /** Keeps it, or replaces the one kept; false when the upload is not this person's. */
  keep(userId: string, sourceFileId: string, description: string, at: string): Promise<boolean>;
  /** Replaces one kept already, and keeps none where none is (it was removed meanwhile, its file restored); false then. */
  replace(userId: string, sourceFileId: string, description: string): Promise<boolean>;
  get(userId: string, sourceFileId: string): Promise<string | null>;
  remove(userId: string, sourceFileId: string): Promise<void>;
  /** The uploads that have one: those a failed restore can be run again for. */
  uploads(userId: string): Promise<string[]>;
}

export interface GuideRepository {
  list(userId: string): Promise<GuideMark[]>;
  /** Counts one more showing. */
  shown(userId: string, key: string, at: string): Promise<void>;
  /** Marks it done; a second call keeps the first time. */
  done(userId: string, key: string, at: string): Promise<void>;
}

export type ConversationOrigin = 'upload' | 'regroup' | 'activity' | 'guide';

/** `upload`/`regroup`: a notice the app wrote; `attachment`: files the owner attached; `help`: a question about Spine and its fixed answer (`data.topic`). */
export type MessageKind = 'upload' | 'regroup' | 'attachment' | 'help';

export interface ConversationSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count: number;
  /** The app started it and the owner has not opened it. */
  unread: boolean;
  /**
   * Null: the owner started it. `activity`: the app's reports on uploads, one conversation for all of them (`upload` and `regroup`: the
   * conversation of one report each, as they were before). `guide`: the answers about how Spine works the owner asked for from the welcome.
   */
  origin: ConversationOrigin | null;
}

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** The documents an answer cited, as it showed them. */
  sources: unknown[];
  /** Set on a reply with nothing to say (nothing matched). */
  note: 'none' | 'failed' | 'off' | 'empty' | 'plans' | null;
  created_at: string;
  /** Set for a message the page draws from `data` (`MessageKind`); `content` says the same in English for the model. */
  kind: MessageKind | null;
  data: unknown | null;
}

export interface NewMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources: unknown[];
  note: StoredMessage['note'];
  createdAt: string;
  kind?: MessageKind | null;
  data?: unknown;
}

/** The most conversations kept per person (the oldest go) and messages in one. */
export const MAX_CONVERSATIONS = 200;

export const MAX_MESSAGES = 200;

export interface ConversationRepository {
  /** Most recently active first. */
  list(userId: string, limit: number): Promise<ConversationSummary[]>;
  find(userId: string, id: string): Promise<ConversationSummary | null>;
  /** Starts a conversation; the oldest beyond `MAX_CONVERSATIONS` are removed with their messages. */
  create(userId: string, conversation: { id: string; title: string; createdAt: string; origin?: ConversationOrigin }): Promise<void>;
  /** The most recent conversation of this origin that is not full, if there is one. */
  findByOrigin(userId: string, origin: ConversationOrigin): Promise<ConversationSummary | null>;
  /** All of a conversation's messages in order, or only the last few. Empty if it is not the user's. */
  messages(userId: string, id: string, last?: number): Promise<StoredMessage[]>;
  /** Adds messages and marks the conversation as active now. False, and nothing written, if it is not the user's. */
  append(userId: string, id: string, messages: NewMessage[]): Promise<boolean>;
  rename(userId: string, id: string, title: string): Promise<boolean>;
  remove(userId: string, id: string): Promise<boolean>;
  /** Every conversation of the user. How many. */
  removeAll(userId: string): Promise<number>;
  /** The app starts a conversation with one message from the assistant, unread. */
  createNotice(userId: string, notice: { id: string; title: string; origin: ConversationOrigin; createdAt: string; message: { id: string; content: string; kind: 'upload' | 'regroup'; data: unknown } }): Promise<void>;
  /** The app reports on something in a conversation the owner is already having (a file they attached): added there, and unread until they look. False if it is not the user's. */
  appendNotice(userId: string, conversationId: string, message: { id: string; content: string; kind: 'upload' | 'regroup'; data: unknown; createdAt: string }): Promise<boolean>;
  /** How many conversations the app started that the owner has not opened. */
  unreadCount(userId: string): Promise<number>;
  /** False if it is not the user's. */
  markRead(userId: string, id: string): Promise<boolean>;
}

export const LINK_KINDS = ['requests', 'follow_up', 'same_episode'] as const;

export type LinkKind = (typeof LINK_KINDS)[number];

export type LinkState = 'proposed' | 'confirmed' | 'dismissed';

/** `from` is the earlier document and `to` the later one (for `same_episode`, only an order). */
export interface DocumentLink {
  from_document_id: string;
  to_document_id: string;
  kind: LinkKind;
  source: 'auto' | 'owner';
  state: LinkState;
  reason: string | null;
  confidence: number | null;
}

export type EpisodeState = 'proposed' | 'confirmed' | 'dismissed';

export interface Episode {
  id: string;
  /** Empty means untitled: shown as the provider and the dates, which the documents themselves give. */
  title: string;
  state: EpisodeState;
  source: 'auto' | 'owner';
  created_at: string;
  /** Its documents that are shown (not set aside), oldest first. */
  document_ids: string[];
  /** The earliest and latest dates among them, and the provider most of them share (a stay's place where it holds one). */
  first_date: string | null;
  last_date: string | null;
  provider: string | null;
  /** The kinds of document it holds, in date order, once each: what an untitled episode is named by ("Referral, lab result and discharge"). */
  kinds: DocType[];
  /** Its documents' titles, kinds and places, so every screen names an untitled episode by what its papers say it was about, alike. */
  papers: Array<{ id: string; title: string | null; doc_type: DocType | null; provider: string | null }>;
}

export interface EpisodeRepository {
  /** The user's episodes, in the states asked for (all by default): the newest care first (by its last document's date, undated last), then the newest made. */
  list(userId: string, states?: EpisodeState[]): Promise<Episode[]>;
  /**
   * Which documents each live (proposed or confirmed) episode holds, every one of them, shown or not: what `create` would take out of an episode. `list` gives only the
   * shown ones, so a document being read again is in neither its list nor safe from being moved without this.
   */
  heldDocuments(userId: string): Promise<Array<{ episode_id: string; document_id: string }>>;
  find(userId: string, id: string): Promise<Episode | null>;
  /**
   * Makes an episode of these documents, which must all be the user's. A document already in a proposed or confirmed episode
   * leaves it for this one (and an episode left with fewer than one document goes). Returns false, changing nothing, if a
   * document is not the user's.
   */
  create(userId: string, episode: { id: string; title: string; state: EpisodeState; source: 'auto' | 'owner'; documentIds: string[] }, createdAt: string): Promise<boolean>;
  /** The title (may be empty). False if the episode is not the user's. */
  rename(userId: string, id: string, title: string): Promise<boolean>;
  setState(userId: string, id: string, state: EpisodeState): Promise<boolean>;
  /** Replaces its documents; the same rules as `create`. False if the episode or a document is not the user's. */
  setDocuments(userId: string, id: string, documentIds: string[]): Promise<boolean>;
  remove(userId: string, id: string): Promise<boolean>;
  /** Of these ids, the ones that are the user's confirmed episodes (what a share link may name). */
  confirmedAmong(userId: string, ids: string[]): Promise<string[]>;
}

export interface LinkRepository {
  /** Every link with the document at either end, any state, whose other end is also not set aside. */
  forDocument(userId: string, documentId: string): Promise<DocumentLink[]>;
  /** Links whose two ends are both among these documents (the user's, not set aside); dismissed ones included, for the caller to filter. */
  among(userId: string, documentIds: string[]): Promise<DocumentLink[]>;
  /**
   * Adds a link between two of the user's documents. A pair and kind that exist are left as they are, except that the owner
   * adding one confirms it, even after a dismissal. False if either document is not the user's, or they are the same.
   * `asExported` writes a link as an export had it, source and state as they were: an owner's is not confirmed again (a restore).
   */
  add(userId: string, link: Omit<DocumentLink, 'confidence'> & { confidence?: number | null }, createdAt: string, asExported?: boolean): Promise<boolean>;
  /** The owner's decision on a link. False if there is no such link. */
  setState(userId: string, fromDocumentId: string, toDocumentId: string, kind: LinkKind, state: 'confirmed' | 'dismissed'): Promise<boolean>;
  /**
   * Removes the automatic links still waiting for an answer between the document and each of these others, in either
   * direction: the pairs a search has just judged again. Confirmed and dismissed links, and suggestions about any other
   * pair, are not touched. How many.
   */
  clearProposedBetween(userId: string, documentId: string, otherIds: string[]): Promise<number>;
  /** Deletes one automatic link (never an owner's, never a dismissed one: that is a decision). False if there is none. For tidying redundant ones. */
  removeAuto(userId: string, fromDocumentId: string, toDocumentId: string, kind: LinkKind): Promise<boolean>;
  /** Pairs the owner dismissed, in either direction and any kind, among these documents: never proposed again. */
  dismissedPairs(userId: string, documentId: string): Promise<Set<string>>;
  /** Every link the user has, in any state, including those at a document that is set aside: for an export. */
  all(userId: string): Promise<DocumentLink[]>;
}
