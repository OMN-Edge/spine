/** Share links: the owner's side, and what a link's reader asks of it. */
import type { ShareScope } from 'spine-core/share-scope';
import { path, req, readReplyStream } from './http';
import { tellLeftOut, type LeftOut } from './left-out';
import { whileMakingLink } from './making-link';
import type { TrendName, TrendSeries, SharedConnections, ChatSource, ChatStreamHandlers, ShareLink, ShareRequest, ShareLinkDetail, ShareLinkChange, TranslatedDocument, SharedListDocument, SharedDocument } from './types';

export const shareApi = {
  share: {
    list: () => req<ShareLink[]>('/api/share-links'),
    create: (body: { label?: string; scope: ShareScope; scope_value?: unknown; expires_days?: number; expires_hours?: number; include_scans?: boolean; language?: string | null; require_approval?: boolean; allow_chat?: boolean; allow_download?: boolean; overview?: import('spine-core/share-overview').ShareOverview | null; opens_at?: string; expires_at?: string }) =>
      whileMakingLink(() => req<{ id: string; url: string; expires_at: string; approval_mail: boolean | null; left_out?: LeftOut[] }>('/api/share-links', {
        method: 'POST',
        body: JSON.stringify(body),
      })).then(made => { if (made.left_out?.length) tellLeftOut(made.left_out); return made; }),
    /** The documents a scope picks, as a link of that scope would share them, with nothing made (the file export takes exactly these). */
    scopeDocuments: (scope: ShareScope, scopeValue: unknown) => req<Array<{ id: string; title: string | null; doc_date: string | null; provider: string | null; doc_type: string | null; ai_summary: string | null; language: string | null; page_start: number; page_end: number }>>('/api/share-links/scope-documents', { method: 'POST', body: JSON.stringify({ scope, scope_value: scopeValue }) }),
    revoke: (id: string) => req(path`/api/share-links/${id}`, { method: 'DELETE' }),
    detail: (id: string) => req<ShareLinkDetail>(path`/api/share-links/${id}`),
    /** "Try again" on a link some of whose documents could not be translated. */
    prepare: (id: string) => req<{ started: true }>(path`/api/share-links/${id}/prepare`, { method: 'POST' }),
    /** A live link's address, made again on the device from the key it keeps, with whose records and the note, for its paper. */
    address: (id: string) => req<{ url: string; by: string | null; note: string | null }>(path`/api/share-links/${id}/address`),
    change: (id: string, change: ShareLinkChange) =>
      whileMakingLink(() => req<{ ok: true; left_out?: LeftOut[] }>(path`/api/share-links/${id}`, { method: 'PATCH', body: JSON.stringify(change) })).then(done => { if (done.left_out?.length) tellLeftOut(done.left_out); return done; }),
    requests: () => req<ShareRequest[]>('/api/share-requests'),
    request: (id: string) => req<ShareRequest>(path`/api/share-requests/${id}`),
    decide: (id: string, decision: 'approve' | 'deny') =>
      req<{ ok: true; status: 'approved' | 'denied' }>(path`/api/share-requests/${id}/decision`, { method: 'POST', body: JSON.stringify({ decision }) }),
  },

  publicShare: {
    documents: (shareId: string, lang?: string) => req<SharedListDocument[]>(path`/api/share/${shareId}/documents` + (lang ? path`?lang=${lang}` : '')),
    document: (shareId: string, id: string) => req<SharedDocument>(path`/api/share/${shareId}/documents/${id}`),
    /** The tags and episode titles of what the link shares, in the reader's language, as kept; `pending` says to ask again. */
    terms: (shareId: string, lang: string) => req<{ specialties?: Record<string, string>; tags: Record<string, string>; episodes: Record<string, string>; tests: Record<string, string>; overview?: Record<string, string>; pending: boolean }>(path`/api/share/${shareId}/terms?lang=${lang}`),
    translation: (shareId: string, id: string, lang: string, part: 'head' | 'full' = 'full') => req<TranslatedDocument>(path`/api/share/${shareId}/documents/${id}/translation?lang=${lang}&part=${part}`),
    /** The documents the owner linked to this one and those that read alike, each only if the link shares it too. */
    connections: (shareId: string, id: string) => req<SharedConnections>(path`/api/share/${shareId}/documents/${id}/connections`),
    /** Values over time, from the shared documents only. */
    trends: (shareId: string) => req<TrendName[]>(path`/api/share/${shareId}/trends`),
    trendSeries: (shareId: string, canonical: string) => req<TrendSeries>(path`/api/share/${shareId}/trends/series?name=${canonical}`),
    /** The language the owner started the page in, the ones it can offer, and whether translating is on. */
    meta: (shareId: string) => req<{ language: string | null; languages: string[]; translation: boolean; chat: boolean; landing_url: string | null; overview: import('spine-core/share-overview').ShareOverview | null; created_at: string | null; expires_at: string | null; download?: boolean }>(path`/api/share/${shareId}/meta`),
    /** A recipient's question. `history` is the earlier turns of this page: nothing is stored on the server. */
    chat: (shareId: string, body: { question: string; history: Array<{ role: 'user' | 'assistant'; content: string }>; document_id?: string }, handlers: ChatStreamHandlers, signal?: AbortSignal) =>
      readReplyStream<{ answer: string | null; sources: ChatSource[]; documents: number }>(path`/api/share/${shareId}/chat`, { ...body, stream: true }, handlers, signal),
  },
};
