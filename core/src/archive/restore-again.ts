import { z } from 'zod';
import { getStore } from '../store/index.js';
import { describeError } from '../failure.js';
import { logger } from '../logger.js';
import { scheduleLinkingAcross } from '../linking/index.js';
import { manifestParts } from './manifest.js';
import { startRestore } from './import-file.js';

/**
 * What an export said of one of its files, kept from the import until the file is restored (`export_restores`), so a restore that fails can be run
 * again: from the upload's row ("Restore again"), or by adding the same zip again (`import.ts`). Nothing is read again with a model and the zip is
 * not needed; the owner's edits, tags, notes and translations come back as the export had them.
 *
 * Besides the file's own part of the manifest it holds what the import had worked out by then: the doctor each person of the export became, which
 * report line is this file's, and, once every file of the zip had answered, the links and episodes that name a document of this file, with their
 * other ends as the documents they became. A link whose other end is in another file that failed too names that file's upload and document: whichever
 * of the two is restored first writes its side into the other's description, and the second writes the link. An episode the import made none of
 * (all of it in files that failed) was given its id then, the same for each, so those files join one episode, made by the first restored.
 */
// Strict, so an end naming another upload is not read as one of this file's (an object schema would drop its `upload`).
const end = z.union([
  /** A document of this file, by its place. */
  z.object({ document: z.number().int().min(0) }).strict(),
  /** A document of the archive. */
  z.object({ id: z.string().min(1).max(100) }).strict(),
  /** A document of another file that failed too, by its upload and its place there. */
  z.object({ upload: z.string().min(1).max(100), document: z.number().int().min(0) }).strict(),
]);
export type LinkEnd = z.infer<typeof end>;
type End = LinkEnd;
const leftLink = manifestParts.link.omit({ from: true, to: true }).extend({ from: end, to: end });
const leftEpisode = manifestParts.episode.omit({ documents: true }).extend({
  /** The episode the import made of it, which this file's documents join; or, where it made none, the id the first of its files restored makes it with. */
  id: z.string().min(1).max(100),
  documents: z.array(z.number().int().min(0)).min(1).max(1000),
});

const description = z.object({
  made_by: z.object({ version: z.string().max(40), commit: z.string().max(80) }).nullable().default(null),
  file: manifestParts.file,
  /** The file's documents already in the archive when it was imported: restored out of sight, as then. */
  set_aside: z.array(z.number().int().min(0)).max(100_000),
  /** The doctor of this archive each person of the export is, by place (`restoreDirectory`). */
  people: z.array(z.string().max(100).nullable()).max(50_000),
  /** The import's report and this file's place in it, marked restored again when it is. */
  report: z.object({ id: z.string().max(100), at: z.number().int().min(0) }).nullable(),
  /** Whether the import looked at the new documents for links to the archive's (a model call each): a restore run again does as the import did. */
  linking: z.boolean().default(false),
  links: z.array(leftLink).max(100_000).default([]),
  episodes: z.array(leftEpisode).max(50_000).default([]),
});

export type RestoreDescription = z.input<typeof description>;
export type LeftLink = z.infer<typeof leftLink>;
export type LeftEpisode = z.infer<typeof leftEpisode>;

/** In what is kept of another file that failed, this file's documents named by their place become the documents they now are (one set aside: the link goes). */
async function fillIn(userId: string, other: string, self: string, ids: Array<string | null>): Promise<void> {
  const d = await read(userId, other);
  if (!d) return;
  const filled = (e: End): End | null => ('upload' in e && e.upload === self ? (ids[e.document] ? { id: ids[e.document]! } : null) : e);
  const links = d.links.flatMap(l => { const from = filled(l.from); const to = filled(l.to); return from && to ? [{ ...l, from, to }] : []; });
  try {
    await getStore().exportRestores.replace(userId, other, JSON.stringify({ ...d, links }));
  } catch (err) {
    logger.warn('a link to a file that failed could not be kept with it', { error: describeError(err) });
  }
}

/** Keeps what the export said of a file until it is restored; a description that cannot be kept only means the file cannot be restored again later. */
export async function keepDescription(userId: string, sourceFileId: string, d: RestoreDescription): Promise<void> {
  try {
    await getStore().exportRestores.keep(userId, sourceFileId, JSON.stringify(d), new Date().toISOString());
  } catch (err) {
    logger.warn('what an export said of a file could not be kept', { error: describeError(err) });
  }
}

async function read(userId: string, sourceFileId: string) {
  const raw = await getStore().exportRestores.get(userId, sourceFileId);
  if (raw === null) return null;
  try {
    const parsed = description.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch { /* told below */ }
  logger.warn('what an export said of a file does not read as one', { sourceFileId });
  return null;
}

/** The links and episodes of an export that name a document of a file that failed, written into what is kept of it once the import knows them. */
export async function addLeftOvers(userId: string, sourceFileId: string, links: LeftLink[], episodes: LeftEpisode[]): Promise<void> {
  if (links.length === 0 && episodes.length === 0) return;
  const d = await read(userId, sourceFileId);
  if (!d) return;
  // Only into one still kept: a file restored again meanwhile has none, and is given none back.
  try {
    await getStore().exportRestores.replace(userId, sourceFileId, JSON.stringify({ ...d, links: [...d.links, ...links], episodes: [...d.episodes, ...episodes] }));
  } catch (err) {
    logger.warn('the links of a file that failed could not be kept with it', { error: describeError(err) });
  }
}

/** The report line a kept description names: the one to turn back to restored when the file is restored another way (the zip added again). */
export async function keptReport(userId: string, sourceFileId: string): Promise<{ id: string; at: number } | null> {
  return (await read(userId, sourceFileId))?.report ?? null;
}

/**
 * Runs a failed restore again from what is kept of its export: `none` when there is nothing to run it from (not a restore, not failed, or kept by
 * no description), and the caller reads the file instead, as it would any failed upload.
 */
export async function restoreAgain(userId: string, sourceFileId: string): Promise<'started' | 'none' | 'unreadable'> {
  const store = getStore();
  const upload = await store.sourceFiles.findFor(userId, sourceFileId);
  if (!upload || upload.status !== 'error' || !upload.from_export) return 'none';
  const d = await read(userId, sourceFileId);
  // Kept, but not readable here (written by a newer build on another device): refused, never read with a model in its place, which the button does not promise.
  if (!d) return (await store.exportRestores.get(userId, sourceFileId)) !== null ? 'unreadable' : 'none';
  // A doctor removed since is found again by name, as an export without a directory is.
  const people = await Promise.all(d.people.map(async id => (id && (await store.doctors.find(userId, id)) ? id : null)));
  // Restored meanwhile by another press, or by the zip added again: not run twice.
  if ((await store.sourceFiles.findFor(userId, sourceFileId))?.status !== 'error') return 'started';
  logger.info('restoring a file of an export again', { sourceFileId, madeBy: d.made_by ? `${d.made_by.version} ${d.made_by.commit.slice(0, 12)}` : 'unknown' });
  startRestore(userId, sourceFileId, upload.file_path, upload.mime_type !== 'application/pdf', d.file, new Set(d.set_aside), people, ids => {
    if (ids) void restored(userId, sourceFileId, d, ids).catch(err => logger.warn('what goes with a file restored again could not all be written', { error: describeError(err) }));
  });
  return 'started';
}

/** A file restored again: its links and episodes, its line of the report, and what was kept of it, which is no longer needed. */
async function restored(userId: string, sourceFileId: string, d: z.infer<typeof description>, ids: Array<string | null>): Promise<void> {
  try {
    await writeWhatGoesWith(userId, sourceFileId, d, ids);
  } finally {
    // The file is restored whatever of its links could not be written (each said in the log): what was kept of it is not needed, and is not left behind.
    await getStore().exportRestores.remove(userId, sourceFileId);
  }
  if (d.linking) void scheduleLinkingAcross(userId, ids.filter((id): id is string => id !== null));
}

async function writeWhatGoesWith(userId: string, sourceFileId: string, d: z.infer<typeof description>, ids: Array<string | null>): Promise<void> {
  const store = getStore();
  const now = new Date().toISOString();
  const idOf = async (e: End) => ('upload' in e ? null : 'document' in e ? ids[e.document] ?? null : (await store.documents.findFor(userId, e.id)) ? e.id : null);
  // A link to a file that failed too: its side is filled in there, and that file writes the link when it is restored.
  const waiting = new Set<string>(d.links.flatMap(l => [l.from, l.to]).flatMap((e: End) => ('upload' in e ? [e.upload] : [])));
  for (const other of waiting) await fillIn(userId, other, sourceFileId, ids);
  const existing = new Set((await store.links.all(userId)).map(l => `${l.from_document_id}|${l.to_document_id}|${l.kind}`));
  for (const l of d.links) {
    const from = await idOf(l.from); const to = await idOf(l.to);
    if (!from || !to || existing.has(`${from}|${to}|${l.kind}`)) continue;
    try {
      await store.links.add(userId, { from_document_id: from, to_document_id: to, kind: l.kind, source: l.source, state: l.state, reason: l.reason, confidence: l.confidence }, now, true);
    } catch (err) {
      logger.warn('a link from an export could not be restored', { error: describeError(err) });
    }
  }
  // A document joins its episode only if it is in none: as at the import, the archive's own episodes are never changed by it.
  const inOne = new Set((await store.episodes.heldDocuments(userId)).map(m => m.document_id));
  for (const e of d.episodes) {
    const free = e.documents.flatMap(i => (ids[i] && !inOne.has(ids[i]!) ? [ids[i]!] : []));
    if (free.length === 0) continue;
    try {
      const there = await store.episodes.find(userId, e.id);
      if (there) await store.episodes.setDocuments(userId, there.id, [...there.document_ids, ...free]);
      else await store.episodes.create(userId, { id: e.id, title: e.title, state: e.state, source: e.source, documentIds: free }, now);
      for (const id of free) inOne.add(id);
    } catch (err) {
      logger.warn('an episode from an export could not be restored', { error: describeError(err) });
    }
  }
  if (d.report) await store.importReports.fileRestored(userId, d.report.id, d.report.at).catch(err => logger.warn('a report line could not be turned back to restored', { error: describeError(err) }));
}
