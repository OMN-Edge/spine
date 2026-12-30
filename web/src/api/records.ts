/** The records: documents, uploads and their pages, results over time, doctors, tags, episodes, reminders, the emergency card, the guide and the sample. */
import { appFetch } from '../core/client';
import type { ClinicRecord } from 'spine-core/clinic-record';
import { apiError, path, req, post, put, patch, del } from './http';
import type { TranslationStop, Document, ModelWaiting, Episode, TrendName, TrendSeries, DoctorEntry, DoctorSummary, DoctorDetail, DocumentTypeGuide, UploadDocument, UploadSummary, RegroupJobState, RegroupPlanView, UploadLayout, DocumentEdit, AiReadingJob, RelatedDocument, LinkKind, Chain, MatchQuestion, GuideKey, GuideState, ImportReport, TranslatedDocument, Reminder, EmergencyView, DemoLanguage } from './types';

export const demoLanguageOf = (lang: string): DemoLanguage => (lang === 'ro' || lang === 'fr' || lang === 'de' ? lang : 'en');

/** A file kept and not read, such as a scan a clinic sent with a visit (the core's `routes/kept-files.ts`). */
export interface KeptFileView {
  id: string;
  name: string;
  type: string;
  size: number;
  pieces: number;
  sent_by: string | null;
  sent_at: string;
  state: 'offered' | 'saving' | 'ready';
  /** What taking it in needs from the visit that offered it (`study-take.ts`); null once it is ready. */
  offer: { inbox: string; study: string; key: string; hash: string; chunks: number; sealed: number; delivery?: string } | null;
  /** A file taken in whose taking Spine has not been told (the call failed): told again at the next look. */
  untold?: { inbox: string; study: string; delivery?: string } | null;
  created_at: string;
  /** Its entry among the documents; null for a file kept before entries were made, until `makeMissingEntries` has one made. */
  source_file_id?: string | null;
}

export const recordsApi = {
  keptFiles: {
    list: () => req<{ files: KeptFileView[] }>('/api/kept-files'),
    /** Records a study a visit offered: kept with what taking it in needs, waiting for the person to take it in or decline it. */
    /** Spine has been told a file was taken in: the row forgets it. */
    told: (id: string) => post<{ ok: boolean }>(path`/api/kept-files/${id}/told`, {}),
    offer: (body: { id: string; name: string; type: string; size: number; sent_by: string; sent_at: string; offer: NonNullable<KeptFileView['offer']>; record?: ClinicRecord }) => post<{ file: KeptFileView; held: number[] }>('/api/kept-files', body),
    /** The entry among the documents of a file kept before each had one. */
    entry: (id: string, record: ClinicRecord) => post<{ file: KeptFileView }>(path`/api/kept-files/${id}/entry`, { record }),
    /** The person took it in: it is saved from now on; says which pieces are in the vault already. */
    accept: (id: string) => post<{ file: KeptFileView }>(path`/api/kept-files/${id}/accept`, undefined).then(async r => ({ file: r.file, held: await recordsApi.keptFiles.held(id) })),
    held: (id: string) => req<{ held: number[] }>(path`/api/kept-files/${id}`).then(r => r.held),
    /** One piece, as a file part: the core writes it as it arrives and saves it to the vault before it answers. */
    piece: async (id: string, n: number, bytes: Uint8Array) => {
      const form = new FormData();
      form.append('piece', new Blob([bytes as BlobPart]), 'piece');
      const res = await appFetch(path`/api/kept-files/${id}/pieces/${n}`, { method: 'POST', body: form });
      if (!res.ok) throw await apiError(res);
    },
    finish: (id: string) => post<{ file: KeptFileView }>(path`/api/kept-files/${id}/finish`, undefined),
    /** One piece back, whole (at most 16 MiB). */
    readPiece: async (id: string, n: number): Promise<Uint8Array> => {
      const res = await appFetch(path`/api/kept-files/${id}/pieces/${n}`);
      if (!res.ok) throw await apiError(res);
      return new Uint8Array(await res.arrayBuffer());
    },
    remove: (id: string) => del<{ ok: boolean }>(path`/api/kept-files/${id}`),
  },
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
  trends: {
    names: () => req<TrendName[]>('/api/measurements'),
    /** Two rows that may be one test, asked about on the list; answered with `merge` or `matches.decide`. */
    questions: () => req<{ questions: Array<{ id: string; a: string; b: string }>; apart?: Array<[string, string]> }>('/api/measurements/questions'),
    /** `from`'s values are counted as `into`, and later documents that use `from` are filed there too. */
    merge: (from: string, into: string) => post<{ ok: boolean; canonical: string }>('/api/measurements/merge', { from, into }),
    /** Takes a join back: the values that came from `part` are their own test again. */
    separate: (name: string, part: string) => post<{ moved: number; canonical: string }>('/api/measurements/separate', { name, part }),
    /** Kept off the list of trends, with what later documents add to it, or put back. */
    hide: (name: string, hidden: boolean) => post<{ ok: boolean }>('/api/measurements/hide', { name, hidden }),
    series: (canonical: string) => req<TrendSeries>(path`/api/measurements/series?name=${canonical}`),
    rename: (from: string, to: string) => post<{ result: 'ok' | 'merged'; canonical: string }>('/api/measurements/rename', { from, to }),
    remove: (canonical: string) => del<{ removed: number }>(path`/api/measurements?name=${canonical}`),
  },

  doctors: {
    list: () => req<DoctorEntry[]>('/api/doctors'),
    /** Pairs of entries that are probably one person; `keep` is the fuller name. The owner confirms. */
    duplicates: () => req<Array<{ keep: DoctorSummary; other: DoctorSummary }>>('/api/doctors/duplicates'),
    get: (id: string) => req<DoctorDetail>(path`/api/doctors/${id}`),
    update: (id: string, change: { name?: string; specialty?: string | null; clinic?: string | null; license_code?: string | null }) =>
      patch<{ ok: boolean }>(path`/api/doctors/${id}`, change),
    /** `from` is folded into `id` and removed. */
    merge: (id: string, from: string) => post<{ ok: boolean }>(path`/api/doctors/${id}/merge`, { from }),
    /** `evenIfNamed`: "Not a doctor", taken off the documents that name it too. */
    remove: async (id: string, evenIfNamed = false) => {
      const res = await appFetch(path`/api/doctors/${id}` + (evenIfNamed ? '?named=1' : ''), { method: 'DELETE' });
      if (!res.ok) throw await apiError(res);
    },
  },

  documentTypes: () => req<DocumentTypeGuide[]>('/api/document-types'),

  documents: {
    /** Titles and summaries in a language for some of the owner's documents; `pending` while the rest are being translated (`warm: false` asks for what is kept and starts nothing). */
    titles: (ids: string[], lang: string, warm = true) => req<{ titles: Record<string, string | null>; summaries?: Record<string, string>; pending: boolean; stopped?: TranslationStop }>(path`/api/translations/titles?lang=${lang}&ids=${ids.join(',')}` + (warm ? '' : '&warm=0')),
    /** Specialties and test names in a language, as kept; `pending` while the rest are being translated. */
    terms: (lang: string) => req<{ specialties: Record<string, string>; tests: Record<string, string>; tags: Record<string, string>; episodes: Record<string, string>; reminders?: Record<string, string>; pending: boolean }>(path`/api/translations/terms?lang=${lang}`),
    /** Documents that share a test or a doctor with this one, or read like it, and why. */
    related: (id: string, lang?: string) => req<{ related: RelatedDocument[]; translation_pending?: boolean; meaning: { enabled: boolean; ready: boolean } }>(path`/api/documents/${id}/related` + (lang ? path`?lang=${lang}` : '')),
    /** The documents around this one: what asked for it, what it asked for, what follows it up. */
    chain: (id: string) => req<Chain>(path`/api/documents/${id}/chain`),
    /** Looks for links again, in the background. */
    refreshChain: (id: string) => post<{ ok: boolean }>(path`/api/documents/${id}/chain/refresh`, {}),
    /** The owner adds a link; `from` is the earlier document. */
    addLink: (from: string, to: string, kind: LinkKind) => post<{ ok: boolean }>('/api/document-links', { from, to, kind }),
    decideLink: (from: string, to: string, kind: LinkKind, state: 'confirmed' | 'dismissed') => post<{ ok: boolean }>('/api/document-links/state', { from, to, kind, state }),
    /** Search by words and by meaning together. */
    hybrid: (q: string, lang?: string) => req<Array<Document & { via: Array<'words' | 'meaning'> }>>(path`/api/search/hybrid?q=${q}` + (lang ? path`&lang=${lang}` : '')),
    /** The document in a language, translated on demand and kept. */
    translation: (id: string, lang: string, part: 'head' | 'full' = 'full') => req<TranslatedDocument>(path`/api/documents/${id}/translation?lang=${lang}&part=${part}`),
    /** The translation if one is kept, else null: never asks a model, so the page can look before it shows that it is waiting. */
    translationKept: async (id: string, lang: string): Promise<TranslatedDocument | null> => {
      const res = await appFetch(path`/api/documents/${id}/translation?lang=${lang}&cached=1`);
      if (res.status === 204) return null;
      if (!res.ok) throw await apiError(res);
      return res.json() as Promise<TranslatedDocument>;
    },
    list: (params?: Record<string, string>) => {
      const qs = params ? '?' + new URLSearchParams(params).toString() : '';
      return req<Document[]>(`/api/documents${qs}`);
    },
    get: (id: string) => req<Document>(path`/api/documents/${id}`),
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
      req(path`/api/documents/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    /** Set a whole document aside, or bring it back: every page of it at once. */
    setHidden: (id: string, hidden: boolean) =>
      req<{ hidden: boolean; document_ids: string[] }>(path`/api/documents/${id}/hidden`, { method: 'PATCH', body: JSON.stringify({ hidden }) }),
    boundary: (id: string, body: ({ action: 'split'; at_page: number } | { action: 'merge'; with_document_id: string }) & { defer?: boolean }) =>
      req(path`/api/documents/${id}/boundary`, { method: 'POST', body: JSON.stringify(body) }),
  },

  matches: {
    /** The questions this upload left: what may be the same as something held, and codes that differ. Live: an answered one is not there. */
    forUpload: (uploadId: string) => req<{ questions: MatchQuestion[] }>(path`/api/source-files/${uploadId}/matches`),
    /** "No, they are different" / "keep the directory's code": remembered, so it is not asked again. */
    decide: (id: string, decision: 'different' | 'keep') => post<{ ok: boolean }>('/api/match-decisions', { id, decision }),
  },

  sourceFiles: {
    /** Every upload, newest first, with the documents it became. */
    list: () => req<UploadSummary[]>('/api/source-files'),
    /** The grouping is right: the upload's documents appear in the timeline and are looked at for links. */
    confirmGrouping: (id: string) => post<{ confirmed: boolean; reading?: unknown }>(path`/api/source-files/${id}/grouping/confirm`, {}),
    /** Move a page: into a document at a place (before a page of it, or last), or out into a document of its own. */
    movePage: (pageId: string, body: { document_id: string; before_page_id: string | null } | { new_document: true; before_document_id: string | null }) =>
      req<{ moved: boolean; touched: string[]; deleted: string[]; created: string | null }>(path`/api/pages/${pageId}/move`, { method: 'POST', body: JSON.stringify(body) }),
    /** Set a page aside, or bring it back. Returns the documents that hold it, which go back to review. */
    setPageHidden: (pageId: string, hidden: boolean) =>
      req<{ hidden: boolean; document_ids: string[] }>(path`/api/pages/${pageId}`, { method: 'PATCH', body: JSON.stringify({ hidden }) }),
    /** Turn a page image clockwise. Boxes drawn on it move with it; nothing is read again. */
    rotatePage: (pageId: string, degrees: 90 | 180 | 270) =>
      req<{ rotation: number; image_width: number; image_height: number }>(path`/api/pages/${pageId}/rotate`, { method: 'POST', body: JSON.stringify({ degrees }) }),
    /** What was read from one page, and how. */
    pageText: (pageId: string) =>
      req<{ id: string; page_number: number; raw_text: string | null; extraction_source: string | null }>(path`/api/pages/${pageId}`),
    /** Read chosen pages again, then extract the documents they belong to again. `model`: each page image goes to a model. `configured`: read the pages the way an upload does. */
    startAiReading: (id: string, pageIds: string[], strategy: 'model' | 'configured' = 'model', thinking = false) =>
      req<AiReadingJob>(path`/api/source-files/${id}/ai-reading`, {
        method: 'POST',
        body: JSON.stringify({ page_ids: pageIds, ...(strategy === 'configured' ? { strategy } : {}), ...(thinking ? { thinking } : {}) }),
      }),
    aiReading: (id: string) => req<AiReadingJob | { status: 'idle' }>(path`/api/source-files/${id}/ai-reading`),
    /** One upload's pages and how they are grouped into documents. */
    get: (id: string) => req<UploadLayout>(path`/api/source-files/${id}`),
    /** Sorting a mixed upload's pages automatically: start the analysis (nothing changes), see how it is going and the plan it found, and make the groups the owner chose. */
    regroupAnalyze: (id: string) => post<RegroupJobState>(path`/api/source-files/${id}/regroup/analyze`, {}),
    regroupState: (id: string) => req<{ job: RegroupJobState | { status: 'idle' }; plan: RegroupPlanView | null; /** The pages are still as they were when it looked. */ current: boolean }>(path`/api/source-files/${id}/regroup`),
    /** What it suggested is not wanted: it is not shown again. */
    regroupDismiss: (id: string) => del<{ ok: boolean }>(path`/api/source-files/${id}/regroup`),
    /** The page is in front again: work that waits for the model to answer is tried now. */
    retryWaiting: (opts: { plan?: boolean } = {}) => post<{ retried: number }>('/api/source-files/retry-waiting', opts),
    regroupApply: (id: string, groups: string[][]) => post<{ touched: string[] }>(path`/api/source-files/${id}/regroup`, { groups }),
    status: (id: string) =>
      req<{ status: string; progress: number; step: string; error?: string; page_count?: number | null; original_filename?: string | null; grouping_confirmed?: boolean; reading?: boolean; reading_progress?: { read: number; documents: number } | null; waiting?: ModelWaiting | null; restorable?: boolean; documents: UploadDocument[] }>(path`/api/source-files/${id}/status`),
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
      req<{ results: Array<{ id: string; reread: 'done' | 'failed' | 'waiting' | 'skipped' | 'deferred' }> }>(path`/api/source-files/${id}/extract`, {
        method: 'POST', body: JSON.stringify({ document_ids: documentIds }),
      }),
    /** Delete an upload and everything made from it: documents, pages, the original and its backup copy. */
    remove: (id: string) => req<{ deleted: true }>(path`/api/source-files/${id}`, { method: 'DELETE' }),
    /** Have the documents of an upload that could not be read read again; they are read in the background. */
    readAgain: (id: string) => req<{ documents: number; reading: unknown }>(path`/api/source-files/${id}/read-again`, { method: 'POST' }),
    /** Run a failed upload again, as it was first read. */
    retry: (id: string) => req<{ id: string; status: string }>(path`/api/source-files/${id}/retry`, { method: 'POST' }),
    /** `fields` go before the files (the core reads them first): `import_anyway` restores an export of another person's records into the open one, once the person chose to. */
    upload: (files: FileList | File[], fields: Record<string, string> = {}) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      for (const f of Array.from(files)) form.append('files', f);
      return appFetch('/api/source-files/upload', { method: 'POST', body: form }).then(r => r.json());
    },
    /** A file of a visit a clinic sent, with who sent it, and its record where it has one: read from the record (`spine-core/clinic-record`), not by a model. */
    uploadVisit: (file: File, record: unknown, sender: string, version?: { delivery: string; replaces?: string }) => {
      const form = new FormData();
      form.append('sent_by', sender);
      // The visit it came in and the visit it corrects, each '<inbox id>/<delivery id>': the core keeps the first with the file and marks the second as replaced.
      if (version) { form.append('delivery', version.delivery); if (version.replaces) form.append('replaces', version.replaces); }
      if (record) form.append('record', JSON.stringify(record));
      form.append('files', file);
      return appFetch('/api/source-files/upload-visit', { method: 'POST', body: form }).then(r => r.json() as Promise<Array<{ id?: string; reason?: string; why?: string }>>);
    },
    /** A scan session: the finished pages, in order, and the photos as they were taken, kept beside the document as its originals. */
    uploadScan: (pages: File[], originals: File[]) => {
      const form = new FormData();
      for (const f of pages) form.append('files', f);
      for (const f of originals) form.append('originals', f);
      return appFetch('/api/source-files/upload-photos', { method: 'POST', body: form }).then(r => r.json() as Promise<Array<{ id?: string; reason?: string }>>);
    },
  },

  tags: {
    list: () => req<Array<{ id: number; name: string; document_count: number }>>('/api/tags'),
    /** A name another tag has makes the two one (`merged`). */
    rename: (id: number, name: string) => patch<{ result: 'ok' | 'merged' }>(path`/api/tags/${id}`, { name }),
    remove: (id: number) => del<{ removed: boolean }>(path`/api/tags/${id}`),
  },

  /** What has been shown to help the person start, and how far they have got. */
  guide: {
    state: () => req<GuideState>('/api/guide'),
    shown: (key: GuideKey) => post<{ ok: boolean }>(path`/api/guide/${key}/shown`, undefined),
    done: (key: GuideKey) => post<{ ok: boolean }>(path`/api/guide/${key}/done`, undefined),
  },

  /** What became of each zip uploaded, until it is ticked as seen. */
  imports: {
    unseen: () => req<{ reports: ImportReport[] }>('/api/imports'),
    seen: (id: string) => post<{ ok: boolean }>(path`/api/imports/${id}/seen`, undefined),
  },

  /** Sample records to explore before uploading anything real. */
  demo: {
    state: () => req<{ loaded: boolean; processing: boolean }>('/api/demo'),
    load: (language: DemoLanguage) => post<{ loaded: boolean; processing: boolean }>('/api/demo', { language }),
    remove: () => del<{ removed: boolean }>('/api/demo'),
  },

  reminders: {
    list: () => req<{ reminders: Reminder[]; max: number }>('/api/reminders'),
    update: (id: string, change: { status?: Reminder['status']; text?: string; due_on?: string }) => put<Reminder>(path`/api/reminders/${id}`, change),
    remove: (id: string) => del<{ ok: boolean }>(path`/api/reminders/${id}`),
  },

  episodes: {
    /** Looks at every document for links once more, then for episodes; asks again with `searching` until it is over. */
    search: () => post<{ searching: boolean; documents: number; proposed?: number }>('/api/episodes/search', {}),
    searching: () => req<{ searching: boolean }>('/api/episodes/search'),
    /** Proposed and confirmed by default; `all` includes the ones the owner said are not episodes. */
    list: (state?: 'proposed' | 'confirmed' | 'dismissed' | 'all') => req<Episode[]>('/api/episodes' + (state ? path`?state=${state}` : '')),
    create: (title: string, documentIds: string[]) => post<Episode>('/api/episodes', { title, document_ids: documentIds }),
    update: (id: string, change: { title?: string; document_ids?: string[] }) => patch<Episode>(path`/api/episodes/${id}`, change),
    setState: (id: string, state: 'confirmed' | 'dismissed') => post<{ ok: boolean }>(path`/api/episodes/${id}/state`, { state }),
    remove: (id: string) => del<{ ok: boolean }>(path`/api/episodes/${id}`),
    /** Look again at what could be grouped. */
    propose: () => post<{ proposed: number }>('/api/episodes/propose', {}),
  },

  providers: {
    list: () => req<Array<{ name: string; document_count: number }>>('/api/providers'),
    /** `to` null clears it. */
    rename: (from: string, to: string | null) => post<{ changed: number }>('/api/providers/rename', { from, to }),
  },
};
