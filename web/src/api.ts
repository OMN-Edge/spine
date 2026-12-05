import { askForPassword } from './reauth';
import { credentialFor, deriveKey, vaultState } from './crypto/vault-state';
import { prepareSignIn, type PasskeyUnlock } from './crypto/vault-client';
import { rememberKdf } from './crypto/kdf-trust';
import { getWithPrf, prfSupported, saidItOpensRecords } from './crypto/passkey-prf';
import { checkPasswordPolicy } from './crypto/password-policy';
import { rewrapForPassword, wrapForPasskey, type KdfParams, type VaultKeyPayload } from './crypto/keys';
import { startAuthentication, startRegistration, type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { appFetch } from './core/client';
import { fromCode, makeOffer, readEnrolmentCode } from './crypto/enrolment';
import { clearSealedCache } from './crypto/sealed-cache';
/** Why a document the model was asked about was left unread (core's `READ_FAILURES`). */
export type ReadFailure = 'runaway' | 'unreadable' | 'refused';

export type DocType =
  | 'lab_result'
  | 'discharge_note'
  | 'vaccination'
  | 'imaging'
  | 'prescription'
  | 'consultation_note'
  | 'other';

/** Why a list's translation stopped (core/src/translation.ts): the plan, a total or the account's ceiling, or the model away. */
export type TranslationStop = 'plan' | 'allowance' | 'fair_use' | 'service';

export interface Document {
  /** Only on search results: the text around a match, each match between \u0001 and \u0002. */
  snippet?: string;
  id: string;
  source_file_id: string;
  page_start: number;
  page_end: number;
  title: string | null;
  doc_date: string | null;
  provider: string | null;
  doc_type: DocType | null;
  ai_summary: string | null;
  user_notes: string | null;
  reviewed: boolean;
  /** Values read with low confidence and not yet confirmed or edited; 0 once the document is reviewed. */
  to_check?: number;
  /** What it is written in (a two-letter code), if known. */
  language: string | null;
  /** An investigation's: what it was done with, as the paper says it. */
  modality?: string | null;
  /** A consultation's: the specialty of the doctor who wrote it, as their stamp prints it. */
  specialty?: string | null;
  /** A consultation's: the specialty it is filed under (its own field, a name of the list where the reading placed it). */
  filed_under?: string | null;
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

export type Flag = 'low' | 'high' | 'normal';
export type DoctorRole = 'author' | 'prescriber' | 'referrer' | 'other';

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

export interface ExtractedField {
  id: string;
  document_id: string;
  page_id: string;
  label: string;
  value: string;
  /** Fields with the same number belong together (one prescription line). */
  group_no: number | null;
  source_snippet: string | null;
  bbox_x0: number | null;
  bbox_y0: number | null;
  bbox_x1: number | null;
  bbox_y1: number | null;
  confidence: number | null;
  needs_check?: boolean;
}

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
/** `answer` is null when no document matched the question: nothing was asked of the model. */
/** A change the chat prepared. It has done nothing: the person confirms it, and Confirm sends `calls` (or, for a share link, what the card builds). */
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
export interface DoctorEntry { id: string; name: string; specialty: string | null; clinic: string | null; license_code: string | null; document_count: number }
export interface TestEntry { canonical: string; name: string; count: number; units: string[] }
export type Proposal = { id: string } & (
  | { kind: 'share_link'; documents: DocRef[]; label: string | null; expires_days: number; language: string | null; require_approval: boolean; include_scans: boolean; allow_chat: boolean; approval_mail: boolean }
  | { kind: 'add_note'; document: DocRef; text: string; calls: ProposedCall[] }
  | { kind: 'edit_document'; document: DocRef; changes: DetailChange[]; calls: ProposedCall[] }
  | { kind: 'tag_documents'; items: Array<{ document: DocRef; add: string[]; remove: string[] }>; calls: ProposedCall[] }
  | { kind: 'mark_reviewed'; documents: DocRef[]; calls: ProposedCall[] }
  | { kind: 'link_documents'; from: DocRef; to: DocRef; link_kind: 'requests' | 'follow_up' | 'same_episode'; calls: ProposedCall[] }
  | { kind: 'merge_doctors'; groups: Array<{ keep: DoctorEntry; merge: DoctorEntry[]; final: { name: string; specialty: string | null; clinic: string | null; license_code: string | null } }> }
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
  scope: 'all' | 'tag' | 'document_ids' | 'date_range' | 'episode';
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
export interface ShareLinkChange { label?: string | null; expires_days?: number; expires_hours?: number; include_scans?: boolean; require_approval?: boolean; allow_chat?: boolean; allow_download?: boolean; language?: string | null; scope?: string; scope_value?: unknown }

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

/** An error response, with the machine-readable `code` when the server sent one. */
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

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

/** What the sign-in page needs before anyone is signed in. `approval`: people ask for an account and the administrator approves it. `private`: a private deployment. */
export interface AuthOptions { registration: 'operator' | 'open' | 'approval'; recovery: boolean; instance: 'public' | 'private'; billing: boolean; waitlist: boolean; operator?: Operator | null; /** The address to write to the people who run this Spine (`SPINE_OPERATOR_CONTACT`), the one every mail's footer gives. */ contact?: string | null }

/** Who runs this instance (the seller saved on the invoices page, where billing is on), for the footer; null where there is none. */
export interface Operator { name: string; ids: string[]; address: string | null; contact: string | null }

async function req<T>(url: string, options?: RequestInit, retried = false): Promise<T> {
  const res = await appFetch(url, {
    // Only a request that sends JSON says so. Fastify refuses an empty body that claims to
    // be JSON, so a POST with no body (sign out, extract again, read the whole file again)
    // used to fail with a 400 whenever it came from the app.
    headers: options?.body !== undefined ? { 'Content-Type': 'application/json' } : {},
    ...options,
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ error: res.statusText }))) as {
      error?: string;
      code?: string;
    };
    // A sensitive action asks for the password again; once it is typed the same request goes through (S-33).
    if (res.status === 403 && err.code === 'reauth_required' && !retried && (await askForPassword())) {
      return req<T>(url, options, true);
    }
    throw new ApiError(err.error ?? res.statusText, res.status, err.code);
  }
  return res.json() as Promise<T>;
}

/**
 * A question whose reply comes as JSON lines (NDJSON): what the agent is looking up (`step`), the answer as it is written (`delta`),
 * `reset` when what was shown was a lead-in, then `done` with the reply or `error`. Nothing is trusted until `done`. Used by the
 * owner's chat and by a share recipient's.
 */
async function readReplyStream<T>(url: string, body: unknown, handlers: ChatStreamHandlers, signal?: AbortSignal): Promise<T> {
  const res = await appFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) });
  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => ({ error: res.statusText }))) as { error?: string; code?: string };
    throw new ApiError(err.error ?? res.statusText, res.status, err.code);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let reply: T | null = null;
  const handle = (text: string) => {
    if (!text.trim()) return;
    const event = JSON.parse(text) as { type: string; text?: string; reply?: T; status?: number; error?: string; code?: string } & Partial<ChatStep>;
    if (event.type === 'step' && event.kind) handlers.step({ kind: event.kind, detail: event.detail });
    else if (event.type === 'delta' && event.text) handlers.delta(event.text);
    else if (event.type === 'reset') handlers.reset();
    else if (event.type === 'done' && event.reply) reply = event.reply;
    else if (event.type === 'error') throw new ApiError(event.error ?? 'could not answer', event.status ?? 502, event.code);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: !done });
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) { handle(buffer.slice(0, at)); buffer = buffer.slice(at + 1); }
    if (done) break;
  }
  handle(buffer);
  if (!reply) throw new ApiError('could not answer', 502);
  return reply;
}

const post = <T>(url: string, body: unknown) =>
  req<T>(url, { method: 'POST', body: JSON.stringify(body) });

const put = <T>(url: string, body: unknown) =>
  req<T>(url, { method: 'PUT', body: JSON.stringify(body) });

const patch = <T>(url: string, body: unknown) =>
  req<T>(url, { method: 'PATCH', body: JSON.stringify(body) });

const del = <T>(url: string) =>
  req<T>(url, { method: 'DELETE' });

/** A browser asking to be let in, as the device that made the code sees it. */
export interface EnrolmentOffer { id: string; state: 'offered' | 'requested' | 'approved' | 'denied'; expires_at: string; requested_at: string | null; requester_agent: string | null; requester_country: string | null }

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('stopped', 'AbortError')); }, { once: true });
});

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

/** The hidden fair-use ceilings as the admin page edits them: each value with the built-in one and where the value in force comes from. */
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

export interface FairUseSection { title: string; rows: Array<{ path: string; label: string; unit: 'count' | 'bytes' | 'multiple' | 'fraction' | 'euros'; value: number; builtin: number; source: 'admin' | 'file or default'; none?: true; plan?: { n: number; per: 'month' | 'trial' } }> }

/** The operator's numbers (the server's `GET /api/admin/dashboard`). */
/** One line of the operator's archive of invoices. `anaf` is null where a service sends them. */
export interface ArchivedInvoice {
  id: string; number: string; kind: 'invoice' | 'credit'; date: string; buyer: string | null; reverses: string | null; reversed_by: string[];
  anaf: 'ok' | 'sent' | 'nok' | 'abroad' | 'waiting' | null; message: string | null; what: string | null; total_minor: number | null; currency: string | null; pdf: boolean;
}
/** The admin checklist: each setup step done or not, and the issues present now (`count` is a number, a percentage or days, as the issue says). */
export interface AdminChecklist {
  steps: Array<{ id: 'seller' | 'vat' | 'efactura' | 'catalog' | 'live_payments' | 'mail' | 'ai'; done: boolean; detail?: string | null; /** The service asked has not answered yet. */ checking?: boolean }>;
  issues: Array<{ id: 'settings' | 'prices_differ' | 'model_prices' | 'invoices_stopped' | 'efactura_rejected' | 'efactura_expiring' | 'withdrawals' | 'approvals' | 'vat_ceiling' | 'eu_threshold' | 'ai_above_alert' | 'ai_budget' | 'check_failed'; count?: number; detail?: string | null }>;
  can_act: boolean;
}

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
export const demoLanguageOf = (lang: string): DemoLanguage => (lang === 'ro' || lang === 'fr' || lang === 'de' ? lang : 'en');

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

/** What this browser holds of the records, dropped after they were erased on the server: the open core and its memory, and the sealed copy. Nothing in it is worth saving. */
async function forgetThisDevice(): Promise<void> {
  await vaultState.lock(true).catch(() => undefined);
  await clearSealedCache();
}

export const api = {
  emergency: {
    get: () => req<EmergencyView>('/api/emergency'),
    save: (card: import('spine-core/emergency').CardContent) => put<EmergencyView>('/api/emergency', card),
    /** The card's allergies, conditions, medicines and notes in a second language, for the owner to correct; nothing is saved by asking. */
    translate: (language: string) => post<{ second: NonNullable<import('spine-core/emergency').CardContent['second']>; missing: number }>('/api/emergency/translate', { language }),
    publish: () => post<EmergencyView>('/api/emergency/publish', undefined),
    unpublish: () => del<EmergencyView>('/api/emergency/publish'),
    /** The owner looked and it is still right. */
    reviewed: () => post<EmergencyView>('/api/emergency/reviewed', undefined),
    /** After taking a profile at eighteen: the card published for it becomes this account's. */
    takeOver: () => post<EmergencyView>('/api/emergency/take-over', undefined),
    /** A new code for the card (the old one is turned off first), for when the printed one is lost. */
    replace: () => post<EmergencyView>('/api/emergency/replace', undefined),
  },
  mail: {
    /** Stops the reminders and the trial's summary for the account a mail's link was made for. */
    unsubscribe: (token: string) => post<{ ok: boolean }>('/api/mail/unsubscribe', { token }),
    /** Whether Spine's notes about using it are sent to this account, and turning them on or off. */
    notes: () => req<{ on: boolean }>('/api/account/notes'),
    setNotes: (on: boolean) => put<{ on: boolean }>('/api/account/notes', { on }),
  },
  billing: {
    pricing: () => req<Pricing>('/api/pricing'),
    get: () => req<BillingView>('/api/billing'),
    /** Where to send the person to pay: the provider's checkout, on a page of its own. */
    checkout: (interval: 'month' | 'year', plan: 'essential' | 'premium' | 'family' = 'premium', code?: string) => post<{ url: string }>('/api/billing/checkout', { interval, plan, ...(code ? { code } : {}) }),
    /** What the checkout page shows before paying: the price, a typed code and what it changes, what is paid today and at the next payment, and the billing details held. */
    checkoutPreview: (what: { plan: 'essential' | 'premium' | 'family'; interval: 'month' | 'year' } | { addon: 'page_topup' }, code?: string) =>
      req<CheckoutPreview>(`/api/billing/checkout?${new URLSearchParams({ ...('addon' in what ? { addon: what.addon } : { plan: what.plan, interval: what.interval }), ...(code ? { code } : {}) })}`),
    /** The billing details an invoice needs: whether a purchase asks for them (where the operator issues invoices), and what is held, read from the payment provider. */
    details: () => req<{ required: boolean; details: import('spine-core/billing/billing-details').BillingDetails | null }>('/api/billing/details'),
    saveDetails: (details: import('spine-core/billing/billing-details').BillingDetails) => put<{ ok: true }>('/api/billing/details', details),
    /** A request to withdraw from the purchase, which the operator decides. */
    withdraw: () => post<{ ok: boolean; requested_at: string }>('/api/billing/withdraw', {}),
    /** The account's invoices, and the address of one's PDF (asked for when it is pressed, since it does not last). */
    invoices: (page = 1, limit = 20) => req<{ invoices: Array<{ ref: string; number: string; at: string; credit_note: boolean; what?: string | null; total_minor?: number | null; currency?: string | null }> } & Paged>(`/api/billing/invoices?page=${page}&limit=${limit}`),
    invoicePdf: (ref: string) => post<{ url: string }>('/api/billing/invoices/pdf', { ref }),
    /** The thing bought once: 100 more pages. */
    addon: (addon: 'page_topup', code?: string) => post<{ url: string }>('/api/billing/checkout', { addon, ...(code ? { code } : {}) }),
    /** What changing the subscription to a higher plan, or to yearly, costs now (for what is left of the period) and renews at. `at` goes back with the change. */
    previewChange: (plan: 'essential' | 'premium' | 'family', interval: 'month' | 'year') =>
      req<{ plan: string; interval: string; at: number; from: { plan: string; interval: string }; due_now: { minor: number; currency: string }; renews: { minor: number; currency: string; at: string | null }; founding_lost: boolean }>(`/api/billing/change?plan=${plan}&interval=${interval}`),
    /** Makes the change, charged now to the saved card: done, or the provider's page where the payment is confirmed (nothing changes until it is). */
    change: (plan: 'essential' | 'premium' | 'family', interval: 'month' | 'year', at: number) =>
      post<{ changed: true; plan: string; interval: string } | { changed: false; confirm_url: string }>('/api/billing/change', { plan, interval, at }),
    /** The provider's page for the subscription: its overview, or straight to cancelling or to the card. */
    portal: (action?: 'cancel' | 'payment_method') => post<{ url: string }>('/api/billing/portal', action ? { action } : {}),
    retry: () => post<{ status: 'paid' } | { status: 'declined'; reason: string | null } | { status: 'confirm'; url: string } | { status: 'nothing' }>('/api/billing/retry', {}),
  },
  family: {
    get: () => req<FamilyView>('/api/family'),
    invite: () => post<{ id: string; secret: string; expires_at: string }>('/api/family/invites', {}),
    cancelInvite: (id: string) => del<{ ok: true }>(`/api/family/invites/${encodeURIComponent(id)}`),
    remove: (memberId: string) => del<{ ok: true }>(`/api/family/members/${encodeURIComponent(memberId)}`),
    preview: (id: string, secret: string) => post<{ organizer_email: string; organizer_name?: string | null; expires_at: string; cooldown_days: number }>('/api/family/preview', { id, secret }),
    join: (id: string, secret: string) => post<{ ok: true }>('/api/family/join', { id, secret }),
    leave: () => post<{ ok: true }>('/api/family/leave', {}),
  },
  /** Asking to be told when Spine opens. The answer is the same whether or not the address was already there. */
  waitlist: (email: string, source?: string) => post<{ ok: boolean }>('/api/waitlist', { email, source }),
  /** The accounts waiting for approval (SPINE_REGISTRATION=approval); only an address in SPINE_ADMIN_EMAILS is let see them. */
  admin: {
    /** What this account may do on the operator's side (the server's `staff/jobs.ts`): the administrator, someone with a job, or neither, and the jobs. */
    role: () => req<{ role: 'admin' | 'staff' | null; jobs: StaffJobs }>('/api/admin/role'),
    /** What waits for support, for Today: counts and the oldest time. */
    today: () => req<{ jobs: StaffJobs; support: { waiting: number; answered: number; oldest_waiting_at: string | null } | null }>('/api/admin/today'),
    /** The people who hold a job, and the administrators the settings name (the server's `routes/staff.ts`). */
    people: () => req<{ people: StaffPerson[] }>('/api/admin/people'),
    addPerson: (email: string, jobs: Pick<StaffJobs, 'support' | 'billing' | 'marketing'>) => post<{ person: StaffPerson }>('/api/admin/people', { email, ...jobs }),
    setJobs: (id: string, jobs: Pick<StaffJobs, 'support' | 'billing' | 'marketing'>) => put<{ person: StaffPerson | null }>(`/api/admin/people/${encodeURIComponent(id)}`, jobs),
    log: (page = 1) => req<Paged & { lines: Array<{ at: string; kind: string; actor: string | null; subject: string | null; detail: Record<string, unknown> | null }> }>(`/api/admin/log?page=${page}`),
    notices: () => req<{ notices: StaffNotices; time_zone: string | null }>('/api/admin/notices'),
    saveNotices: (n: StaffNotices) => put<{ ok: boolean }>('/api/admin/notices', n),
    findAccounts: (q: string) => post<{ accounts: Array<{ id: string; email: string; name: string | null }> }>('/api/admin/accounts/find', { q }),
    account: (id: string) => req<{ account: AccountView }>(`/api/admin/accounts/${encodeURIComponent(id)}/view`),
    /** What the operator looks at: counts and the plans accounts are on, never a person (the server's `dashboard.ts`). */
    dashboard: () => req<AdminDashboard>('/api/admin/dashboard'),
    /** The Overview's checklist (the server's `admin-checklist.ts`): the setup steps and what needs the operator now, as ids and numbers; the page holds the words. */
    checklist: () => req<AdminChecklist>('/api/admin/checklist'),
    /** The settings the admin page changes: what applies, where it comes from, and whether this account may change them. */
    settings: () => req<{ settings: OperatorSetting[]; can_edit: boolean }>('/api/admin/settings'),
    /** Who the invoices are made out by, whether this account may change it, and which provider numbers them (and Spine's series where it is Spine). */
    seller: () => req<{ seller: InvoiceSeller | null; issuer: string | null; series: string | null; can_edit: boolean }>('/api/admin/seller'),
    /** The invoices and credit notes of a month (`YYYY-MM`) or a quarter (`YYYY-Qn`) as a file for the accountant (the server's `routes/admin.ts`, `billing/invoicing/journal.ts`). */
    invoiceExport: async (period: string, format: 'csv' | 'pdf'): Promise<Blob> => {
      const res = await appFetch(`/api/admin/invoices/export?period=${encodeURIComponent(period)}&format=${format}`);
      if (!res.ok) throw new ApiError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? res.statusText, res.status);
      return res.blob();
    },
    /** Whether the company is registered for VAT (the server's `billing/invoicing/vat.ts`). */
    vat: () => req<{ vat: InvoiceVat; /** Whether anyone has said either way: until then `vat` is only what is assumed. */ chosen: boolean; issuer: string | null; seller_has_vat_id: boolean; romania_rate: number; oss_available: boolean; can_edit: boolean }>('/api/admin/vat'),
    saveVat: (vat: InvoiceVat) => put<{ vat: InvoiceVat }>('/api/admin/vat', vat),
    saveSeller: (seller: InvoiceSeller) => put<{ seller: InvoiceSeller | null }>('/api/admin/seller', seller),
    setSetting: (key: string, value: number | null) => put<{ settings: OperatorSetting[] }>('/api/admin/settings', { key, value }),
    /** The hidden fair-use ceilings, for an administrator only (the server's `plans/fair-use-admin.ts`). */
    ai: () => req<AdminAiPage>('/api/admin/ai'),
    codes: () => req<{ codes: AdminCode[]; products: Array<'essential' | 'premium' | 'family' | 'page_topup'> }>('/api/admin/codes'),
    makeCode: (code: { code: string; percent_off: number; duration: 'once' | 'repeating' | 'forever'; months?: number | null; products: string[]; first_time_only: boolean; max_redemptions: number | null; expires_on: string | null }) =>
      post<{ code: AdminCode }>('/api/admin/codes', code),
    /** Ends the plans of the people using a code that is free for as long as a plan runs. */
    codeEnd: (id: string) => post<{ ended: number }>(`/api/admin/codes/${encodeURIComponent(id)}/end`, {}),
    codeOff: (id: string) => post<{ ok: true }>(`/api/admin/codes/${encodeURIComponent(id)}/off`, {}),
    /** Chooses the model of a provider (null: the environment's); saved only after the relay says the provider is configured and answers. */
    setAiModel: (provider: string, model: string | null) => put<AdminAiPage>('/api/admin/ai/model', { provider, model }),
    fetchAiPrices: () => post<AdminAiPage>('/api/admin/ai/prices/fetch', {}),
    applyAiPrice: (model: string) => post<AdminAiPage>('/api/admin/ai/prices/apply', { model }),
    setAiPrice: (model: string, input: number | null, output?: number) => put<AdminAiPage>('/api/admin/ai/prices', { model, input, ...(output === undefined ? {} : { output }) }),
    fairUse: () => req<{ sections: FairUseSection[] }>('/api/admin/fair-use'),
    setFairUse: (path: string, value: number | null) => put<{ sections: FairUseSection[] }>('/api/admin/fair-use', { path, value }),
    /** Every invoice and credit note that has a number, with its buyer (the server's `billing/invoicing/archive.ts`); each one's PDF is at `/api/admin/invoices/archive/:id/pdf`. */
    invoiceArchive: (look: { search: string; month: string; anaf: string; page: number }) => post<Paged & { months: string[]; invoices: ArchivedInvoice[] }>('/api/admin/invoices/find', look),
    /** The invoices the operator owes: how many in each state, the ones that stopped and why, and the EU consumer sales against the yearly threshold (the server's `billing/invoicing/`). */
    invoices: (page = 1) => req<Paged & {
      counts: Record<'pending' | 'issued' | 'done' | 'failed' | 'check', number>;
      stopped: Array<{ ref: string; state: 'failed' | 'check'; attempts: number; reason: string | null; invoice: string | null; at: string; can_retry: boolean }>;
      eu: { year: number; this_year: number; last_year: number; limit: number };
    }>(`/api/admin/invoices?page=${page}`),
    /** Tries an invoice that stopped again, or settles it because it was made by hand. */
    mendInvoice: (ref: string, action: 'retry' | 'settle') => post<{ ok: boolean }>('/api/admin/invoices', { ref, action }),
    /** Spine's own e-Factura link (the server's `spine-anaf` package): whether ANAF has authorised it and until when, and the newest documents with ANAF's word on each. */
    efactura: () => req<{
      enabled: boolean; mode?: 'test' | 'prod'; series?: string; seller?: { name: string; cif: string } | null;
      authorised?: boolean; accessExpiresAt?: string | null; refreshExpiresAt?: string | null;
    }>('/api/admin/efactura').then(v => v as { enabled: false } | Required<Pick<typeof v, 'mode' | 'series' | 'seller' | 'authorised' | 'accessExpiresAt' | 'refreshExpiresAt'>> & { enabled: true }),
    /** Asks ANAF's own test service whether the token is accepted, with nothing sent to e-Factura. */
    testEfactura: () => post<{ ok: boolean; status: number | null; message: string; certificateSeen: boolean }>('/api/admin/efactura/test', {}),
    /** Where to send the browser to sign in with the certificate at ANAF. */
    authoriseEfactura: () => post<{ url: string }>('/api/admin/efactura/authorise', {}),
    /** The buyers who asked to withdraw from a purchase, and the operator's decision: pay back (all, or an amount) and end the plan, or decline with a reason. */
    withdrawals: (page = 1) => req<Paged & { requests: Array<{ id: string; email: string | null; plan: string | null; interval: string | null; requested_at: string; first_payment: string | null; used: { pages: number; questions: number; translated: number } | null; earlier_refunds: number; suggested: { refundMinor: number; keptMinor: number; currency: string; days: number; periodDays: number } | null }> }>(`/api/admin/withdrawals?page=${page}`),
    /** What each account with a subscription has (the plan, who bills it, its state and end), for an administrator only. */
    subscriptions: (page = 1) => req<Paged & { subscriptions: Array<{ email: string | null; plan: string; interval: string | null; provider: string; status: string; founding: boolean; until: string | null; ends: boolean }> }>(`/api/admin/subscriptions?page=${page}`),
    decideWithdrawal: (id: string, extra: { amount?: number } = {}) => post<{ ok: boolean }>('/api/admin/withdrawals', { id, action: 'refund', ...extra }),
    /** What is sold (the server's `billing/products.ts`): each product with its prices as versions, whether each has been sent to the payment provider, and the prices named in the environment that are not yet in it. */
    catalog: () => req<CatalogView>('/api/admin/catalog'),
    saveProduct: (id: string, patch: { name?: string; description?: string | null; on_sale?: boolean }) => put<{ ok: boolean }>(`/api/admin/catalog/${encodeURIComponent(id)}`, patch),
    setPrice: (id: string, period: string, amountMinor: number) => put<{ ok: boolean; version: number }>(`/api/admin/catalog/${encodeURIComponent(id)}/price`, { period, amount_minor: amountMinor }),
    publishCatalog: () => post<{ reports: Array<{ product: string; state: 'in_step' | 'published' | 'failed'; message: string | null }> }>('/api/admin/catalog/publish', {}),
    checkCatalog: () => post<{ differences: Array<{ product: string; period: string; currency: string; expectedMinor: number; foundMinor: number | null; message: string | null }> }>('/api/admin/catalog/check', {}),
    accounts: (page = 1) => req<Paged & { pending: Array<{ id: string; email: string; created_at: string; email_confirmed: boolean }> }>(`/api/admin/accounts?page=${page}`),
    approve: (id: string) => post<{ ok: boolean }>(`/api/admin/accounts/${encodeURIComponent(id)}/approve`, {}),
    refuse: (id: string) => post<{ ok: boolean }>(`/api/admin/accounts/${encodeURIComponent(id)}/refuse`, {}),
  },
  /** A person's requests for help, sealed on this device (`crypto/support.ts`); the server carries the bytes (SECURITY.md M-58). */
  support: {
    key: () => req<{ key: { id: string; public_key: string } | null }>('/api/support/key'),
    /** Says which share holds the records opened to the one who asked, and until when (T-174); `end` takes it away. */
    access: (id: string, link: string, until: string, by: string | null, ask: number) => post<{ ok: boolean }>(`/api/support/requests/${encodeURIComponent(id)}/access`, { link, until, by, ask }),
    endAccess: (id: string) => del<{ ok: boolean }>(`/api/support/requests/${encodeURIComponent(id)}/access`),
    /** Whether someone who answers is within their hours now, and if not when the next one starts. */
    hours: () => req<{ now: boolean; next: string | null }>('/api/support/hours'),
    requests: () => req<{ requests: SupportRequestRow[] }>('/api/support/requests'),
    open: (r: { id: string; key_id: string; wrapped_user: string; wrapped_support: string; context: string; body: string }) => post<{ ok: boolean; opened_at: string }>('/api/support/requests', r),
    write: (id: string, kind: SupportKind, body: string) => post<{ seq: number; at: string }>(`/api/support/requests/${encodeURIComponent(id)}/messages`, { kind, body }),
    seen: (id: string) => post<{ ok: boolean }>(`/api/support/requests/${encodeURIComponent(id)}/seen`, {}),
    remove: (id: string) => del<{ ok: boolean }>(`/api/support/requests/${encodeURIComponent(id)}`),
  },
  /** The desk's model on this device (core's `chat/desk.ts`, the relay's `desk` task): a drafted reply, or an answer to the answerer's question. Nothing is kept or sent. */
  deskAssist: (body: { mode: 'draft' | 'ask' | 'translate'; person_language: string | null; answerer_language: string; conversation: Array<{ from: 'person' | 'support'; text: string; at: string }>; account: string[]; context: string[]; question?: string; draft?: string; text?: string; to?: string; names?: string }) =>
    post<{ answer: string | null; draft: string | null; read?: boolean; from?: string }>('/api/desk-assist', body),
  /** The desk: the requests and one person's whole thread, opened with the support key on this device. */
  desk: {
    requests: (state: 'waiting' | 'answered' | 'closed', page = 1) => req<Paged & { requests: DeskRequestRow[]; counts: { waiting: number; answered: number; oldest_waiting_at: string | null } }>(`/api/desk/requests?state=${state}&page=${page}`),
    person: (userId: string) => req<{ person: { id: string; email: string; name: string | null; language: string | null; time_zone: string | null }; requests: DeskThreadRequest[] }>(`/api/desk/people/${encodeURIComponent(userId)}`),
    write: (id: string, kind: SupportKind, body: string) => post<{ seq: number }>(`/api/desk/requests/${encodeURIComponent(id)}/messages`, { kind, body }),
    close: (id: string) => post<{ ok: boolean }>(`/api/desk/requests/${encodeURIComponent(id)}/close`, {}),
    reopen: (id: string) => post<{ ok: boolean }>(`/api/desk/requests/${encodeURIComponent(id)}/reopen`, {}),
    key: () => req<DeskKeyView>('/api/desk/key'),
    makeKey: (k: { id: string; public_key: string; sealed: string; replacing: string | null }) => post<{ ok: boolean }>('/api/desk/key', k),
    receiver: (userId: string) => req<{ public_key: string }>(`/api/desk/key/receiver/${encodeURIComponent(userId)}`),
    give: (userId: string, keyId: string, boxed: string) => post<{ ok: boolean }>('/api/desk/key/holders', { user_id: userId, key_id: keyId, boxed }),
    keep: (keyId: string, sealed: string) => post<{ ok: boolean }>('/api/desk/key/sealed', { key_id: keyId, sealed }),
  },
  /** Letting a new device in from one that is signed in (SECURITY.md M-41). The code never goes to the server. */
  enrol: {
    /** The signed-in device: a new one-time code, with its sealed key left at the server. */
    offer: async (): Promise<{ code: string; expiresAt: string }> => {
      const session = vaultState.session();
      if (!session) throw new ApiError('Open your records first.', 0);
      const made = await makeOffer(session.unlocked);
      const done = await post<{ expires_at: string }>('/api/enrol/offer', { id: made.id, wrapped: made.wrapped });
      return { code: made.code, expiresAt: done.expires_at };
    },
    current: () => req<{ offer: EnrolmentOffer | null }>('/api/enrol/offer'),
    decide: (approve: boolean) => post<{ ok: boolean }>('/api/enrol/decision', { approve }),
    cancel: () => del<{ ok: boolean }>('/api/enrol/offer'),
    /**
     * The new device: says it holds the code, waits for the owner to approve it on the other device, and is signed in. Returns what opens
     * the records, the way a passkey sign-in does. Throws `ApiError` with code `bad_code`, `refused` or `expired`.
     */
    join: async (typed: string, signal?: AbortSignal): Promise<{ email: string; unlock: PasskeyUnlock }> => {
      const read = await readEnrolmentCode(typed);
      if (!read.ok) throw new ApiError(read.reason === 'check' ? 'A character of the code is wrong.' : read.reason === 'length' ? 'The code has 18 characters.' : 'The code has a character it cannot have.', 0, 'bad_code');
      const { id, key } = await fromCode(read.code);
      const { token } = await post<{ token: string }>('/api/enrol/request', { id }).catch(err => {
        throw err instanceof ApiError && err.status === 404 ? new ApiError('This code is not valid, or it has expired.', 404, 'expired') : err;
      });
      // The owner has ten minutes from making the code; polled every two seconds, which the server's limit allows for.
      for (let waited = 0; waited < 11 * 60 * 1000; waited += 2000) {
        const got = await post<{ ok?: boolean; waiting?: boolean; email?: string; credential_id?: string; wrapped_key?: string }>('/api/enrol/claim', { id, token }).catch(err => {
          if (err instanceof ApiError && err.code === 'refused') throw new ApiError('The other device did not allow this one.', 403, 'refused');
          if (err instanceof ApiError && err.status === 404) throw new ApiError('This code has expired.', 404, 'expired');
          throw err;
        });
        if (got.ok && got.email && got.credential_id && got.wrapped_key) return { email: got.email, unlock: { prf: key, credentialId: got.credential_id, wrapped: got.wrapped_key } };
        await sleep(2000, signal);
      }
      throw new ApiError('This code has expired.', 404, 'expired');
    },
  },
  trends: {
    names: () => req<TrendName[]>('/api/measurements'),
    /** Two rows that may be one test, asked about on the list; answered with `merge` or `matches.decide`. */
    questions: () => req<{ questions: Array<{ id: string; a: string; b: string }>; apart?: Array<[string, string]> }>('/api/measurements/questions'),
    /** `from`'s values are counted as `into`, and later documents that use `from` are filed there too. */
    merge: (from: string, into: string) => post<{ ok: boolean; canonical: string }>('/api/measurements/merge', { from, into }),
    /** Takes a join back: the values that came from `part` are their own test again. */
    separate: (name: string, part: string) => post<{ moved: number; canonical: string }>('/api/measurements/separate', { name, part }),
    series: (canonical: string) => req<TrendSeries>(`/api/measurements/series?name=${encodeURIComponent(canonical)}`),
    rename: (from: string, to: string) => post<{ result: 'ok' | 'merged'; canonical: string }>('/api/measurements/rename', { from, to }),
    remove: (canonical: string) => del<{ removed: number }>(`/api/measurements?name=${encodeURIComponent(canonical)}`),
  },


  doctors: {
    list: () => req<DoctorEntry[]>('/api/doctors'),
    /** Pairs of entries that are probably one person; `keep` is the fuller name. The owner confirms. */
    duplicates: () => req<Array<{ keep: DoctorSummary; other: DoctorSummary }>>('/api/doctors/duplicates'),
    get: (id: string) => req<DoctorDetail>(`/api/doctors/${id}`),
    update: (id: string, change: { name?: string; specialty?: string | null; clinic?: string | null; license_code?: string | null }) =>
      patch<{ ok: boolean }>(`/api/doctors/${id}`, change),
    /** `from` is folded into `id` and removed. */
    merge: (id: string, from: string) => post<{ ok: boolean }>(`/api/doctors/${id}/merge`, { from }),
    /** `evenIfNamed`: "Not a doctor", taken off the documents that name it too. */
    remove: async (id: string, evenIfNamed = false) => {
      const res = await appFetch(`/api/doctors/${id}${evenIfNamed ? '?named=1' : ''}`, { method: 'DELETE' });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({ error: res.statusText }))) as { error?: string };
        throw new ApiError(err.error ?? res.statusText, res.status);
      }
    },
  },

  documentTypes: () => req<DocumentTypeGuide[]>('/api/document-types'),

  auth: {
    /** Either signed in, or the password was right and a second factor is still needed. */
    login: async (email: string, password: string) => {
      // The password never leaves the device: what is sent in its place is derived from it (docs/crypto-design.md).
      const { credential, masterKey, kdf } = await prepareSignIn(email, password, undefined, deriveKey);
      vaultState.setEmail(email);
      try {
        const result = await req<{ ok?: boolean; email?: string; second_factor_required?: boolean; method?: 'authenticator' | 'email' }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password: credential }),
        });
        vaultState.stashMaster(masterKey);
        // The server accepted what was derived: this address has a vault at this cost, and a later answer is held to that (S-37).
        rememberKdf(email, kdf);
        vaultState.signedInAsTyped(kdf.vault ? null : password);
        return result;
      } catch (err) {
        vaultState.stashMaster(null);
        throw err;
      }
    },
    secondFactor: (code: string) =>
      post<{ ok: boolean; email: string }>('/api/auth/login/second-factor', { code }),
    /** Another mailed code for the sign-in that is waiting for one: the earlier code stops working, and a sign-in gets only a few. */
    resendCode: () => post<{ ok: boolean }>('/api/auth/login/resend-code', {}),
    /** Throws `UnsavedChangesError` (and signs nothing out) while changes are not in the vault; `force` is the person's choice to lose them. */
    logout: async (force = false) => {
      await vaultState.lock(force);
      // The copy of sealed objects kept for faster opening goes with the sign-in (SECURITY.md M-43).
      await clearSealedCache();
      return req('/api/auth/logout', { method: 'POST' });
    },
    me: () => req<{ authenticated: boolean; email: string; second_factor_enabled?: boolean; second_factor?: 'authenticator' | 'email' | null; email_recovery?: boolean; language?: string | null; vault?: boolean; consent_needed?: { health: boolean; terms: boolean } }>('/api/auth/me'),
    options: () => req<AuthOptions>('/api/auth/options'),
    /** Whether an emailed link may recover the account (SECURITY.md S-38). */
    setEmailRecovery: (enabled: boolean) => put<{ ok: boolean; email_recovery: boolean }>('/api/account/email-recovery', { enabled }),
    /** The language the account's mail is written in and its screens start in. */
    setLanguage: (language: string | null) => put<{ ok: boolean; language: string | null }>('/api/account/language', { language }),
    /** The browser's time zone, so a mail says a time on the reader's clock. */
    setTimeZone: (timeZone: string) => put<{ ok: boolean }>('/api/account/time-zone', { time_zone: timeZone }),
    setName: (name: string | null) => put<{ ok: boolean; name: string | null }>('/api/account/name', { name }),
    /** The keys are made on the device; the server gets the derived credential and the sealed keys, never the password. */
    register: (email: string, account: { authValue: string; keys: VaultKeyPayload }, consent: { health_data: boolean; terms: boolean }, ref?: string, language?: string, by?: string) =>
      post<{ ok: boolean; pending?: boolean }>('/api/auth/register', { email, auth_value: account.authValue, keys: account.keys, consent_health_data: consent.health_data, accept_terms: consent.terms, ref, language, by }),
    /** An account without a vault makes one: the new credential replaces the password the server knew. */
    createVault: (account: { authValue: string; keys: VaultKeyPayload }) => put<{ ok: boolean }>('/api/vault/keys', { auth_value: account.authValue, keys: account.keys }),
    rewrap: (change: { authValue?: string; keys: VaultKeyPayload }) => post<{ ok: boolean }>('/api/vault/keys/rewrap', { auth_value: change.authValue, keys: change.keys }),
    /** What a reset link is for: the recovery-wrapped key, to open with the kit. */
    resetKeys: (token: string) =>
      post<{ vault: false; second_factor: boolean; email_recovery: boolean } | { vault: true; second_factor: boolean; email_recovery: boolean; wrapped_by_recovery: string; public_key: string; wrapped_private_key: string; kdf_params: KdfParams }>('/api/auth/reset/keys', { token }),
    /** Passkeys: sign in with the device; manage them from the account page. */
    passkeys: {
      supported: () => typeof window !== 'undefined' && !!window.PublicKeyCredential,
      list: () => req<Array<{ id: string; name: string; backed_up: boolean; created_at: string; last_used_at: string | null; opens_vault: boolean }>>('/api/auth/passkeys'),
      add: async (name: string) => {
        const options = await post<PublicKeyCredentialCreationOptionsJSON>('/api/auth/passkeys/options', {});
        const response = await startRegistration({ optionsJSON: options });
        await post<{ ok: boolean }>('/api/auth/passkeys', { response, name });
        // What the passkey's maker answered, for the account page to say at once: a passkey kept by a password manager often cannot open the records.
        return { saidItOpensRecords: saidItOpensRecords(response) };
      },
      rename: (id: string, name: string) => patch<{ ok: boolean }>(`/api/auth/passkeys/${encodeURIComponent(id)}`, { name }),
      remove: (id: string) => del<{ ok: boolean }>(`/api/auth/passkeys/${encodeURIComponent(id)}`),
      /** `unlock` is there when this passkey opens the vault and the browser gave its PRF output: the records open without the password. */
      signIn: async (): Promise<{ ok: boolean; email: string; unlock: PasskeyUnlock | null }> => {
        const options = await post<PublicKeyCredentialRequestOptionsJSON>('/api/auth/passkey/options', {});
        const { response, prf } = prfSupported() ? await getWithPrf(options) : { response: await startAuthentication({ optionsJSON: options }), prf: null };
        const done = await post<{ ok: boolean; email: string; credential_id: string; wrapped_key: string | null }>('/api/auth/passkey/login', { response });
        return { ok: done.ok, email: done.email, unlock: prf && done.wrapped_key ? { prf, credentialId: done.credential_id, wrapped: done.wrapped_key } : null };
      },
      /** Lets a passkey open the vault: asks it for its PRF output, seals the account key under a key made from it, and sends only that. */
      enableVaultUnlock: async (id: string) => {
        const session = vaultState.session();
        if (!session) throw new ApiError('Open your records first.', 0);
        // A ceremony only to read the PRF output, so the challenge is made here and the answer is not sent anywhere (the server's own
        // challenge would also end this session, as a sign-in does).
        const challenge = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const { prf } = await getWithPrf({ challenge, allowCredentials: [{ id, type: 'public-key' }], userVerification: 'required' });
        if (!prf) throw new ApiError('This passkey cannot open your records on this device.', 0, 'passkey_no_prf');
        return put<{ ok: boolean }>(`/api/auth/passkeys/${encodeURIComponent(id)}/vault-key`, { wrapped_key: await wrapForPasskey(session.unlocked, prf, id) });
      },
      disableVaultUnlock: (id: string) => put<{ ok: boolean }>(`/api/auth/passkeys/${encodeURIComponent(id)}/vault-key`, { wrapped_key: null }),
    },
    /** `waiting` is an address confirmed for an account that is not approved yet: there is no signing in to offer. */
    verify: (token: string) => post<{ ok: boolean; waiting?: boolean }>('/api/auth/verify', { token }),
    // The server's own sentence comes with these answers and is read by no page: each says its own, in the reader's language.
    /** `salt` is the one of the keys this page signed up with, so the link sent again is this sign-up's and not another's for the same address. */
    resendVerification: (email: string, salt?: string) => post<{ ok: boolean }>('/api/auth/resend-verification', { email, salt }),
    forgot: (email: string) => post<{ ok: boolean }>('/api/auth/forgot', { email }),
    /** `code` is a second-factor code, for an account that has one (S-38). `proof` is the signature a reset by the recovery kit carries (`resetProof`); starting over (`erase`) has none to give. */
    resetVault: async (token: string, change: { authValue: string; keys: VaultKeyPayload }, erase = false, code?: string, proof?: string) => {
      const result = await post<{ ok: boolean }>('/api/auth/reset', { token, auth_value: change.authValue, keys: change.keys, erase: erase || undefined, code: code || undefined, proof });
      // Starting over erased the records: what this browser still holds of them (the open core, the sealed copy) goes too, or the next sign-in shows them.
      if (erase) await forgetThisDevice();
      return result;
    },
    /** A new password: the same keys sealed under a new master key, here, so the records stay readable. */
    changePassword: async (current: string, next: string) => {
      const session = await vaultState.unlock(current);
      await api.auth.reauth(current);
      const problem = checkPasswordPolicy(next, { email: vaultState.email() });
      if (problem) throw new ApiError(problem === 'short' ? 'The password must be at least 12 characters.' : problem === 'long' ? 'The password is too long.' : 'That password is too easy to guess: use a longer phrase that is not a common word, a pattern or part of your address.', 400);
      const change = await rewrapForPassword(session.unlocked, session.keys, next);
      const done = await api.auth.rewrap({ authValue: change.authValue, keys: change.keys });
      session.keys = change.keys;
      return done;
    },
    /** Whether the password was typed recently enough for the actions that ask for it again. */
    reauthStatus: () => req<{ fresh: boolean }>('/api/auth/reauth'),
    /** The same with the value already derived from the password the records were just opened with. */
    reauthWith: (value: string) => post<{ ok: boolean }>('/api/auth/reauth', { password: value }),
    reauth: async (password: string, code?: string) => {
      const credential = await credentialFor(password);
      return post<{ ok: boolean }>('/api/auth/reauth', code ? { password: credential, code } : { password: credential });
    },
    sessions: {
      list: () => req<Array<{ id: string; created_at: string; last_seen_at: string; user_agent: string; address: string; current: boolean }>>('/api/auth/sessions'),
      end: (id: string) => req<{ ok: boolean }>(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      endOthers: () => post<{ ok: boolean; ended: number }>('/api/auth/sessions/end-others', {}),
    },
    totp: {
      status: () => req<{ enabled: boolean; recovery_codes_left: number }>('/api/auth/totp'),
      setup: async (password: string) =>
        post<{ secret: string; otpauth_uri: string }>('/api/auth/totp/setup', { password: await credentialFor(password) }),
      enable: (code: string) => post<{ ok: boolean; recovery_codes: string[] }>('/api/auth/totp/enable', { code }),
      disable: async (password: string, code: string) => post<{ ok: boolean }>('/api/auth/totp/disable', { password: await credentialFor(password), code }),
      newRecoveryCodes: async (password: string, code: string) =>
        post<{ ok: boolean; recovery_codes: string[] }>('/api/auth/totp/recovery-codes', { password: await credentialFor(password), code }),
    },
    /** A code sent to the address as the second step, for an account with no authenticator app (SECURITY.md S-20). */
    emailSecondFactor: {
      status: () => req<{ enabled: boolean; required: boolean; available: boolean }>('/api/auth/email-2fa'),
      start: async (password: string) => post<{ ok: boolean }>('/api/auth/email-2fa/start', { password: await credentialFor(password) }),
      enable: (code: string) => post<{ ok: boolean }>('/api/auth/email-2fa/enable', { code }),
      disable: async (password: string) => post<{ ok: boolean }>('/api/auth/email-2fa/disable', { password: await credentialFor(password) }),
    },
  },

  chat: {
    status: () => req<{ enabled: boolean }>('/api/chat/status'),
    /**
     * In a conversation, or in a new one when `conversationId` is null; the server keeps both sides, once it has an answer.
     * The reply arrives as lines (steps, pieces of the answer, then the whole reply), so the page can show it as it is written.
     * Refusals before the first byte are ordinary errors; a failure after it comes as an `error` line.
     */
    ask: (question: string, conversationId: string | null, screen: Record<string, unknown> | undefined, handlers: ChatStreamHandlers, signal?: AbortSignal, language?: string): Promise<ChatReply> =>
      readReplyStream<ChatReply>('/api/chat', { question, conversation_id: conversationId ?? undefined, screen, language, stream: true }, handlers, signal),
    conversations: () => req<ConversationSummary[]>('/api/chat/conversations'),
    conversation: (id: string) => req<ConversationSummary & { messages: StoredMessage[] }>(`/api/chat/conversations/${id}`),
    unread: () => req<{ count: number }>('/api/chat/unread'),
    /** Attach files: the ordinary upload, tied to a conversation (a new one if none is named), which then hears what happens to them. */
    attach: async (files: File[], conversationId: string | null, scan?: { originals: File[] }): Promise<{ conversation: { id: string; title: string }; files: AttachedFile[] }> => {
      const form = new FormData();
      // The conversation goes first: the server reads it before the first file arrives.
      if (conversationId) form.append('conversation_id', conversationId);
      for (const file of files) form.append('files', file, file.name);
      // A scanned document: the files are its pages, and the photos as taken follow as `originals`.
      for (const file of scan?.originals ?? []) form.append('originals', file, file.name);
      const res = await appFetch(scan ? '/api/chat/attachments?photos=1' : '/api/chat/attachments', { method: 'POST', body: form });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({ error: res.statusText }))) as { error?: string; code?: string };
        throw new ApiError(err.error ?? res.statusText, res.status, err.code);
      }
      return res.json();
    },
    markRead: (id: string) => post<{ ok: boolean }>(`/api/chat/conversations/${id}/read`, undefined),
    /** A question about Spine itself, answered with the fixed text (no model), in the conversation named or in Getting started. */
    help: (topic: string, conversationId: string | null) =>
      post<{ conversation: { id: string; title: string; origin: ConversationSummary['origin'] } }>('/api/chat/help', { topic, conversation_id: conversationId }),
    deleteConversation: (id: string) => del<{ ok: boolean }>(`/api/chat/conversations/${id}`),
    deleteAllConversations: () => del<{ removed: number }>('/api/chat/conversations'),
    /**
     * Confirm: sends one request a proposal carries. Only the shapes the chat prepares are run, whatever a reply says, so a
     * proposal can reach nothing but the routes it is meant to.
     */
    run: <T = unknown>(call: ProposedCall) => {
      const allowed =
        (call.method === 'PATCH' && /^\/api\/documents\/[\w-]{1,64}$/.test(call.path)) ||
        (call.method === 'POST' && (call.path === '/api/document-links' || call.path === '/api/document-links/state')) ||
        (call.method === 'POST' && /^\/api\/source-files\/[\w-]{1,64}\/(grouping\/confirm|ai-reading|regroup\/analyze|extract)$/.test(call.path)) ||
        (call.method === 'POST' && /^\/api\/pages\/[\w-]{1,64}\/(move|rotate)$/.test(call.path)) ||
        (call.method === 'PATCH' && /^\/api\/pages\/[\w-]{1,64}$/.test(call.path)) ||
        (call.method === 'POST' && /^\/api\/doctors\/[\w-]{1,64}\/merge$/.test(call.path)) ||
        (call.method === 'PATCH' && /^\/api\/doctors\/[\w-]{1,64}$/.test(call.path)) ||
        (call.method === 'POST' && (call.path === '/api/measurements/merge' || call.path === '/api/measurements/rename')) ||
        (call.method === 'DELETE' && /^\/api\/share-links\/[\w-]{1,64}$/.test(call.path)) ||
        (call.method === 'PATCH' && /^\/api\/share-links\/[\w-]{1,64}$/.test(call.path)) ||
        (call.method === 'POST' && /^\/api\/tags\/\d{1,12}\/merge$/.test(call.path)) ||
        (call.method === 'PATCH' && /^\/api\/tags\/\d{1,12}$/.test(call.path)) ||
        (call.method === 'POST' && call.path === '/api/providers/rename');
      if (!allowed) return Promise.reject(new ApiError('not a change the chat can make', 400));
      return req<T>(call.path, { method: call.method, ...(call.body !== undefined ? { body: JSON.stringify(call.body) } : {}) });
    },
  },

  documents: {
    /** Documents that share a test or a doctor with this one, or read like it, and why. */
    /** Titles and summaries in a language for some of the owner's documents; `pending` while the rest are being translated (`warm: false` asks for what is kept and starts nothing). */
    titles: (ids: string[], lang: string, warm = true) => req<{ titles: Record<string, string | null>; summaries?: Record<string, string>; pending: boolean; stopped?: TranslationStop }>(`/api/translations/titles?lang=${lang}&ids=${ids.map(encodeURIComponent).join(',')}${warm ? '' : '&warm=0'}`),
    /** Specialties and test names in a language, as kept; `pending` while the rest are being translated. */
    terms: (lang: string) => req<{ specialties: Record<string, string>; tests: Record<string, string>; tags: Record<string, string>; episodes: Record<string, string>; reminders?: Record<string, string>; pending: boolean }>(`/api/translations/terms?lang=${lang}`),
    related: (id: string, lang?: string) => req<{ related: RelatedDocument[]; translation_pending?: boolean; meaning: { enabled: boolean; ready: boolean } }>(`/api/documents/${id}/related${lang ? `?lang=${lang}` : ''}`),
    /** The documents around this one: what asked for it, what it asked for, what follows it up. */
    chain: (id: string) => req<Chain>(`/api/documents/${id}/chain`),
    /** Looks for links again, in the background. */
    refreshChain: (id: string) => post<{ ok: boolean }>(`/api/documents/${id}/chain/refresh`, {}),
    /** The owner adds a link; `from` is the earlier document. */
    addLink: (from: string, to: string, kind: LinkKind) => post<{ ok: boolean }>('/api/document-links', { from, to, kind }),
    decideLink: (from: string, to: string, kind: LinkKind, state: 'confirmed' | 'dismissed') => post<{ ok: boolean }>('/api/document-links/state', { from, to, kind, state }),
    /** Search by words and by meaning together. */
    hybrid: (q: string, lang?: string) => req<Array<Document & { via: Array<'words' | 'meaning'> }>>(`/api/search/hybrid?q=${encodeURIComponent(q)}${lang ? `&lang=${lang}` : ''}`),
    /** The document in a language, translated on demand and kept. */
    translation: (id: string, lang: string, part: 'head' | 'full' = 'full') => req<TranslatedDocument>(`/api/documents/${id}/translation?lang=${lang}&part=${part}`),
    /** The translation if one is kept, else null: never asks a model, so the page can look before it shows that it is waiting. */
    translationKept: async (id: string, lang: string): Promise<TranslatedDocument | null> => {
      const res = await appFetch(`/api/documents/${id}/translation?lang=${lang}&cached=1`);
      if (res.status === 204) return null;
      if (!res.ok) throw new ApiError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? res.statusText, res.status);
      return res.json() as Promise<TranslatedDocument>;
    },
    list: (params?: Record<string, string>) => {
      const qs = params ? '?' + new URLSearchParams(params).toString() : '';
      return req<Document[]>(`/api/documents${qs}`);
    },
    get: (id: string) => req<Document>(`/api/documents/${id}`),
    /** Extract the details again from the page text already read. No image is sent. */
    /**
     * Every match, not just the first page: the server returns 50 by default and at most
     * 500, so this pages through in chunks until a short one. Without it a page showing an
     * archive would silently stop at the first 50 documents.
     */
    listAll: async (params: Record<string, string> = {}): Promise<Document[]> => {
      const all: Document[] = [];
      const size = 200;
      for (let offset = 0; ; offset += size) {
        const qs = new URLSearchParams({ ...params, limit: String(size), offset: String(offset) }).toString();
        const chunk = await req<Document[]>(`/api/documents?${qs}`);
        all.push(...chunk);
        if (chunk.length < size) return all;
      }
    },
    update: (id: string, body: DocumentEdit) =>
      req(`/api/documents/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    /** Set a whole document aside, or bring it back: every page of it at once. */
    setHidden: (id: string, hidden: boolean) =>
      req<{ hidden: boolean; document_ids: string[] }>(`/api/documents/${id}/hidden`, { method: 'PATCH', body: JSON.stringify({ hidden }) }),
    boundary: (id: string, body: ({ action: 'split'; at_page: number } | { action: 'merge'; with_document_id: string }) & { defer?: boolean }) =>
      req(`/api/documents/${id}/boundary`, { method: 'POST', body: JSON.stringify(body) }),
  },

  matches: {
    /** The questions this upload left: what may be the same as something held, and codes that differ. Live: an answered one is not there. */
    forUpload: (uploadId: string) => req<{ questions: MatchQuestion[] }>(`/api/source-files/${uploadId}/matches`),
    /** "No, they are different" / "keep the directory's code": remembered, so it is not asked again. */
    decide: (id: string, decision: 'different' | 'keep') => post<{ ok: boolean }>('/api/match-decisions', { id, decision }),
  },

  sourceFiles: {
    /** Every upload, newest first, with the documents it became. */
    list: () => req<UploadSummary[]>('/api/source-files'),
    /** The grouping is right: the upload's documents appear in the timeline and are looked at for links. */
    confirmGrouping: (id: string) => post<{ confirmed: boolean; reading?: unknown }>(`/api/source-files/${id}/grouping/confirm`, {}),
    /** What was read from one page, and how. */
    /** Move a page: into a document at a place (before a page of it, or last), or out into a document of its own. */
    movePage: (pageId: string, body: { document_id: string; before_page_id: string | null } | { new_document: true; before_document_id: string | null }) =>
      req<{ moved: boolean; touched: string[]; deleted: string[]; created: string | null }>(`/api/pages/${pageId}/move`, { method: 'POST', body: JSON.stringify(body) }),
    /** Set a page aside, or bring it back. Returns the documents that hold it, which go back to review. */
    setPageHidden: (pageId: string, hidden: boolean) =>
      req<{ hidden: boolean; document_ids: string[] }>(`/api/pages/${pageId}`, { method: 'PATCH', body: JSON.stringify({ hidden }) }),
    /** Turn a page image clockwise. Boxes drawn on it move with it; nothing is read again. */
    rotatePage: (pageId: string, degrees: 90 | 180 | 270) =>
      req<{ rotation: number; image_width: number; image_height: number }>(`/api/pages/${pageId}/rotate`, { method: 'POST', body: JSON.stringify({ degrees }) }),
    pageText: (pageId: string) =>
      req<{ id: string; page_number: number; raw_text: string | null; extraction_source: string | null }>(`/api/pages/${pageId}`),
    /** Read chosen pages with the model, then extract the documents they belong to again. */
    /** `model`: each page image goes to a model. `configured`: read the pages the way an upload does. */
    startAiReading: (id: string, pageIds: string[], strategy: 'model' | 'configured' = 'model', thinking = false) =>
      req<AiReadingJob>(`/api/source-files/${id}/ai-reading`, {
        method: 'POST',
        body: JSON.stringify({ page_ids: pageIds, ...(strategy === 'configured' ? { strategy } : {}), ...(thinking ? { thinking } : {}) }),
      }),
    aiReading: (id: string) => req<AiReadingJob | { status: 'idle' }>(`/api/source-files/${id}/ai-reading`),
    /** One upload's pages and how they are grouped into documents. */
    get: (id: string) => req<UploadLayout>(`/api/source-files/${id}`),
    /** Sorting a mixed upload's pages automatically: start the analysis (nothing changes), see how it is going and the plan it found, and make the groups the owner chose. */
    regroupAnalyze: (id: string) => post<RegroupJobState>(`/api/source-files/${id}/regroup/analyze`, {}),
    regroupState: (id: string) => req<{ job: RegroupJobState | { status: 'idle' }; plan: RegroupPlanView | null; /** The pages are still as they were when it looked. */ current: boolean }>(`/api/source-files/${id}/regroup`),
    /** What it suggested is not wanted: it is not shown again. */
    regroupDismiss: (id: string) => del<{ ok: boolean }>(`/api/source-files/${id}/regroup`),
    /** The page is in front again: work that waits for the model to answer is tried now. */
    retryWaiting: (opts: { plan?: boolean } = {}) => post<{ retried: number }>('/api/source-files/retry-waiting', opts),
    regroupApply: (id: string, groups: string[][]) => post<{ touched: string[] }>(`/api/source-files/${id}/regroup`, { groups }),
    status: (id: string) =>
      req<{ status: string; progress: number; step: string; error?: string; page_count?: number | null; original_filename?: string | null; grouping_confirmed?: boolean; reading?: boolean; reading_progress?: { read: number; documents: number } | null; waiting?: ModelWaiting | null; documents: UploadDocument[] }>(`/api/source-files/${id}/status`),
    capabilities: () =>
      req<{
        /** `connected`: whether any model can be called here; false on a device whose server has no relay. */
        aiReading: { enabled: boolean; provider: string; endpoint: string | null; connected?: boolean };
        /** How an upload is read here: the parser, whether local OCR is on, and whether it can send page images. */
        reading: { mode: 'text' | 'ocr' | 'hybrid' | 'multimodal'; ocr: boolean; images: boolean };
        /** Whether documents can be found by meaning on this server. */
        similarity?: { enabled: boolean };
        /** Which features send content to the model provider on this server. */
        features?: { translation: boolean; chat: boolean; linking: boolean };
      }>('/api/capabilities'),
    /** Extract the details of some of an upload's documents again, from the text already read. */
    extract: (id: string, documentIds: string[]) =>
      req<{ results: Array<{ id: string; reread: 'done' | 'failed' | 'waiting' | 'skipped' | 'deferred' }> }>(`/api/source-files/${id}/extract`, {
        method: 'POST', body: JSON.stringify({ document_ids: documentIds }),
      }),
    /** Delete an upload and everything made from it: documents, pages, the original and its backup copy. */
    remove: (id: string) => req<{ deleted: true }>(`/api/source-files/${id}`, { method: 'DELETE' }),
    /** Have the documents of an upload that could not be read read again; they are read in the background. */
    readAgain: (id: string) => req<{ documents: number; reading: unknown }>(`/api/source-files/${id}/read-again`, { method: 'POST' }),
    /** Run a failed upload again, as it was first read. */
    retry: (id: string) => req<{ id: string; status: string }>(`/api/source-files/${id}/retry`, { method: 'POST' }),
    upload: (files: FileList | File[]) => {
      const form = new FormData();
      for (const f of Array.from(files)) form.append('files', f);
      return appFetch('/api/source-files/upload', { method: 'POST', body: form }).then(r => r.json());
    },
    /** A scan session: the finished pages, in order, and the photos as they were taken, kept beside the document as its originals. */
    uploadScan: (pages: File[], originals: File[]) => {
      const form = new FormData();
      for (const f of pages) form.append('files', f);
      for (const f of originals) form.append('originals', f);
      return appFetch('/api/source-files/upload-photos', { method: 'POST', body: form }).then(r => r.json() as Promise<Array<{ id?: string; reason?: string }>>);
    },
  },

  share: {
    list: () => req<ShareLink[]>('/api/share-links'),
    create: (body: { label?: string; scope: string; scope_value?: unknown; expires_days?: number; expires_hours?: number; include_scans?: boolean; language?: string | null; require_approval?: boolean; allow_chat?: boolean; allow_download?: boolean; overview?: import('spine-core/share-overview').ShareOverview | null }) =>
      req<{ id: string; url: string; expires_at: string; approval_mail: boolean | null }>('/api/share-links', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    /** The documents a scope picks, as a link of that scope would share them, with nothing made (the file export takes exactly these). */
    scopeDocuments: (scope: string, scopeValue: unknown) => req<Array<{ id: string; title: string | null; doc_date: string | null; provider: string | null; doc_type: string | null; ai_summary: string | null; language: string | null; page_start: number; page_end: number }>>('/api/share-links/scope-documents', { method: 'POST', body: JSON.stringify({ scope, scope_value: scopeValue }) }),
    revoke: (id: string) => req(`/api/share-links/${id}`, { method: 'DELETE' }),
    detail: (id: string) => req<ShareLinkDetail>(`/api/share-links/${id}`),
    /** A live link's address, made again on the device from the key it keeps, with whose records and the note, for its paper. */
    /** "Try again" on a link some of whose documents could not be translated. */
    prepare: (id: string) => req<{ started: true }>(`/api/share-links/${id}/prepare`, { method: 'POST' }),
    address: (id: string) => req<{ url: string; by: string | null; note: string | null }>(`/api/share-links/${id}/address`),
    change: (id: string, change: ShareLinkChange) => req<{ ok: true }>(`/api/share-links/${id}`, { method: 'PATCH', body: JSON.stringify(change) }),
    requests: () => req<ShareRequest[]>('/api/share-requests'),
    request: (id: string) => req<ShareRequest>(`/api/share-requests/${id}`),
    decide: (id: string, decision: 'approve' | 'deny') =>
      req<{ ok: true; status: 'approved' | 'denied' }>(`/api/share-requests/${id}/decision`, { method: 'POST', body: JSON.stringify({ decision }) }),
  },

  publicShare: {
    documents: (shareId: string, lang?: string) => req<SharedListDocument[]>(`/api/share/${shareId}/documents${lang ? `?lang=${lang}` : ''}`),
    document: (shareId: string, id: string) => req<SharedDocument>(`/api/share/${shareId}/documents/${id}`),
    /** The tags and episode titles of what the link shares, in the reader's language, as kept; `pending` says to ask again. */
    terms: (shareId: string, lang: string) => req<{ specialties?: Record<string, string>; tags: Record<string, string>; episodes: Record<string, string>; tests: Record<string, string>; overview?: Record<string, string>; pending: boolean }>(`/api/share/${shareId}/terms?lang=${lang}`),
    translation: (shareId: string, id: string, lang: string, part: 'head' | 'full' = 'full') => req<TranslatedDocument>(`/api/share/${shareId}/documents/${id}/translation?lang=${lang}&part=${part}`),
    /** The language the owner started the page in, the ones it can offer, and whether translating is on. */
    /** The documents the owner linked to this one and those that read alike, each only if the link shares it too. */
    connections: (shareId: string, id: string) => req<SharedConnections>(`/api/share/${shareId}/documents/${id}/connections`),
    /** Values over time, from the shared documents only. */
    trends: (shareId: string) => req<TrendName[]>(`/api/share/${shareId}/trends`),
    trendSeries: (shareId: string, canonical: string) => req<TrendSeries>(`/api/share/${shareId}/trends/series?name=${encodeURIComponent(canonical)}`),
    meta: (shareId: string) => req<{ language: string | null; languages: string[]; translation: boolean; chat: boolean; landing_url: string | null; overview: import('spine-core/share-overview').ShareOverview | null; created_at: string | null; expires_at: string | null; download?: boolean }>(`/api/share/${shareId}/meta`),
    /** A recipient's question. `history` is the earlier turns of this page: nothing is stored on the server. */
    chat: (shareId: string, body: { question: string; history: Array<{ role: 'user' | 'assistant'; content: string }>; document_id?: string }, handlers: ChatStreamHandlers, signal?: AbortSignal) =>
      readReplyStream<{ answer: string | null; sources: ChatSource[]; documents: number }>(`/api/share/${shareId}/chat`, { ...body, stream: true }, handlers, signal),
  },

  tags: {
    list: () => req<Array<{ id: number; name: string; document_count: number }>>('/api/tags'),
    /** A name another tag has makes the two one (`merged`). */
    rename: (id: number, name: string) => patch<{ result: 'ok' | 'merged' }>(`/api/tags/${id}`, { name }),
    remove: (id: number) => del<{ removed: boolean }>(`/api/tags/${id}`),
  },

  /** A legal text (the privacy notice, the terms, what Spine is for), public. */
  legal: (doc: 'privacy' | 'terms' | 'purpose' | 'refunds') => req<{ doc: string; version: string; markdown: string }>(`/api/legal/${doc}`),

  account: {
    /** Agree to the use of health data and the terms, given apart. */
    consent: (healthData: boolean, terms: boolean) => post<{ ok: boolean }>('/api/account/consent', { health_data: healthData, terms }),
    /** Delete the account and everything in it. Asks for the password again if it has not been typed lately. */
    remove: async (confirm: string) => {
      const result = await post<{ deleted: boolean }>('/api/account/delete', { confirm });
      await forgetThisDevice();
      return result;
    },
    /**
     * Start over: every record, file and share goes, the account stays as it is, with its password and recovery kit (the vault's keys are kept, so the
     * same password opens the emptied vault). Every device is signed out, this one too.
     */
    wipe: async (confirm: string) => {
      const result = await post<{ wiped: boolean }>('/api/account/wipe', { confirm });
      await forgetThisDevice();
      return result;
    },
  },

  /** What has been shown to help the person start, and how far they have got. */
  guide: {
    state: () => req<GuideState>('/api/guide'),
    shown: (key: GuideKey) => post<{ ok: boolean }>(`/api/guide/${key}/shown`, undefined),
    done: (key: GuideKey) => post<{ ok: boolean }>(`/api/guide/${key}/done`, undefined),
  },

  /** Sample records to explore before uploading anything real. */
  demo: {
    state: () => req<{ loaded: boolean; processing: boolean }>('/api/demo'),
    load: (language: DemoLanguage) => post<{ loaded: boolean; processing: boolean }>('/api/demo', { language }),
    remove: () => del<{ removed: boolean }>('/api/demo'),
  },

  reminders: {
    list: () => req<{ reminders: Reminder[]; max: number }>('/api/reminders'),
    update: (id: string, change: { status?: Reminder['status']; text?: string; due_on?: string }) => put<Reminder>(`/api/reminders/${encodeURIComponent(id)}`, change),
    remove: (id: string) => del<{ ok: boolean }>(`/api/reminders/${encodeURIComponent(id)}`),
  },

  episodes: {
    /** Looks at every document for links once more, then for episodes; asks again with `searching` until it is over. */
    search: () => post<{ searching: boolean; documents: number; proposed?: number }>('/api/episodes/search', {}),
    searching: () => req<{ searching: boolean }>('/api/episodes/search'),
    /** Proposed and confirmed by default; `all` includes the ones the owner said are not episodes. */
    list: (state?: 'proposed' | 'confirmed' | 'dismissed' | 'all') => req<Episode[]>(`/api/episodes${state ? `?state=${state}` : ''}`),
    create: (title: string, documentIds: string[]) => post<Episode>('/api/episodes', { title, document_ids: documentIds }),
    update: (id: string, change: { title?: string; document_ids?: string[] }) => patch<Episode>(`/api/episodes/${id}`, change),
    setState: (id: string, state: 'confirmed' | 'dismissed') => post<{ ok: boolean }>(`/api/episodes/${id}/state`, { state }),
    remove: (id: string) => del<{ ok: boolean }>(`/api/episodes/${id}`),
    /** Look again at what could be grouped. */
    propose: () => post<{ proposed: number }>('/api/episodes/propose', {}),
  },

  providers: {
    list: () => req<Array<{ name: string; document_count: number }>>('/api/providers'),
    /** `to` null clears it. */
    rename: (from: string, to: string | null) => post<{ changed: number }>('/api/providers/rename', { from, to }),
  },
};
