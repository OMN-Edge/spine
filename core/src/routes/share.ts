import type { HttpApp } from '../http.js';
import { v4 as uuidv4 } from 'uuid';
import { getStore, type ResolvedShareLink, type ShareLinkPatch, type ShareLinkSummary } from '../store/index.js';
import { REAUTH_REQUIRED, recentlyAuthenticated, requireAuth } from './middleware.js';
import { isSupportedLanguage, SUPPORTED_LANGUAGES } from '../languages.js';
import { visitorCode } from '../share-code.js';
import { keptOverview, keptTerms, translateDocument, translateOverview } from '../translation.js';
import { mapLimit } from '../concurrency.js';
import { translationEnabled } from '../config.js';
import { ownerCanBeMailed, shareHost, type ShareHost } from '../share-host.js';
import { keyedQueue } from '../keyed-queue.js';
import { logger } from '../logger.js';
import { currentOverview, overviewText, parseOverview, readOverview } from '../share-overview.js';
import { describeError } from '../failure.js';
import {
  resolveScope,
  resolveStoredScope,
  serializeScopeValue,
  ScopeError,
  type ResolvedScope,
} from '../share-scope.js';

/**
 * A request that failed because the connection did: a `fetch` says so with a TypeError, a synchronous read (a page's file fetched while it is
 * read) with a `NetworkError`, which Safari raises when a phone that slept wakes with its requests cut, and a request stopped part-way with an
 * `AbortError` or `TimeoutError`. Trying again may well work; nothing in the records is wrong.
 */
export function connectionLost(err: unknown): boolean {
  return err instanceof TypeError || ['NetworkError', 'AbortError', 'TimeoutError'].includes((err as { name?: string } | null)?.name ?? '');
}

/**
 * How long a link lives, from `expires_hours` (1 to 720) or `expires_days` (1 to 30), not both; seven days when neither is given
 * (FR-SHR-02: from one hour to thirty days). Whole numbers only, so a typo cannot make a link that already ended.
 */
/** A full time with its zone, as a device sends it (`toISOString`). */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

function lifetimeMs(body: { expires_days?: unknown; expires_hours?: unknown; expires_at?: unknown }): { ms: number; at?: string } | { error: string } {
  const { expires_days: days, expires_hours: hours, expires_at: at } = body;
  if ([days, hours, at].filter(v => v !== undefined).length > 1) return { error: 'give one of expires_days, expires_hours or expires_at' };
  // An exact end (a link for an appointment ends when the person was told it would), from a minute to thirty days on.
  if (at !== undefined) {
    const ms = typeof at === 'string' && ISO_TIME.test(at) ? Date.parse(at) - Date.now() : NaN;
    if (!(ms >= 60_000 && ms <= 30 * 86_400_000)) return { error: 'expires_at must be a time from a minute to thirty days from now' };
    // The time itself, not now plus a length measured a moment ago: the link ends exactly when the person was told.
    return { ms, at: new Date(at as string).toISOString() };
  }
  if (hours !== undefined) {
    if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > 720) return { error: 'expires_hours must be 1-720' };
    return { ms: hours * 3_600_000 };
  }
  if (days === undefined) return { ms: 7 * 86_400_000 };
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 30) return { error: 'expires_days must be 1-30' };
  return { ms: days * 86_400_000 };
}

/**
 * A scope that can be stored: P2 (a link whose scope cannot be fully resolved must not exist, which is what stops a `tag` link
 * with no tag from being read as "every document", S-1) and M-5 (a link may name only the owner's own documents, with one message
 * for "not yours" and "does not exist" so it cannot probe for another user's ids). Creating and changing a link both use it.
 */
async function checkScope(userId: string, scope: unknown, scopeValue: unknown): Promise<{ resolved: ResolvedScope } | { error: string }> {
  let resolved: ResolvedScope;
  try {
    resolved = resolveScope(scope, scopeValue);
  } catch (err) {
    if (err instanceof ScopeError) return { error: err.message };
    throw err;
  }
  if (resolved.scope === 'episode') {
    // Confirmed episodes of the owner's only; "not yours" and "does not exist" are the same answer (M-5).
    const unique = [...new Set(resolved.ids)];
    if ((await getStore().episodes.confirmedAmong(userId, unique)).length !== unique.length) return { error: 'one or more episodes were not found' };
  }
  if (resolved.scope === 'document_ids') {
    const unique = [...new Set(resolved.ids)];
    const owned = await getStore().documents.ownedIds(userId, unique);
    if (owned.length !== unique.length) return { error: 'one or more documents were not found' };
  }
  return { resolved };
}

/** The settings of a link that decide what it shares, as the owner's records hold them. */
type LinkSettings = Pick<ShareLinkSummary, 'id' | 'scope' | 'scope_value' | 'expires_at' | 'include_scans' | 'language' | 'require_approval' | 'allow_chat'>;

/** A link as `listForShare` reads it. The scope is taken as stored: `sharedDocuments` checks it first. */
const asResolvedLink = (userId: string, link: LinkSettings): ResolvedShareLink => ({
  id: link.id, userId, scope: link.scope as ResolvedScope['scope'], scopeValue: link.scope_value, expiresAt: link.expires_at,
  includeScans: link.include_scans, language: link.language, requireApproval: link.require_approval, allowChat: link.allow_chat,
});

/** The documents a checked scope picks now, as a link of it would share them, with nothing made. */
async function scopeDocuments(userId: string, resolved: ResolvedScope) {
  return getStore().documents.listForShare(asResolvedLink(userId, {
    id: 'scope-preview', scope: resolved.scope, scope_value: serializeScopeValue(resolved), expires_at: new Date(Date.now() + 60_000).toISOString(),
    include_scans: false, language: null, require_approval: false, allow_chat: false,
  }));
}

/** A link over nothing would open to an empty page for its reader: it is not made, and a link is not changed to it (T-62). */
const NOTHING_TO_SHARE = { error: 'nothing matches this choice, so there is nothing to share', code: 'nothing_to_share' } as const;

/** What visitors did since the last look is brought in before the owner reads it. A server that cannot be reached leaves what is already here. */
async function pullEvents(host: ShareHost, userId: string): Promise<void> {
  await host.pull(userId).catch(() => undefined);
}

/** The code a request's key makes, or null if the device does not hold the key. */
async function codeOfRequest(userId: string, requestId: string): Promise<string | null> {
  const key = await getStore().shareLinks.requestKey(userId, requestId);
  return key ? visitorCode(key) : null;
}

/**
 * One copy of a link is made and sent at a time, and what it is made from (the link as it is set, its key) is read inside: a refresh that began
 * before a new key was made would otherwise put the old copy back under the old one (SECURITY.md S-96). Ending a link does not wait for it: the
 * server takes no copy of a link that ended.
 */
const oneAtATime = keyedQueue();

/**
 * Whether the link's key was made while someone had access to these records whose access has since ended: they may have it. Such a link stays open as it
 * is and nothing new is sent under that key; the owner's next change to it makes it again under a new one (SECURITY.md S-88).
 * A link from before the marks were kept has none, and takes the present one where nobody was ever let in.
 */
async function frozen(userId: string, linkId: string): Promise<boolean> {
  const { shareLinks } = getStore();
  const mark = await shareHost()?.recordsMark?.();
  if (mark === undefined) return false;
  const under = await shareLinks.keyMadeUnder(userId, linkId);
  const key = under === null ? await shareLinks.keyFor(userId, linkId) : null;
  if (key && (await shareHost()?.neverLetIn?.().catch(() => false))) {
    await shareLinks.setKey(userId, linkId, key, mark);
    return false;
  }
  return mark !== under;
}

/** Makes a link's copy again as the records are now, if it would hold something else. False where the link ended meanwhile. */
const sendAgain = (userId: string, linkId: string): Promise<boolean> => oneAtATime(linkId, async () => {
  const store = getStore();
  const host = shareHost();
  const link = await store.shareLinks.findFor(userId, linkId);
  if (!host || !link || link.revoked || new Date(link.expires_at).getTime() <= Date.now() || (await frozen(userId, linkId))) return false;
  const result = await host.publish({ link, userId, documentIds: await sharedDocumentIds(userId, link), newKey: false, unlessUnchanged: true });
  if (result.published) await store.shareLinks.setCopyDigest(userId, linkId, result.digest);
  return result.published;
});

/**
 * Seals a link's copy under its key or a new one, sends it, and keeps the key. A copy that may have arrived in part is sent again by the next refresh; where it
 * was under a new key, which is lost and the server now holds the link to, the link counts as frozen, so the owner's next change makes another.
 */
async function seal(host: ShareHost, userId: string, link: ShareLinkSummary, newKey: boolean): Promise<{ key: string; leftOut: string[] }> {
  const store = getStore();
  try {
    const { key, digest, leftOut } = await host.publish({ link, userId, documentIds: await sharedDocumentIds(userId, link), newKey });
    await store.shareLinks.setKey(userId, link.id, key, (await host.recordsMark?.()) ?? null);
    await store.shareLinks.setCopyDigest(userId, link.id, digest);
    return { key, leftOut: leftOut ?? [] };
  } catch (err) {
    await store.shareLinks.setCopyDigest(userId, link.id, '');
    const had = newKey && (err as { arrived?: boolean }).arrived ? await store.shareLinks.keyFor(userId, link.id) : null;
    if (had) await store.shareLinks.setKey(userId, link.id, had, '');
    throw err;
  }
}

/** After a new key: the browsers the owner let in are given it, each sealed to its own, but for the one whose access is withdrawn. */
async function letBackIn(host: ShareHost, userId: string, linkId: string, key: string, but?: string): Promise<void> {
  const store = getStore();
  for (const r of await store.shareLinks.listRequests(userId, new Date().toISOString(), linkId)) {
    const visitorKey = r.status === 'approved' && r.id !== but ? await store.shareLinks.requestKey(userId, r.id) : null;
    if (visitorKey) await host.answer(userId, { id: r.id, linkId, visitorKey }, 'approve', key);
  }
}

/** The links being prepared, with how many of their documents are translated so far, for the owner's row ("12 of 41"). */
const preparing = new Map<string, { done: number; total: number }>();
/** How many documents of a prepared link could not be translated, after the tries: its reader sees those in the original (T-66). */
const untranslated = new Map<string, number>();

/** The pauses before a document that could not be translated is tried again, as a reading waits for the model; then it is counted. A test shortens them. */
export const prepareTiming = { retryMs: [5_000, 20_000, 60_000] as readonly number[] };

/**
 * Translates a link's documents into its language and then seals its copy again, so the copy carries them (`carryTranslations`) and a reader
 * in that language neither waits nor translates them a second time on the owner's plan. One at a time for a link. A document that cannot be
 * translated is tried again after a pause, three times; one that still cannot is counted, and the link's row says so and offers to try again.
 */
export async function prepareLink(userId: string, linkId: string): Promise<void> {
  const { retryMs } = prepareTiming;
  if (preparing.has(linkId)) return;
  preparing.set(linkId, { done: 0, total: 0 });
  untranslated.delete(linkId);
  try {
    const link = await getStore().shareLinks.findFor(userId, linkId);
    if (!link?.language || !isSupportedLanguage(link.language)) return;
    const language = link.language;
    const shared = await sharedDocumentIds(userId, link);
    let todo = shared;
    // Those already translated count from the start: preparing again (the app opened anew) does not show the count falling back to nothing.
    const kept = new Set((await Promise.all(todo.map(async id => ((await getStore().translations.get(userId, id, language)) ? id : null)))).filter((id): id is string => !!id));
    const progress = { done: kept.size, total: todo.length };
    preparing.set(linkId, progress);
    for (let round = 0; todo.length > 0; round++) {
      const failed: string[] = [];
      await mapLimit(todo, 2, async id => {
        const result = await translateDocument(userId, id, language, { persistLanguage: false, again: true }).catch(() => null);
        if (result === null) failed.push(id); else if (!kept.has(id)) progress.done++;
      });
      todo = failed;
      if (todo.length === 0 || round >= retryMs.length || !translationEnabled()) break;
      await new Promise(r => setTimeout(r, retryMs[round]));
    }
    if (todo.length > 0) untranslated.set(linkId, todo.length);
    // What the patient wrote for the reader goes into the reader's language too (T-65).
    await translateOverview(userId, parseOverview(await currentOverview(getStore(), userId, link.overview ?? null)), language).catch(() => undefined);
    // And the names on what it shares (a tag the model or the owner wrote, an episode's title), which the reader's page shows beside the documents.
    await keptTerms(userId, language, await sharedTerms(userId, shared), { wait: true }).catch(() => undefined);
    await sendAgain(userId, linkId);
  } catch (err) {
    logger.warn('a share could not be prepared in its language', { linkId, error: describeError(err) });
  } finally {
    preparing.delete(linkId);
  }
}

/** The link as a change would leave it. Downloading is of the scans: a link without them cannot allow it. */
function changed(link: ShareLinkSummary, patch: ShareLinkPatch): ShareLinkSummary {
  const scans = patch.includeScans ?? link.include_scans;
  return {
    ...link,
    label: patch.label !== undefined ? patch.label : link.label,
    overview: patch.overview !== undefined ? patch.overview : link.overview,
    language: patch.language !== undefined ? patch.language : link.language,
    expires_at: patch.expiresAt ?? link.expires_at,
    include_scans: scans,
    allow_download: (patch.allowDownload ?? link.allow_download) && scans,
    allow_chat: patch.allowChat ?? link.allow_chat,
    require_approval: patch.requireApproval ?? link.require_approval,
    ...(patch.scope !== undefined ? { scope: patch.scope, scope_value: patch.scopeValue ?? null } : {}),
  };
}

/** The documents a link shares now. Throws a `ScopeError` for a stored scope that does not resolve. */
async function sharedDocuments(userId: string, link: LinkSettings) {
  resolveStoredScope(link.scope, link.scope_value); // throws for a row that cannot be trusted, which then shares nothing: never a wider set (P2)
  return getStore().documents.listForShare(asResolvedLink(userId, link));
}

/** A document with pages whose image a link holds without, for the owner to be told which. */
export interface LeftOut { document_id: string; title: string | null; pages: number[] }

/** The pages a publish left out (by id), as the documents of the link they are in and their page numbers within each. */
async function pagesLeftOut(userId: string, link: LinkSettings, pageIds: string[]): Promise<LeftOut[]> {
  if (pageIds.length === 0) return [];
  const store = getStore();
  const wanted = new Set(pageIds);
  const documents = await sharedDocuments(userId, link);
  const numbers = new Map<string, Map<string, number>>();
  const out: LeftOut[] = [];
  for (const d of documents) {
    if (!numbers.has(d.source_file_id)) numbers.set(d.source_file_id, new Map((await store.pages.listForSourceFile(userId, d.source_file_id)).map(p => [p.id, p.page_number])));
    const pages = [...numbers.get(d.source_file_id)!].filter(([id, n]) => wanted.has(id) && n >= d.page_start && n <= d.page_end).map(([, n]) => n - d.page_start + 1).sort((a, b) => a - b);
    if (pages.length > 0) out.push({ document_id: d.id, title: d.title, pages });
  }
  return out;
}

async function sharedDocumentIds(userId: string, link: LinkSettings): Promise<string[]> {
  return (await sharedDocuments(userId, link)).map(d => d.id);
}

/**
 * The names the owner wrote on what a link shares, which the reader's page shows beside the documents: their tags and the titles of the confirmed episodes
 * any of them is in. Only these, never the rest of the archive's. Used when the link is prepared in a language and when its reader asks for the words.
 */
export async function sharedTerms(userId: string, documentIds: string[]): Promise<{ tags: string[]; episodes: string[] }> {
  const store = getStore();
  const shared = new Set(documentIds);
  const tags = [...new Set((await Promise.all(documentIds.map(id => store.tags.namesForDocument(userId, id)))).flat())];
  const episodes = (await store.episodes.list(userId, ['confirmed'])).filter(e => e.document_ids.some(id => shared.has(id))).map(e => e.title).filter((x): x is string => !!x);
  return { tags, episodes };
}

const LABEL_ERROR = 'label must be text of at most 80 characters';
/** A link's own name, as the owner gave it when making or editing it: trimmed text of at most 80 characters, none for empty; undefined for anything else. */
function readLabel(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > 80) return undefined;
  return value.trim() || null;
}

export async function shareRoutes(app: HttpApp) {
  app.addHook('preHandler', requireAuth);
  // A share is sealed and sent by the owner's device. A process with no share host (the server) cannot make, change or revoke one.
  app.addHook('preHandler', async (_req, reply) => {
    if (!shareHost()) return reply.status(503).send({ error: 'this process cannot publish shares', code: 'no_share_host' });
  });
  /** The share host, which the hook above has checked is there. */
  const hostOf = (): ShareHost => {
    const host = shareHost();
    if (!host) throw new Error('this process cannot publish shares');
    return host;
  };

  // The documents a scope picks, as the share form would share them: the same validation and the same resolution as making the link (`share-scope.ts`, `listForShare`), with nothing made.
  // The file export uses it so it takes exactly what a link of that scope would.
  app.post<{ Body: { scope?: unknown; scope_value?: unknown } }>('/api/share-links/scope-documents', async (req, reply) => {
    const checked = await checkScope(req.userId, req.body?.scope, req.body?.scope_value);
    if ('error' in checked) return reply.status(400).send({ error: checked.error });
    const docs = await scopeDocuments(req.userId, checked.resolved);
    return reply.header('Cache-Control', 'no-store').send(docs.map(d => ({ id: d.id, title: d.title, doc_date: d.doc_date, provider: d.provider, doc_type: d.doc_type, ai_summary: d.ai_summary, language: d.language, page_start: d.page_start, page_end: d.page_end })));
  });

  // A link follows the records for as long as it lasts: after the owner's records change, the device asks for the copies to be looked at
  // again, and one that would now hold something different is made again under the same key (a deleted document leaves the copy, a new one
  // inside the link's scope joins it). Nothing is sent for a copy that would be the same.
  app.post('/api/share-links/refresh', async (req, reply) => {
    const host = hostOf();
    const store = getStore();
    const now = Date.now();
    let checked = 0;
    let published = 0;
    for (const link of await store.shareLinks.listFor(req.userId)) {
      if (link.revoked || new Date(link.expires_at).getTime() <= now) continue;
      checked++;
      try {
        if (await sendAgain(req.userId, link.id)) published++;
      } catch (err) {
        // A scope that cannot be trusted ends the link: its copy would otherwise go on being served as it was.
        if (err instanceof ScopeError) {
          // Ended at the server first: while that fails the link stays live here, so the next refresh tries again.
          try { await host.revoke(link.id); await store.shareLinks.revoke(req.userId, link.id, new Date().toISOString()); } catch (e) {
            logger.warn('a share whose scope cannot be trusted could not be ended at the server', { linkId: link.id, error: describeError(e) });
          }
          continue;
        }
        // A server that cannot be reached leaves the old copy; the next change tries again.
        logger.warn('a share could not be refreshed', { linkId: link.id, error: describeError(err) });
      }
    }
    return reply.send({ checked, published });
  });

  app.get('/api/share-links', async (req, reply) => {
    await pullEvents(hostOf(), req.userId);
    // A link made in a language is "being prepared" while its documents are translated, so the owner sends it when it is ready.
    return reply.send((await getStore().shareLinks.listFor(req.userId)).map(l => ({
      ...l,
      ...(preparing.has(l.id) ? { preparing: preparing.get(l.id) } : {}),
      ...(untranslated.has(l.id) ? { untranslated: untranslated.get(l.id) } : {}),
    })));
  });

  // "Try again" on a link some of whose documents could not be translated.
  app.post<{ Params: { id: string } }>('/api/share-links/:id/prepare', async (req, reply) => {
    const link = await getStore().shareLinks.findFor(req.userId, req.params.id);
    if (!link) return reply.status(404).send({ error: 'not found' });
    if (link.revoked || !link.language || new Date(link.expires_at).getTime() <= Date.now()) return reply.status(409).send({ error: 'this link is not one to prepare' });
    void prepareLink(req.userId, link.id);
    return reply.status(202).send({ started: true });
  });

  // When the app opens: the links made in a language whose translations were not finished (the app was closed) are prepared again.
  app.post('/api/share-links/prepare', async (req, reply) => {
    const now = Date.now();
    let started = 0;
    for (const summary of await getStore().shareLinks.listFor(req.userId)) {
      if (new Date(summary.expires_at).getTime() <= now) continue;
      // One ended here that the server was never told of (before S-83) is ended there now.
      if (summary.revoked) { void hostOf().revoke(summary.id).catch(() => undefined); continue; }
      if (!summary.language) continue;
      const link = await getStore().shareLinks.findFor(req.userId, summary.id);
      const language = link?.language;
      if (!link || !isSupportedLanguage(language)) continue;
      const ids = await sharedDocumentIds(req.userId, link).catch(() => []); // a scope that cannot be trusted: the refresh ends that link
      const missing = await Promise.all(ids.map(id => translateDocument(req.userId, id, language, { cachedOnly: true }).then(r => r === null)));
      if (missing.some(Boolean)) { void prepareLink(req.userId, link.id); started++; }
    }
    return reply.send({ started });
  });

  app.post<{
    Body: {
      label?: string;
      scope: 'all' | 'tag' | 'document_ids' | 'date_range';
      scope_value?: unknown;
      expires_days?: number;
      expires_hours?: number;
      include_scans?: unknown;
      language?: unknown;
      require_approval?: unknown;
      allow_chat?: unknown;
      allow_download?: unknown;
      overview?: unknown;
      opens_at?: unknown;
      expires_at?: unknown;
    };
  }>('/api/share-links', async (req, reply) => {
    const { label, scope, scope_value, include_scans = false, language = null, require_approval = false, allow_chat = false, allow_download = false, overview: overviewBody, opens_at: opensAt = null } = req.body ?? {};
    const said = readOverview(overviewBody);
    if ('error' in said) return reply.status(400).send({ error: said.error });
    const named = readLabel(label);
    if (named === undefined) return reply.status(400).send({ error: LABEL_ERROR });

    if (!scope) return reply.status(400).send({ error: 'scope required' });
    const lifetime = lifetimeMs(req.body ?? {});
    if ('error' in lifetime) return reply.status(400).send({ error: lifetime.error });
    if (typeof include_scans !== 'boolean') return reply.status(400).send({ error: 'include_scans must be true or false' });
    // Page images are the whole document, so showing them asks for the password again (S-33).
    if (include_scans && !recentlyAuthenticated(req)) return reply.status(403).send(REAUTH_REQUIRED);
    if (typeof require_approval !== 'boolean') return reply.status(400).send({ error: 'require_approval must be true or false' });
    if (typeof allow_chat !== 'boolean') return reply.status(400).send({ error: 'allow_chat must be true or false' });
    // Keeping a copy is of the scans, and a copy outlives the link: only when the owner ticks it, and only with the scans (T-68).
    if (typeof allow_download !== 'boolean') return reply.status(400).send({ error: 'allow_download must be true or false' });
    if (allow_download && !include_scans) return reply.status(400).send({ error: 'allow_download needs include_scans' });
    // Letting the recipient ask puts the text of every shared page in the copy, with the names and numbers a scan shows too (S-47).
    if (allow_chat && !recentlyAuthenticated(req)) return reply.status(403).send(REAUTH_REQUIRED);
    if (language !== null && !isSupportedLanguage(language)) return reply.status(400).send({ error: `language must be one of ${SUPPORTED_LANGUAGES.join(', ')}, or left out` });

    // P2 and M-5: see `checkScope`.
    const checked = await checkScope(req.userId, scope, scope_value);
    if ('error' in checked) return reply.status(400).send({ error: checked.error });
    const resolved = checked.resolved;
    if ((await scopeDocuments(req.userId, resolved)).length === 0) return reply.status(400).send(NOTHING_TO_SHARE);

    const id = uuidv4();
    const now = new Date();
    const expires = lifetime.at ? new Date(lifetime.at) : new Date(now.getTime() + lifetime.ms);
    // A link for an appointment, made when it is booked, opens only from a time before it: given, it is a time before the link's end.
    if (opensAt !== null && (typeof opensAt !== 'string' || !ISO_TIME.test(opensAt) || Date.parse(opensAt) >= expires.getTime())) {
      return reply.status(400).send({ error: 'opens_at must be a time before the link ends, or left out' });
    }

    await getStore().shareLinks.create(req.userId, {
      id,
      label: named,
      scope: resolved.scope,
      scopeValue: serializeScopeValue(resolved),
      createdAt: now.toISOString(),
      expiresAt: expires.toISOString(),
      includeScans: include_scans,
      language,
      requireApproval: require_approval,
      allowChat: allow_chat,
      allowDownload: allow_download,
      overview: overviewText(said.overview),
      opensAt: opensAt === null ? null : new Date(opensAt).toISOString(),
    });

    const host = hostOf();
    // The sealed copy is made here and sent; the address carries its key after the # (or not at all, for a link that needs approval).
    let url: string;
    let leftOut: LeftOut[] = [];
    try {
      const created = (await getStore().shareLinks.findFor(req.userId, id))!;
      const sealed = await oneAtATime(id, () => seal(host, req.userId, created, true));
      url = host.addressOf(id, require_approval ? null : sealed.key);
      leftOut = await pagesLeftOut(req.userId, created, sealed.leftOut);
      // A link that starts in a language: its documents are translated into it, then the copy is sealed again with them, so the first
      // reader is not kept waiting and does not translate them again on the owner's plan. It says it is being prepared until then.
      if (language) void prepareLink(req.userId, id);
    } catch (err) {
      // Part of it may have arrived: nothing of a link that was not made is left at the server.
      await host.revoke(id).catch(() => undefined);
      await getStore().shareLinks.revoke(req.userId, id, new Date().toISOString());
      const status = (err as { status?: number }).status;
      // `unreachable`: the server could not be reached at all, which only the connection explains; anything else failed on this device or at the server.
      const code = (err as { code?: string }).code ?? (connectionLost(err) ? 'unreachable' : undefined);
      return reply.status(status && status >= 400 && status < 500 ? status : 502).send({ error: (err as Error).message || 'the link could not be published', code });
    }
    // `approval_mail`: whether the owner will be told by mail. Without a mailer the requests wait on the Share links page.
    // `left_out`: the documents with pages whose image could not be read on this device, which the link holds without it.
    return reply.status(201).send({ id, url, expires_at: expires.toISOString(), approval_mail: require_approval ? ownerCanBeMailed() : null, left_out: leftOut });
  });

  // Browsers waiting to open links that need approval (M-19), and the owner's decision. The mail's link opens the page
  // for one request; deciding is a POST from the signed-in owner, never a GET, so a mail scanner that follows the link
  // cannot approve anything.
  app.get('/api/share-requests', async (req, reply) => {
    await pullEvents(hostOf(), req.userId);
    const store = getStore();
    // Each with the code its key makes, which the owner compares with the one on the visitor's screen before approving (S-40).
    const requests = await Promise.all((await store.shareLinks.listRequests(req.userId, new Date().toISOString())).map(async r => ({ ...r, code: await codeOfRequest(req.userId, r.id) })));
    return reply.header('Cache-Control', 'no-store').send(requests);
  });

  app.get<{ Params: { id: string } }>('/api/share-requests/:id', async (req, reply) => {
    await pullEvents(hostOf(), req.userId);
    const found = await getStore().shareLinks.getRequest(req.userId, req.params.id, new Date().toISOString());
    if (!found) return reply.status(404).send({ error: 'not found' });
    return reply.header('Cache-Control', 'no-store').send({ ...found, code: await codeOfRequest(req.userId, found.id) });
  });

  app.post<{ Params: { id: string }; Body: { decision?: unknown } }>('/api/share-requests/:id/decision', async (req, reply) => {
    const decision = req.body?.decision;
    if (decision !== 'approve' && decision !== 'deny') return reply.status(400).send({ error: 'decision must be approve or deny' });
    const store = getStore();
    const now = new Date().toISOString();
    const found = await store.shareLinks.getRequest(req.userId, req.params.id, now);
    if (!found) return reply.status(404).send({ error: 'not found' });
    // Approving on a link that is gone would look like it worked; say it did not. Denying is always allowed.
    if (decision === 'approve' && !found.link_active) return reply.status(409).send({ error: 'this link is no longer active' });
    const host = hostOf();
    return oneAtATime(found.share_link_id, async () => {
      // The answer goes to the server first: an approval carries the share key wrapped to that browser's own key, which only this device can make.
      const visitorKey = await store.shareLinks.requestKey(req.userId, req.params.id);
      let shareKey = await store.shareLinks.keyFor(req.userId, found.share_link_id);
      if (!visitorKey || (decision === 'approve' && !shareKey)) return reply.status(409).send({ error: 'this request cannot be answered from here' });
      try {
        // Access withdrawn: that browser has the key, so the copy is made again under a new one, and the others let in are given it (SECURITY.md S-92).
        const link = decision === 'deny' && found.status === 'approved' && found.link_active ? await store.shareLinks.findFor(req.userId, found.share_link_id) : null;
        if (link) {
          shareKey = (await seal(host, req.userId, link, true)).key;
          await letBackIn(host, req.userId, link.id, shareKey, found.id);
        }
        // One let in by a link that has ended since holds nothing the server still gives.
        if (found.status !== 'approved' || found.link_active) await host.answer(req.userId, { id: req.params.id, linkId: found.share_link_id, visitorKey }, decision, decision === 'approve' ? shareKey : null);
      } catch (err) {
        return reply.status(502).send({ error: (err as Error).message || 'the answer could not be sent' });
      }
      await store.shareLinks.decideRequest(req.userId, req.params.id, decision === 'approve' ? 'approved' : 'denied', now);
      return reply.send({ ok: true, status: decision === 'approve' ? 'approved' : 'denied' });
    });
  });

  // One link, to inspect: how it is set now, what it shares now, who has read it, who asked, and what has happened to it.
  app.get<{ Params: { id: string } }>('/api/share-links/:id', async (req, reply) => {
    const store = getStore();
    await pullEvents(hostOf(), req.userId);
    const link = await store.shareLinks.findFor(req.userId, req.params.id);
    if (!link) return reply.status(404).send({ error: 'not found' });
    const now = new Date().toISOString();

    // What it shares today, resolved the way a recipient's read resolves it (so a document since set aside is not listed).
    let documents: Array<{ id: string; title: string | null; doc_date: string | null; doc_type: string | null; provider: string | null }> = [];
    let scopeOk = true;
    try {
      const shared = await sharedDocuments(req.userId, link);
      documents = shared.slice(0, 300).map(d => ({ id: d.id, title: d.title, doc_date: d.doc_date, doc_type: d.doc_type, provider: d.provider }));
    } catch (err) {
      if (!(err instanceof ScopeError)) throw err;
      scopeOk = false;
    }

    const [access, requests, events] = await Promise.all([
      store.shareLinks.accessSummary(req.userId, link.id),
      // With the code the owner compares before approving, as in the list of requests (S-40).
      store.shareLinks.listRequests(req.userId, now, link.id).then(found => Promise.all(found.map(async r => ({ ...r, code: await codeOfRequest(req.userId, r.id) })))),
      store.shareLinks.eventsFor(req.userId, link.id, 100),
    ]);
    return reply.header('Cache-Control', 'no-store').send({ link, documents, scope_ok: scopeOk, access, requests, events });
  });

  // A link's address, to send it again or print it on a paper with a code, for as long as the link lives. The owner's devices keep each
  // link's key with the records (`share_link_keys`), so this is the address shown when it was made, made again here on the device: the key
  // does not reach the server. An ended or revoked link has none; a link whose key was not kept says so. With it, whose records and the
  // note the reader is told, for the paper.
  app.get<{ Params: { id: string } }>('/api/share-links/:id/address', async (req, reply) => {
    const store = getStore();
    const link = await store.shareLinks.findFor(req.userId, req.params.id);
    if (!link) return reply.status(404).send({ error: 'not found' });
    if (link.revoked || new Date(link.expires_at).getTime() <= Date.now()) return reply.status(410).send({ error: 'this link has ended', code: 'ended' });
    const key = link.require_approval ? null : await store.shareLinks.keyFor(req.userId, link.id);
    if (!link.require_approval && !key) return reply.status(409).send({ error: 'this link’s address was not kept', code: 'not_kept' });
    const said = parseOverview(link.overview);
    // The note in the link's language where its translation was kept when the link was prepared (T-65), as the reader's page shows it.
    const kept = said?.note && link.language ? await keptOverview(req.userId, link.language, said) : {};
    return reply.header('Cache-Control', 'no-store').send({ url: hostOf().addressOf(link.id, key), by: said?.by ?? null, note: said?.note ? kept[said.note.trim()] ?? said.note : null });
  });

  // Change a link after it was made. The same checks as making one; a revoked link stays revoked. `expires_days` or `expires_hours` counts from now,
  // so it extends or shortens.
  const PATCHABLE = ['label', 'overview', 'expires_days', 'expires_hours', 'include_scans', 'require_approval', 'allow_chat', 'allow_download', 'language', 'scope', 'scope_value'];
  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/share-links/:id', async (req, reply) => {
    const body = req.body ?? {};
    const unknown = Object.keys(body).filter(k => !PATCHABLE.includes(k));
    if (unknown.length > 0) return reply.status(400).send({ error: `unknown field(s): ${unknown.join(', ')}` });

    if ((body.include_scans === true || body.allow_chat === true) && !recentlyAuthenticated(req)) return reply.status(403).send(REAUTH_REQUIRED);

    const patch: ShareLinkPatch = {};
    if (body.label !== undefined) {
      const named = readLabel(body.label);
      if (named === undefined) return reply.status(400).send({ error: LABEL_ERROR });
      patch.label = named;
    }
    if (body.overview !== undefined) {
      const said = readOverview(body.overview);
      if ('error' in said) return reply.status(400).send({ error: said.error });
      patch.overview = overviewText(said.overview);
    }
    if (body.expires_days !== undefined || body.expires_hours !== undefined) {
      const lifetime = lifetimeMs(body);
      if ('error' in lifetime) return reply.status(400).send({ error: lifetime.error });
      patch.expiresAt = lifetime.at ?? new Date(Date.now() + lifetime.ms).toISOString();
      // A link that opens later cannot be made to end before it opens: it would never open.
      const opens = (await getStore().shareLinks.findFor(req.userId, req.params.id))?.opens_at;
      if (opens && Date.parse(patch.expiresAt) <= Date.parse(opens)) return reply.status(400).send({ error: 'this link opens later; it must end after it opens', code: 'ends_before_it_opens' });
    }
    for (const [key, field] of [['include_scans', 'includeScans'], ['require_approval', 'requireApproval'], ['allow_chat', 'allowChat'], ['allow_download', 'allowDownload']] as const) {
      if (body[key] === undefined) continue;
      if (typeof body[key] !== 'boolean') return reply.status(400).send({ error: `${key} must be true or false` });
      patch[field] = body[key] as boolean;
    }
    if (body.language !== undefined) {
      if (body.language !== null && !isSupportedLanguage(body.language)) return reply.status(400).send({ error: `language must be one of ${SUPPORTED_LANGUAGES.join(', ')}, or null` });
      patch.language = body.language as string | null;
    }
    if (body.scope !== undefined || body.scope_value !== undefined) {
      if (body.scope === undefined) return reply.status(400).send({ error: 'scope is required with scope_value' });
      const checked = await checkScope(req.userId, body.scope, body.scope_value);
      if ('error' in checked) return reply.status(400).send({ error: checked.error });
      if ((await scopeDocuments(req.userId, checked.resolved)).length === 0) return reply.status(400).send(NOTHING_TO_SHARE);
      patch.scope = checked.resolved.scope;
      patch.scopeValue = serializeScopeValue(checked.resolved);
    }

    // The server first, then the records: a change the server did not take is not shown as made, and saving it again sends it (SECURITY.md S-83).
    return oneAtATime(req.params.id, async () => {
      const store = getStore();
      const host = hostOf();
      const before = await store.shareLinks.findFor(req.userId, req.params.id);
      if (!before) return reply.status(404).send({ error: 'not found' });
      if (before.revoked) return reply.status(409).send({ error: 'a revoked link cannot be changed' });
      const link = changed(before, patch);
      // What is in the copy changed (or who may open it): the copy is made again. Changing the approval setting makes it under a new key,
      // so an address handed out earlier stops opening; the new address is in the answer.
      const approvalChanged = link.require_approval !== before.require_approval;
      const contentChanged = (['label', 'overview', 'includeScans', 'allowChat', 'allowDownload', 'language', 'scope', 'scopeValue'] as const).some(k => patch[k] !== undefined);
      let url: string | undefined;
      let leftOut: LeftOut[] = [];
      try {
        const newKey = approvalChanged || (await frozen(req.userId, link.id));
        if (contentChanged || newKey) {
          const sealed = await seal(host, req.userId, link, newKey);
          const key = sealed.key;
          leftOut = await pagesLeftOut(req.userId, link, sealed.leftOut);
          if (newKey && !approvalChanged && link.require_approval) await letBackIn(host, req.userId, link.id, key);
          url = host.addressOf(link.id, link.require_approval ? null : key);
        } else if (patch.expiresAt) await host.update({ id: link.id, expiresAt: link.expires_at, requireApproval: link.require_approval });
      } catch (err) {
        return reply.status(502).send({ error: (err as Error).message || 'the change could not be sent' });
      }
      await store.shareLinks.update(req.userId, link.id, patch, new Date().toISOString());
      if (patch.language) void prepareLink(req.userId, link.id);
      return reply.send({ ok: true, url, left_out: leftOut });
    });
  });

  app.delete<{ Params: { id: string } }>('/api/share-links/:id', async (req, reply) => {
    const store = getStore();
    if (!(await store.shareLinks.findFor(req.userId, req.params.id))) return reply.status(404).send({ error: 'not found' });
    // The server first: it deletes the sealed copy, so the link stops at once. While it cannot be told, the link is not shown as ended, and ending it
    // again tells it again, one already ended here too (SECURITY.md S-83).
    try { await hostOf().revoke(req.params.id); } catch (err) { return reply.status(502).send({ error: (err as Error).message || 'the server could not be told, so the link still works' }); }
    await store.shareLinks.revoke(req.userId, req.params.id, new Date().toISOString());
    return reply.send({ ok: true });
  });
}
