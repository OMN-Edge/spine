/** The shapes the server and the cores answer with, as the screens read them; the calls that answer with them are beside this file (`index.ts`). */
import type { Document as CoreDocument, DocType, DoctorRole, ExtractedField as CoreField, MeasurementFlag, ReadFailure } from 'spine-core/types';
import type { ShareScope } from 'spine-core/share-scope';

/** Core's names for these, as the screens use them: why a document was left unread (`READ_FAILURES`), its kind, a doctor's part in it, a result's flag. */
export type { DocType, DoctorRole, ReadFailure };
export type Flag = MeasurementFlag;

/** Why a list's translation stopped (core/src/translation.ts): the plan, a total or the account's ceiling, or the model away. */
export type TranslationStop = 'plan' | 'allowance' | 'fair_use' | 'service';

/**
 * A document as the routes send it: core's, with what the document's own route adds. Three of core's fields are looser here, as they arrive: a share's
 * copy leaves out the count of values to check and why a document was left unread, and the store sends its flags as SQLite keeps them (0 and 1).
 */
export interface Document extends Omit<CoreDocument, 'to_check' | 'needs_reading' | 'read_failure'> {
  /** Values read with low confidence and not yet confirmed or edited; 0 once the document is reviewed. */
  to_check?: number;
  /** Who sent it, where a clinic's app did (GET /api/documents/:id). */
  sent_by?: string | null;
  /** A visit a clinic's app corrected: the versions this one replaced, and the one that replaced this (GET /api/documents/:id). */
  earlier_versions?: Array<{ id: string; title: string | null; doc_date: string | null; provider?: string | null; doc_type?: string | null }>;
  later_version?: { id: string; title: string | null; doc_date: string | null; provider?: string | null; doc_type?: string | null } | null;
  /** The scan a clinic sent that this document is the entry of: its page shows the scan instead of pages and text (GET /api/documents/:id; null for any other document). */
  scan?: { id: string; name: string; type: string; size: number; state: 'offered' | 'saving' | 'ready' } | null;
  // populated by GET /api/documents/:id
  episode?: Pick<Episode, 'id' | 'title' | 'state' | 'first_date' | 'last_date' | 'provider' | 'kinds' | 'papers'> | null;
  fields?: ExtractedField[];
  tags?: string[];
  pages?: Page[];
  measurements?: Measurement[];
  doctors?: DoctorOnDocument[];
  /** On GET /api/documents/:id: whether the owner has confirmed how its upload's pages were grouped. */
  grouping_confirmed?: boolean;
  /** Nothing has been read from its text yet (its grouping waits, or it is being read now). */
  needs_reading?: boolean | number;
  /** It was asked about and could not be read: it stays unread until the owner has it read again. */
  read_failure?: ReadFailure | null;
  /** Its upload is being read at this moment; the details follow. */
  reading?: boolean;
  /** Not read yet because the reading service could not be asked; read by itself at `retry_at`. */
  waiting?: ModelWaiting | null;
}

/** Work that waits for the reading service (a daily limit, an outage) and is done by itself at `retry_at`. */
export interface ModelWaiting { reason: 'limit' | 'plan' | 'fair_use' | 'unavailable'; retry_at: string }

/** A numeric result: a lab value or a vital. */
export interface Measurement {
  id: string;
  document_id: string;
  page_id: string;
  name: string;
  canonical: string;
  value_text: string;
  value_num: number | null;
  unit: string | null;
  ref_low: number | null;
  ref_high: number | null;
  flag: Flag | null;
  taken_on: string | null;
  source_snippet: string | null;
  bbox_x0: number | null;
  bbox_y0: number | null;
  bbox_x1: number | null;
  bbox_y1: number | null;
  confidence: number | null;
  /** Low confidence and not edited by the owner: marked "check" until the document is reviewed. */
  needs_check?: boolean;
}

/** Documents the owner groups as belonging together; the app proposes them from the data and the owner confirms (FR-ORG-01). */
export interface Episode {
  id: string;
  /** Empty means untitled: shown as the provider and the dates (`episodeName`). */
  title: string;
  state: 'proposed' | 'confirmed' | 'dismissed';
  source: 'auto' | 'owner';
  created_at: string;
  document_ids: string[];
  first_date: string | null;
  last_date: string | null;
  provider: string | null;
  /** The kinds of document it holds, in date order: what an untitled episode is named by. */
  kinds?: string[];
  /** Its documents' titles, kinds and places: what every screen names an untitled episode by (`useEpisodeName`). */
  papers?: Array<{ id: string; title: string | null; doc_type: string | null; provider: string | null }>;
}

export interface DoctorOnDocument {
  id: string;
  name: string;
  specialty: string | null;
  clinic: string | null;
  license_code: string | null;
  role: DoctorRole;
  signature_verified?: boolean;
}

/** One test across all documents, for the list of trends. */
export interface TrendName {
  canonical: string;
  name: string;
  unit: string | null;
  count: number;
  latest_value_text: string;
  latest_taken_on: string | null;
  latest_flag: Flag | null;
  /** How many of its values are numbers: a trend needs two. */
  numeric_count: number;
  /** The owner hid it from Trends. */
  hidden: boolean;
}

export interface TrendPoint {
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
  flag: Flag | null;
  /** Whether it can be drawn with the others: a number, dated, in the same unit. */
  charted: boolean;
  /** The same test, day and value as another point that is drawn (a consultation quoting a lab). */
  repeat: boolean;
}

export interface TrendSeries {
  canonical: string;
  name: string;
  unit: string | null;
  points: TrendPoint[];
  /** The tests joined into this one (by hand or by itself), each of which can be separated again. The owner's view only; a share has none. */
  joined?: Array<{ canonical: string; name: string; count: number }>;
}

export interface DoctorEntry {
  id: string;
  name: string;
  specialty: string | null;
  clinic: string | null;
  license_code: string | null;
  created_at: string;
  document_count: number;
  last_seen: string | null;
}

export interface DoctorSummary {
  id: string;
  name: string;
  specialty: string | null;
  document_count: number;
}

export interface DoctorDetail extends Omit<DoctorEntry, 'document_count' | 'last_seen'> {
  documents: Array<{ id: string; title: string | null; doc_type: DocType | null; doc_date: string | null; provider: string | null; role: DoctorRole }>;
}

export interface DocumentTypeGuide {
  type: DocType;
  label: string;
  fields: string[];
  grouped: string[];
}

/** A document an upload produced, as the upload endpoints list it. */
export interface UploadDocument {
  id: string;
  title: string | null;
  doc_type: DocType | null;
  doc_date: string | null;
  provider: string | null;
  page_start: number;
  page_end: number;
  reviewed: boolean | number;
  /** Only on the regrouping screen: every page of this document is hidden, so it is left out everywhere else. */
  hidden?: boolean;
  /** Nothing has been read from its text yet: that happens when the grouping is confirmed. */
  needs_reading?: boolean;
  /** It was asked about and could not be read: it stays unread until the owner has it read again. */
  read_failure?: ReadFailure | null;
  /** Until then, the first line of its first page, as a label to recognise it by. */
  title_guess?: string | null;
}

export interface UploadSummary {
  id: string;
  uploaded_at: string;
  /** The file's name as it was chosen. */
  original_filename?: string | null;
  status: 'pending' | 'processing' | 'done' | 'error';
  error_message: string | null;
  page_count: number | null;
  /** False until the owner confirms how the pages were grouped; the documents are out of the timeline until then. */
  grouping_confirmed?: boolean;
  /** One of the sample records (`POST /api/demo`), not the owner's own. */
  sample?: boolean | number;
  documents: UploadDocument[];
  /** Documents whose every page is hidden: not in `documents`, but there. */
  hidden_documents?: number;
  /** It, or documents of it, wait for the reading service and are read by themselves at `retry_at`. */
  waiting?: ModelWaiting | null;
  /** Its documents are being read now (the grouping was confirmed), and how far that is. */
  reading_now?: boolean;
  reading_progress?: { read: number; documents: number } | null;
  /** A restore from an export that failed, which can be run again from what the export said of the file, with no model. */
  restorable?: boolean;
}

/** The analysis of a mixed upload, while it runs (`regroup/jobs.ts`). */
export interface RegroupJobState { status: 'running' | 'done' | 'failed'; step: string; progress: number; started_at: string; finished_at?: string }
/** What it found: groups of pages that belong together, each with how sure the model was and why (`regroup/analyze.ts`). Groups the upload already has are not listed. */
export interface RegroupPlanView {
  created_at: string;
  pages_considered: number;
  pages_unreadable: number;
  groups: Array<{ page_ids: string[]; page_numbers: number[]; status: 'validated' | 'uncertain' | 'unchecked'; confidence: number; title: string | null; reason: string; from_documents: string[] }>;
  unchanged_groups: number;
  model_calls: number;
}

export interface UploadLayout extends UploadSummary {
  /** The documents are read after the grouping is confirmed: how far that is, if it has started. */
  reading?: { status: 'running' | 'done' | 'failed' | 'waiting'; step: string; progress: number; documents: number; read: number; error?: string; waiting?: ModelWaiting } | null;
  pages: Array<{ id: string; page_number: number; image_width: number; image_height: number; extraction_source: string | null; hidden: boolean; source_page: number; rotation: number }>;
}

/** One edit session: the details, the tags and the extracted fields, saved together. */
export interface DocumentEdit {
  title?: string;
  doc_date?: string;
  provider?: string;
  doc_type?: string;
  ai_summary?: string;
  user_notes?: string;
  language?: string | null;
  reviewed?: boolean;
  tags?: string[];
  fields?: {
    update?: Array<{ id: string; label: string; value: string }>;
    remove?: string[];
    add?: Array<{ label: string; value: string; page_id: string }>;
  };
  measurements?: {
    update?: Array<MeasurementInput & { id: string }>;
    remove?: string[];
    add?: Array<MeasurementInput & { page_id: string }>;
  };
  /** The document's doctors: this list replaces the current one. */
  doctors?: Array<{ id?: string; new?: boolean; name: string; specialty: string | null; role: DoctorRole }>;
}

export interface MeasurementInput {
  name: string;
  canonical: string;
  value: string;
  unit: string | null;
  ref_low: string | null;
  ref_high: string | null;
  taken_on: string | null;
}

export interface AiReadingJob {
  source_file_id: string;
  status: 'running' | 'done' | 'failed';
  progress: number;
  step: string;
  pages_total: number;
  pages_read: number;
  documents_updated: number;
  documents_not_updated: number;
  error?: string;
}

export interface Page {
  id: string;
  source_file_id: string;
  page_number: number;
  /** Degrees clockwise the image has been turned; also makes a turned image a new address, so no copy of the old one is shown. */
  rotation?: number;
  image_width: number;
  image_height: number;
  raw_text: string | null;
  elements: string | null;
  extraction_source: 'native_text' | 'ocr' | 'mixed' | 'multimodal' | 'unread' | null;
  is_continuation: boolean | null;
  continuation_confidence: number | null;
  continuation_reasoning: string | null;
  reviewed: boolean;
}

/** A value read from a document, as core keeps it; whether it is to be checked is left out where the owner's own copy is not what is sent. */
export interface ExtractedField extends Omit<CoreField, 'needs_check'> { needs_check?: boolean }

export type RelatedReason =
  | { kind: 'tests' | 'doctors' | 'tags'; names: string[] }
  | { kind: 'provider' }
  | { kind: 'meaning'; score: number };

export interface RelatedDocument {
  id: string; title: string | null; doc_type: DocType | null; doc_date: string | null; provider: string | null;
  score: number; reasons: RelatedReason[];
  /** The title in the reader's language, when it has been translated. */
  translated_title?: string | null;
}

export type LinkKind = 'requests' | 'follow_up' | 'same_episode';

export interface ChainNode { id: string; title: string | null; doc_type: DocType | null; doc_date: string | null; provider: string | null }
/** `from` is the earlier document. A `proposed` link was found by the app and waits for the owner. */
export interface ChainEdge { from: string; to: string; kind: LinkKind; state: 'proposed' | 'confirmed'; source: 'auto' | 'owner'; why: LinkWhy | null }
/** The signals behind a suggested connection (shared tests, doctors, tags, provider, days apart, closeness in meaning). */
export interface LinkWhy { tests?: string[]; doctors?: string[]; tags?: string[]; same_provider?: true; days_apart?: number; similarity?: number }
export interface Chain { enabled: boolean; searching: boolean; nodes: ChainNode[]; edges: ChainEdge[] }

/** What a recipient sees around a shared document: confirmed links (direction and kind only) and similar shared documents. */
export interface SharedConnections {
  chain: { nodes: ChainNode[]; edges: Array<{ from: string; to: string; kind: LinkKind }> } | null;
  related: Array<ChainNode & { reasons: Array<{ kind: 'tests' | 'doctors'; names: string[] } | { kind: 'meaning' }> }>;
}

export interface ChatSource {
  label: string; id: string; title: string | null; doc_type: DocType | null; doc_date: string | null;
  /** The part of the document page the answer came from, if it pointed at one. */
  section?: 'summary' | 'notes' | 'doctors' | 'results' | 'fields' | 'chain';
  /** Given to the assistant with the question but not cited: listed as "Also read". */
  read?: true;
}
/** A document as a proposal names it. */
export interface DocRef { id: string; title: string | null; doc_type: Document['doc_type']; doc_date: string | null; page_start?: number; page_end?: number }
export interface ProposedCall { method: 'POST' | 'PATCH' | 'DELETE'; path: string; body?: unknown }
export type DetailChange =
  | { what: 'title' | 'doc_date' | 'provider' | 'doc_type'; from: string | null; to: string | null }
  | { what: 'field_update'; label: string; from: string; to: string }
  | { what: 'field_add'; label: string; to: string }
  | { what: 'field_remove'; label: string; from: string }
  | { what: 'result_update'; name: string; from: string; to: string }
  | { what: 'result_add'; name: string; to: string }
  | { what: 'result_remove'; name: string; from: string };
export interface LibraryEntry { id: number | null; name: string; count: number }
/** A doctor as the assistant's library lists one (a proposal to join doctors names them so); the doctors' own list says more of each (`DoctorEntry`). */
export interface LibraryDoctor { id: string; name: string; specialty: string | null; clinic: string | null; license_code: string | null; document_count: number }
export interface TestEntry { canonical: string; name: string; count: number; units: string[] }
/** A change the chat prepared. It has done nothing: the person confirms it, and Confirm sends `calls` (or, for a share link, what the card builds). */
export type Proposal = { id: string } & (
  | { kind: 'share_link'; documents: DocRef[]; label: string | null; expires_days: number; language: string | null; require_approval: boolean; include_scans: boolean; allow_chat: boolean; approval_mail: boolean }
  | { kind: 'add_note'; document: DocRef; text: string; calls: ProposedCall[] }
  | { kind: 'edit_document'; document: DocRef; changes: DetailChange[]; calls: ProposedCall[] }
  | { kind: 'tag_documents'; items: Array<{ document: DocRef; add: string[]; remove: string[] }>; calls: ProposedCall[] }
  | { kind: 'mark_reviewed'; documents: DocRef[]; calls: ProposedCall[] }
  | { kind: 'link_documents'; from: DocRef; to: DocRef; link_kind: 'requests' | 'follow_up' | 'same_episode'; calls: ProposedCall[] }
  | { kind: 'merge_doctors'; groups: Array<{ keep: LibraryDoctor; merge: LibraryDoctor[]; final: { name: string; specialty: string | null; clinic: string | null; license_code: string | null } }> }
  | { kind: 'merge_tests'; groups: Array<{ into: TestEntry; from: TestEntry[]; final_name: string }> }
  | { kind: 'confirm_grouping'; upload: { id: string; file_name: string | null; uploaded_at: string }; documents: DocRef[]; calls: ProposedCall[] }
  | { kind: 'rotate_page'; upload: { id: string; file_name: string | null }; page: { id: string; number: number }; degrees: 90 | 180 | 270; calls: ProposedCall[] }
  | { kind: 'hide_page'; upload: { id: string; file_name: string | null }; page: { id: string; number: number }; hidden: boolean; document: DocRef | null; calls: ProposedCall[] }
  | { kind: 'move_page'; upload: { id: string; file_name: string | null }; page: { id: string; number: number }; from: DocRef; to: DocRef | null; before_page: number | null; calls: ProposedCall[] }
  | { kind: 'merge_documents'; upload: { id: string; file_name: string | null }; into: DocRef; from: DocRef[]; pages: Record<'into' | 'from', Array<{ id: string; number: number }>>; calls: ProposedCall[] }
  | { kind: 'decide_links'; items: Array<{ label: string; from: DocRef; to: DocRef; link_kind: LinkKind; decision: 'confirm' | 'dismiss'; why: LinkWhy | null }>; calls: ProposedCall[] }
  | { kind: 'analyse_pages'; upload: { id: string; file_name: string | null; uploaded_at: string }; pages: number; calls: ProposedCall[] }
  | { kind: 'reread_pages'; document: DocRef; page_numbers: number[]; strategy: 'model' | 'configured'; sends_images: boolean; calls: ProposedCall[] }
  | { kind: 'merge_library'; library: 'tags' | 'providers'; groups: Array<{ keep: LibraryEntry; merge: LibraryEntry[]; final_name: string }> }
  | { kind: 'update_share'; link: { id: string; label: string | null; expires_at: string }; label: { from: string | null; to: string | null } | null; expires: { from: string; to_days: number } | null; added: DocRef[]; removed: DocRef[]; total_after: number | null; calls: ProposedCall[] }
  | { kind: 'revoke_share'; link: { id: string; label: string | null; expires_at: string }; calls: ProposedCall[] }
);
/** `answer` is null when no document matched the question: nothing was asked of the model. */
export interface ChatReply { answer: string | null; sources: ChatSource[]; documents: number; looked?: string[]; proposals?: Proposal[]; limited?: boolean; empty?: true; help?: true; plans?: true; offerPerson?: true; conversation: { id: string; title: string } }
/** What the agent is looking at while it works; the page words it. */
export interface ChatStep { kind: 'search' | 'open' | 'series' | 'tests' | 'connections' | 'fields' | 'shares' | 'doctors' | 'uploads' | 'pages' | 'plan' | 'library' | 'help' | 'propose'; detail?: string }
export interface ChatStreamHandlers {
  step: (step: ChatStep) => void;
  delta: (text: string) => void;
  /** What was shown was a lead-in, not the answer: clear it. */
  reset: () => void;
}
export interface ConversationSummary {
  id: string; title: string; created_at: string; updated_at: string; message_count: number;
  /** The app started it (an upload finished) and the person has not opened it. */
  unread: boolean;
  /** `activity`: the app's reports on uploads; `guide`: answers about Spine; `upload`/`regroup`: a report each, as they were before Activity. */
  origin: 'upload' | 'regroup' | 'activity' | 'guide' | null;
}
/** A question about Spine and its fixed answer (`HELP_TOPICS` in core's help.ts), drawn in the person's language. */
export interface HelpData { topic: string }
/** What the app wrote when the analysis of a mixed upload finished. */
export interface RegroupNotice {
  upload_id: string; file_name: string | null; pages_considered: number; groups_changed: number; groups_validated: number; unchanged_groups: number;
  groups: Array<{ page_numbers: number[]; title: string | null; status: string; confidence: number }>;
}
/** What the app wrote when an upload had been read; the page draws it in the person's language. */
export interface UploadNotice {
  upload_id: string; state: 'done' | 'failed'; file_name: string | null; pages: number;
  documents: DocRef[]; more_documents: number; unread_pages: number; undated_documents: number; grouping_pending: boolean;
  /** Documents that could not be read; they are not among `documents`. Absent from the reports written before it was counted. */
  unread_documents?: number;
  /** The documents have not been read yet: that happens when the grouping is confirmed. */
  reading_pending?: boolean;
  doctors_added: string[]; doctors_matched: number; possible_duplicates: Array<[string, string]>; tests_new: string[]; tests_joined?: string[];
  /** Matches waiting for an answer when the report was written; the page asks again, live, for the ones still open. */
  matches_open?: number;
}
/** Something this upload brought that may be the same as something already held, or a professional code that differs: a question for the owner. */
export interface MatchEntry { name: string; detail: string | null; count: number; doctor_id?: string; tag_id?: number; canonical?: string; units?: string[] }
export interface MatchQuestion {
  id: string; kind: 'doctor' | 'test' | 'tag' | 'provider' | 'code';
  new: MatchEntry; existing: MatchEntry | null; keep: 'new' | 'existing';
  reason: 'initial' | 'fuller_name' | 'punctuation' | 'legal_suffix' | 'contained' | 'spelling' | 'prefix' | 'different_code';
  strength: 'likely' | 'unsure' | 'clash';
  codes?: { directory: string; printed: string; documents: number };
  unit_mismatch?: boolean;
}
/** A file attached in the chat, as it was accepted. */
export interface AttachedFile { name: string | null; upload_id: string | null; state: 'reading' | 'already_held' | 'skipped'; reason: string | null }
export interface AttachmentData { files: AttachedFile[] }
export interface StoredMessage { id: string; role: 'user' | 'assistant'; content: string; sources: ChatSource[]; note: 'none' | 'failed' | 'off' | 'empty' | 'plans' | null; created_at: string; kind: 'upload' | 'regroup' | 'attachment' | 'help' | null; data: UploadNotice | RegroupNotice | AttachmentData | HelpData | null }

export type GuideKey = 'welcome' | 'tip.grouping' | 'tip.read' | 'tip.share' | 'tip.results' | 'tip.doctors' | 'tip.connections' | 'checklist';
export interface GuideMark { shown: number; last_shown_at: string | null; done_at: string | null }
export interface GuideState {
  marks: Partial<Record<GuideKey, GuideMark>>;
  /** The person's own uploads (not the sample records), those whose grouping is confirmed or waiting, and the share links they made. */
  progress: { uploads: number; grouping_confirmed: number; grouping_waiting: number; reviewed: number; shares: number };
  topics: string[];
}

export interface ShareLink {
  id: string;
  label: string | null;
  scope: ShareScope;
  scope_value: string | null;
  created_at: string;
  expires_at: string;
  revoked: boolean;
  view_count: number;
  last_accessed_at: string | null;
  /** The recipient may also see the page images. */
  include_scans: boolean;
  /** The language the recipient's page starts in, if the owner chose one. */
  language: string | null;
  /** A visitor's browser must be approved by the owner before it reads anything. */
  require_approval: boolean;
  /** The recipient may ask questions about what the link shares. */
  allow_chat: boolean;
  /** The recipient may download a document's pages as a PDF (only with scans; T-68). */
  allow_download: boolean;
  /** Browsers waiting to be let in. */
  pending_requests: number;
  /** Its documents are being translated into its language, so many of so many; the copy is sealed again with them when they are done. */
  preparing?: { done: number; total: number };
  /** Documents that could not be translated into its language, after the tries: their reader sees the original (T-66). */
  untranslated?: number;
}

/** A browser asking to open a link that needs approval. `note`, `ip_address` and `user_agent` are the visitor's own words. */
export interface ShareRequest {
  id: string;
  share_link_id: string;
  link_label: string | null;
  /** The link can still be opened: approving a request on a dead link changes nothing. */
  link_active: boolean;
  status: 'pending' | 'approved' | 'denied';
  note: string | null;
  ip_address: string | null;
  user_agent: string | null;
  requested_at: string;
  decided_at: string | null;
  /** The code the visitor's key makes, shown on the visitor's screen too; the owner compares them before approving (SECURITY.md S-40). Null if the device does not hold the key. */
  code: string | null;
}

/** What has happened to a link since it was made. `detail` is JSON: for `changed`, `{ changes: [{ field, from, to }] }`. */
export interface ShareLinkEvent { at: string; kind: 'created' | 'changed' | 'revoked' | 'approved' | 'denied'; detail: string | null }
export interface ShareLinkDetail {
  link: ShareLink;
  /** What it shares now, resolved the way a recipient's read resolves it. */
  documents: Array<{ id: string; title: string | null; doc_date: string | null; doc_type: Document['doc_type']; provider: string | null }>;
  scope_ok: boolean;
  access: { total: number; first_at: string | null; last_at: string | null; addresses: Array<{ ip_address: string | null; country: string | null; count: number; last_at: string }>; recent: Array<{ accessed_at: string; ip_address: string | null; country: string | null; document_id: string | null }> };
  requests: ShareRequest[];
  events: ShareLinkEvent[];
}
export interface ShareLinkChange { label?: string | null; expires_days?: number; expires_hours?: number; include_scans?: boolean; require_approval?: boolean; allow_chat?: boolean; allow_download?: boolean; language?: string | null; scope?: ShareScope; scope_value?: unknown }

/** A document in the reader's language: the details and the owner's notes, translated and kept (see translation.ts). */
export interface TranslatedDocument {
  language: string;
  source_language: string | null;
  /** `same`: already in that language. `off`: translating is switched off here. */
  status: 'same' | 'cached' | 'translated' | 'off' | 'unavailable';
  /** `head`: the title, summary, notes and specialties, which come first; the fields and results follow in `full`. */
  part: 'head' | 'full';
  /** Some of it could not be translated and shows in the original; the rest is asked for again later. */
  incomplete?: boolean;
  title: string | null;
  ai_summary: string | null;
  user_notes: string | null;
  fields: Record<string, { label: string | null; value: string }>;
  measurements: Record<string, string>;
  doctors: Record<string, string | null>;
}

/** A shared document as the list gives it in a language: what is already translated, or that it is on its way. */
export type SharedListDocument = Document & {
  translation?: { status: TranslatedDocument['status']; title: string | null; ai_summary: string | null; user_notes: string | null } | null;
  translation_pending?: boolean;
};

/** What a share recipient can open: one document's details, and its pages only if scans were allowed. */
export interface SharedDocument {
  document: {
    id: string; title: string | null; doc_date: string | null; provider: string | null; doc_type: string | null;
    ai_summary: string | null; user_notes: string | null; language: string | null; page_start: number; page_end: number;
    /** `clinic`: the summary is a clinic's record's own words. */
    summary_by?: 'clinic' | null;
    /** Who sent it, where a clinic's app did. */
    sent_by?: string | null;
  };
  fields: Array<{ id: string; label: string; value: string; group_no: number | null } & SharedPlace>;
  measurements: Array<{
    id: string; name: string; value_text: string; unit: string | null; ref_low: number | null; ref_high: number | null;
    flag: Flag | null; taken_on: string | null;
  } & SharedPlace>;
  doctors: Array<{ id: string; name: string; specialty: string | null; role: DoctorRole; license_code: string | null }>;
  tags: string[];
  /** A confirmed episode it belongs to, all of whose documents the link shares. */
  episode: { title: string; first_date: string | null; last_date: string | null; provider: string | null } | null;
  scans: boolean;
  pages: Array<{ id: string; page_number: number; image_width: number; image_height: number; extraction_source: Page['extraction_source']; rotation: number }>;
}

/** Where on its page a shared detail was read: only when the link shares the scans. */
interface SharedPlace { page_id?: string; bbox_x0?: number | null; bbox_y0?: number | null; bbox_x1?: number | null; bbox_y1?: number | null }

/** What a job on the operator's side allows: nothing, looking, or changing. */
export type JobLevel = 'off' | 'look' | 'change';
export interface StaffJobs { admin: boolean; support: boolean; billing: JobLevel; marketing: JobLevel; waitsForSecondFactor: boolean }
export interface StaffNotices { days: string; from: number; to: number; mode: 'each' | 'hourly' | 'morning'; /** The languages this person reads besides their screens', a support message in one of them shown as written. */ languages?: string[] }
export interface StaffPerson {
  id: string; email: string; name: string | null; time_zone: string | null; admin: boolean; support: boolean; billing: JobLevel; marketing: JobLevel;
  two_step: boolean; holds_key: boolean; key_opened: boolean; notices: StaffNotices | null;
}
export interface AccountView {
  id: string; email: string; name: string | null; language: string | null; time_zone: string | null; created_at: string; approved: boolean; email_confirmed: boolean; two_step: boolean;
  plan: { plan: string; trial: boolean; seat: string; pages: number | null } | null;
  subscription: { plan: string; interval: string | null; status: string; until: string | null; ends: boolean; provider: string | null } | null;
  this_month: { pages: number; questions: number }; sessions: number; last_seen: string | null; withdrawal: { requested_at: string } | null; requests: number;
}
export type SupportKind = 'text' | 'records_ask' | 'records_grant' | 'records_stop' | 'records_open';
export interface SupportMessageRow { seq: number; author: 'person' | 'support'; kind: SupportKind; body: string; at: string; name: string | null }
export interface SupportRequestRow {
  id: string; key_id: string; state: 'waiting' | 'answered' | 'closed'; opened_at: string; last_at: string; last_from: 'person' | 'support'; closed_at: string | null;
  person_seen_at: string | null; access: { by: string; name: string | null; link: string; until: string } | null; wrapped_user: string; answered_by: string | null; messages: SupportMessageRow[];
}
export interface DeskRequestRow {
  id: string; key_id: string; state: 'waiting' | 'answered' | 'closed'; opened_at: string; last_at: string; last_from: 'person' | 'support'; closed_at: string | null;
  user_id: string; email: string | null; name: string | null; language: string | null; wrapped_support: string; first: string | null;
}
export interface DeskThreadRequest {
  id: string; key_id: string; state: 'waiting' | 'answered' | 'closed'; opened_at: string; last_at: string; last_from: 'person' | 'support'; closed_at: string | null;
  access: { by: string; name: string | null; link: string; until: string } | null; wrapped_support: string; context: string; messages: SupportMessageRow[];
}
export interface DeskKeyView {
  keys: Array<{ id: string; public_key: string; retired_at: string | null }>; current: string | null;
  mine: Array<{ key_id: string; sealed: string | null; boxed: string | null; giver_public_key: string | null }>;
  holders: Array<{ user_id: string; email: string | null; opened: boolean }>; can_make: boolean;
}

/** What the sign-in page needs before anyone is signed in. `approval`: people ask for an account and the administrator approves it. `private`: a private deployment. */
export interface AuthOptions { registration: 'operator' | 'open' | 'approval'; recovery: boolean; instance: 'public' | 'private'; billing: boolean; waitlist: boolean; operator?: Operator | null; /** The address to write to the people who run this Spine (`SPINE_OPERATOR_CONTACT`), the one every mail's footer gives. */ contact?: string | null }

/** Who runs this instance (the seller saved on the invoices page, where billing is on), for the footer; null where there is none. */
export interface Operator { name: string; ids: string[]; address: string | null; contact: string | null }

/** A browser asking to be let in, as the device that made the code sees it. */
export interface EnrolmentOffer { id: string; state: 'offered' | 'requested' | 'approved' | 'denied'; expires_at: string; requested_at: string | null; requester_agent: string | null; requester_country: string | null }

/** What every list the server pages says beside its rows: how many there are in all, and the page and the page size it used (the server's `routes/paging.ts`). */
export interface Paged { total: number; page: number; limit: number }

/** What each plan costs, as Stripe says; a plan the operator does not sell is absent. Nothing here is written in the app. */
export interface Prices { currency: string; essential?: { year: number; month: number }; premium: { year: number; month: number }; founding: { year: number }; family?: { year: number; month: number }; /** What the things bought once cost, for the ones sold here. */ addons?: { page_topup?: number } }
/** `prices` is null while Stripe cannot say what they are: the screens then show no amount and offer no purchase. */
export interface Pricing { enabled: boolean; /** The catalog has plans on sale (no prices with it means the provider could not be read just now). */ on_sale?: boolean; prices?: Prices | null; founding_left?: number; /** Essential is sold here. */ essential?: boolean; /** The family plan is sold here. */ family?: boolean; /** Who sells: the operator, and the operator's name. */ seller?: 'operator'; seller_name?: string | null }
/** One meter of the plan: pages for reading, messages for chat, pages for translation. `own_*` only on a plan whose seats are shared. */
export interface MeterView { used: number; /** What each month adds where unused pages carry over (the plan allowance is then what can be added by the end of this month). */ monthly?: number; /** Null where only adding is limited and using is only counted. */ allowance: number | null; own_used?: number; own_cap?: number }
/** What the account page shows of the plan (the server's `GET /api/billing`). */
export interface BillingView {
  enabled: boolean;
  plan?: 'trial' | 'free' | 'essential' | 'premium' | 'family';
  trial_ends_at?: string | null;
  subscription?: { status: string; interval: 'month' | 'year' | null; founding: boolean; ends_at: string | null; renews_at: string | null; /** While a payment is failing: the day the plan stops unless it goes through. */ stops_at?: string | null; /** What the next payment will be, as the payment provider counts it; absent where it cannot say. */ renews_minor?: number | null; currency?: string | null; provider: 'stripe' | 'operator' } | null;
  can_manage?: boolean;
  /** What the AI has done, in three meters: each in its own unit, the plan's (a pool on a plan with seats), and an account's own against its cap there. */
  /** What the plan lets the share links send in a month: times opened, and bytes (with what the owner's own devices read). */
  links?: { views: { used: number; allowance: number | null }; bytes: { used: number; allowance: number | null } };
  /** What the account has done in all, its own (never a pool's): pages read for it, questions answered, pages translated. */
  totals?: { pages: number; messages: number; translated: number };
  ai?: { period: 'trial' | 'month'; reading: MeterView; chat: MeterView; translation: MeterView; /** Extra pages for reading an archive, once for the life of the account. */ import: MeterView };
  vault?: { used_bytes: number; limit_bytes: number };
  /** `limit` is null where the plan does not limit how many are live. */
  shares?: { live: number; limit: number | null };
  /** The things bought once: whether this account may buy each now, and what is left of it. */
  addons?: { page_topup: { buyable: boolean; pages_left: number } };
  /** The link this account can send, what each side gets, and how many of the most it has been rewarded for. */
  invite?: { token: string; pages: number; reward_pages: number; rewarded: number; max: number; on_the_way?: string[] };
  features?: { translation: boolean; chat: boolean; linking: boolean; related: boolean; files_export: boolean; approval_mode: boolean; delegation: boolean };
  people?: { limit: number };
  /** The payment provider paused the plan after its payment failed at every retry; paying the payment resumes it. */
  paused?: boolean;
  limits?: { pages: number | null; /** The pages of it that invitations added to the plan's own. */ pages_bonus?: number; /** Top-up pages left, which lift the limit until they are used. */ topup_left?: number };
  /** A purchase asks for the billing details first (the operator issues the invoices). */
  billing_details?: boolean;
  /** Whether to offer withdrawing from the purchase (the fourteen days), until when, and whether a request is open. */
  withdrawal?: { allowed: boolean; until: string | null; requested: boolean };
  /** `organizer` pays for a plan others hold seats in; `member` holds a seat in another's plan. */
  seat?: 'organizer' | 'member' | 'none';
  seats?: { limit: number };
  essential?: boolean;
  family?: boolean;
  prices?: Prices | null;
  founding_left?: number;
}

/** Whether the company is registered for VAT, from which day (`YYYY-MM-DD`), and whether it has joined the One Stop Shop (the server's `billing/invoicing/vat.ts`). */
export interface InvoiceVat { registered: boolean; from: string | null; oss: boolean }

/** Who the invoices are made out by (the server's `billing/invoicing/seller.ts`). */
export interface InvoiceSeller {
  name: string; cif: string; street: string; city: string; county: string; postalCode: string;
  tradeName?: string; sector?: string; vatId?: string; registerNo?: string; email?: string; phone?: string;
  accounts?: Array<{ iban: string; bank?: string; bic?: string; currency?: string }>;
}

/** One setting the admin page changes (the server's `operator-settings.ts`); its words are the server's, in English. */
export interface OperatorSetting { key: string; label: string; help: string; unit: 'count' | 'percent' | 'euros' | 'days'; min: number; max: number; fallback: number | null; env?: string; value: number | null; source: 'admin' | 'environment' | 'default'; updated_at: string | null }

/** What the checkout page shows before the person pays (`GET /api/billing/checkout`). Amounts in the minor unit. */
export interface CheckoutPreview {
  plan: 'essential' | 'premium' | 'family' | null;
  interval: 'month' | 'year' | null;
  addon: 'page_topup' | null;
  founding: boolean;
  currency: string;
  price_minor: number;
  discount_minor: number;
  today_minor: number;
  /** The next payment; null for a thing bought once. */
  renews_minor: number | null;
  renews_on: string | null;
  code: { code: string; percent_off: number; duration: 'once' | 'repeating' | 'forever'; months: number | null } | null;
  code_problem: { code: string; error: string } | null;
  details: import('spine-core/billing/billing-details').BillingDetails | null;
}

/** A discount code as the admin's Codes page shows it. */
export interface AdminCode {
  id: string; code: string; percentOff: number; duration: 'once' | 'repeating' | 'forever'; months: number | null;
  products: Array<'essential' | 'premium' | 'family' | 'page_topup'> | null; firstTimeOnly: boolean; maxRedemptions: number | null; timesRedeemed: number; expiresAt: string | null; active: boolean;
}

/** What the AI page of the admin shows (`server/src/routes/admin-ai.ts`). */
export interface AdminAiPage {
  providers: Array<{ id: string; label: string; suggestions: string[]; model: string | null; running: boolean }>;
  /** What the relay runs now; null where it did not answer. */
  relay: { provider: string | null; model: string | null; environment_model: string | null; chosen: boolean } | null;
  prices: {
    default: { input: number; output: number };
    models: Array<{ model: string; input: number; output: number }>;
    fetched_at: string | null;
    problems: string[];
    proposals: Array<{ model: string; provider: string; name: string; inputPerMillionEur: number; outputPerMillionEur: number; inputUsd: number; outputUsd: number; rate: number; source?: 'page' | 'model'; current: { input: number; output: number; own: boolean } }>;
  };
  /** What the relay found when a model was just saved. */
  check?: { configured: boolean; reached: boolean | null } | null;
}

/** The hidden fair-use ceilings as the admin page edits them: each value with the built-in one and where the value in force comes from. */
export interface FairUseSection { title: string; rows: Array<{ path: string; label: string; unit: 'count' | 'bytes' | 'multiple' | 'fraction' | 'euros'; value: number; builtin: number; source: 'admin' | 'file or default'; none?: true; plan?: { n: number; per: 'month' | 'trial' } }> }

/** One line of the operator's archive of invoices. `anaf` is null where a service sends them. */
export interface ArchivedInvoice {
  id: string; number: string; kind: 'invoice' | 'credit'; date: string; buyer: string | null; reverses: string | null; reversed_by: string[];
  anaf: 'ok' | 'sent' | 'nok' | 'abroad' | 'waiting' | null; message: string | null; what: string | null; total_minor: number | null; currency: string | null; pdf: boolean;
  /** ANAF's signed ZIP is kept and can be downloaded. */
  signed: boolean;
}
/** The admin checklist: each setup step done or not, and the issues present now (`count` is a number, a percentage or days, as the issue says). */
export interface AdminChecklist {
  steps: Array<{ id: 'seller' | 'vat' | 'efactura' | 'catalog' | 'live_payments' | 'mail' | 'ai'; done: boolean; detail?: string | null; /** The service asked has not answered yet. */ checking?: boolean }>;
  issues: Array<{ id: 'settings' | 'prices_differ' | 'model_prices' | 'invoices_stopped' | 'efactura_rejected' | 'efactura_expiring' | 'withdrawals' | 'approvals' | 'apps_waiting' | 'practices_waiting' | 'vat_ceiling' | 'eu_threshold' | 'ai_above_alert' | 'ai_budget' | 'check_failed'; count?: number; detail?: string | null }>;
  can_act: boolean;
}

/** The operator's numbers (the server's `GET /api/admin/dashboard`). */
export interface AdminDashboard {
  generated_at: string;
  windows: Record<'today' | 'days7' | 'days30', Record<string, number>>;
  sources: Record<string, number>;
  accounts: { total: number; by_plan: Record<string, number>; founding: { held: number; limit: number } };
  funnel: { signups: number; read: number; imported: number; asked: number; translated: number };
  cohorts: Array<{ week: string; signups: number; read: number; asked: number; translated: number }>;
  costs: {
    month: string; euros: number; budget_euros: number | null; above_alert: number; by_plan: Record<string, number>; per_signup_trial: number | null;
    /** What each kind of work cost this month over every account, how much of it was done (pages read, questions, pages translated; null where it is not counted) and what one cost. */
    by_kind: Array<{ kind: 'reading' | 'sorting' | 'chat' | 'translation' | 'help' | 'desk'; euros: number; done: number | null; each: number | null }>;
  };
  limits: Record<string, number>;
  guardrails: Array<{ key: string; value: number | null; target: number; unit: 'percent' | 'count' | 'euros'; state: 'ok' | 'amber' | 'red' | 'early'; note: string }>;
}

/** The accounts that share one plan (the server's `GET /api/family`). */
export type FamilyView =
  | { enabled: false }
  | { enabled: true; role: 'none'; profiles: { used: number; limit: number } }
  | { enabled: true; role: 'member'; organizer_email: string; organizer_name?: string | null; profiles: { used: number; limit: number }; cooldown_days: number }
  | { enabled: true; role: 'organizer'; seats: { used: number; limit: number }; members: Array<{ id: string; email: string; name?: string | null; joined_at: string }>; invites: Array<{ id: string; created_at: string; expires_at: string }>; profiles: { used: number; limit: number }; invite_days: number; cooldown_days: number };

/** A follow-up a document asks for: proposed from what it says, a reminder once the owner confirms its date and words. */
export interface Reminder {
  id: string;
  document_id: string;
  document_title: string | null;
  document_date: string | null;
  text: string;
  due_on: string;
  status: 'proposed' | 'confirmed' | 'dismissed' | 'done' | 'passed';
  on_page: number | null;
  created_at: string;
  updated_at: string;
}

export interface EmergencyView {
  card: import('spine-core/emergency').CardContent;
  updated_at: string | null;
  /** When the card was last saved or said to be still right; a year later `review_due` is set. */
  reviewed_at: string | null;
  /** The day the card that is sent and printed says it was last checked or changed (YYYY-MM-DD). */
  checked_on: string;
  review_due: boolean;
  published: { id: string; address: string; since: string | null } | null;
  /** The card as the plain text an offline code holds, and how many items did not fit. */
  offline: { text: string; omitted: number };
  /** The name and birth date the card takes from the person's profile where it holds none of its own (empty where the profile has none). */
  from_profile: { name: string; born: string };
  scans: Array<{ id: string; at: string; country: string | null }>;
}

/** The language the sample records are named in: the screen's, where the sample has it, else English. */
export type DemoLanguage = 'en' | 'ro' | 'fr' | 'de';

export interface CatalogView {
  enabled: boolean;
  provider?: string;
  environment?: 'sandbox' | 'production';
  canPublish?: boolean;
  currency?: string;
  products?: Array<{
    id: string; name: string; description: string | null; on_sale: boolean; in_step: boolean; periods: Array<'month' | 'year' | 'once'>;
    prices: Array<{ period: 'month' | 'year' | 'once'; currency: string; amount_minor: number; version: number; sent: boolean; earlier: Array<{ version: number; amount_minor: number }> }>;
  }>;
}

/** What became of one file of a zip, or of one of its documents (`spine-core` store/types/records.ts, ImportItem). */
export interface ImportItem {
  file: string | null;
  outcome: 'restored' | 'added' | 'unread' | 'already' | 'set_aside' | 'repeated' | 'skipped' | 'failed';
  reason?: string | null;
  documents?: number;
  document?: string | null;
  also?: string | null;
}

/** What an uploaded zip turned out to be and what became of its files, shown until the person ticks it as seen. */
export interface ImportReport {
  id: string;
  filename: string | null;
  kind: 'spine' | 'plain' | 'refused';
  summary: { restored?: number; accepted?: number; duplicates?: number; refused?: number; failed?: number; linking?: boolean; reason?: string };
  items: ImportItem[];
  created_at: string;
}
