import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import type { useI18n } from './i18n';
import type { KeptFileView } from './api/records';
import { entryNote, entryOf } from './kept-entry';
import { downloadKept } from './kept-download';
import { takeInStudy, StudyError, type StudyDeps } from './study-take';

/**
 * The files a clinic sent with a visit that are kept and not read (docs/integrations.md, "A large file in a visit"): the person takes one in or declines
 * it, it is saved a piece at a time (and goes on from where it stopped after a reload), and it can be downloaded or removed. One at a time is taken in; the
 * state of each is told to the screens that show them (`useKeptFiles`).
 */
export type KeptProgress = { done: number; total: number };
/** What went wrong with one, for its screen to say: the file was not what the clinic said, or it could not be taken in now. */
export type KeptFailure = 'not_as_said' | 'gone' | 'failed';

const inFlight = new Map<string, KeptProgress>();
const failures = new Map<string, KeptFailure>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(l => l());

/** Tells Spine a file was taken in, then lets the row forget it. A study Spine no longer has (404) has nothing to be told. Any other failure leaves it to be told again. */
export async function tellTaken(id: string, what: { inbox: string; study: string; delivery?: string }): Promise<boolean> {
  try {
    await api.inboxes.dropStudy(what.inbox, what.study, 'taken', what.delivery);
  } catch (err) {
    if ((err as { status?: number })?.status !== 404) return false;
  }
  await api.keptFiles.told(id).catch(() => undefined);
  return true;
}

/** The files taken in whose taking Spine was not told: told now. Called whenever the list is read. */
export async function tellUntold(files: KeptFileView[]): Promise<void> {
  for (const f of files) if (f.state === 'ready' && f.untold) await tellTaken(f.id, f.untold);
}

const askedFor = new Set<string>();
/**
 * Files kept before each had an entry among the documents get theirs: the core makes it from what is held of the file. Asked once for each file while the app is
 * open (one that could not be made is asked for the next time), and never for someone who only reads the records, whose device refuses it. Returns how many were made.
 */
export async function makeMissingEntries(t: ReturnType<typeof useI18n>['t']): Promise<number> {
  let made = 0;
  for (const f of (await api.keptFiles.list()).files) {
    if (f.source_file_id || askedFor.has(f.id)) continue;
    askedFor.add(f.id);
    const { file } = await api.keptFiles.entry(f.id, entryOf(f.name, f.sent_at.slice(0, 10), f.sent_by, entryNote(t))).catch((err: { status?: number }) => {
      // Not in the records open now: another person was opened meanwhile. Asked for again when this one is.
      if (err?.status === 404) askedFor.delete(f.id);
      return { file: null };
    });
    if (file?.source_file_id) made += 1;
  }
  return made;
}

/** The real thing under the device: Spine's sealed study by range, and the core's kept file. */
export const studyDeps = (f: KeptOffered): StudyDeps => ({
  sealedSize: () => api.inboxes.studySize(f.offer.inbox, f.offer.study),
  range: (start, end) => api.inboxes.studyRange(f.offer.inbox, f.offer.study, start, end),
  accept: async () => ({ held: (await api.keptFiles.accept(f.id)).held }),
  piece: (n, bytes) => api.keptFiles.piece(f.id, n, bytes),
  finish: async () => { await api.keptFiles.finish(f.id); },
  discard: async () => { await api.keptFiles.remove(f.id).catch(() => undefined); },
  // Saved and checked: Spine may let go of the sealed bytes. If it cannot be told now, they go by themselves at their time.
  // Saved and checked: Spine may let go of the sealed bytes, and the app is told. The file row keeps what is to be told (`untold`) until this has gone through, so a call
  // that fails here is made again at the next look (`tellUntold`), before the day Spine would say the study ran out.
  taken: async () => { await tellTaken(f.id, { inbox: f.offer.inbox, study: f.offer.study, delivery: f.offer.delivery }); },
  progress: (done, total) => { inFlight.set(f.id, { done, total }); changed(); },
});
type KeptOffered = Parameters<typeof takeInStudy>[0];
const offered = (f: KeptFileView): KeptOffered | null => (f.offer ? { id: f.id, size: f.size, pieces: f.pieces, offer: f.offer } : null);

/** Takes a file in (or goes on with one being saved). One that is already being taken in is left to that. */
export async function takeIn(f: KeptFileView): Promise<void> {
  const file = offered(f);
  if (!file || inFlight.has(f.id)) return;
  inFlight.set(f.id, { done: 0, total: f.pieces });
  failures.delete(f.id);
  changed();
  try {
    await takeInStudy(file, studyDeps(file));
  } catch (err) {
    // The clinic's copy is gone from Spine (its time passed, the clinic gave it up, the inbox ended): nothing more can be read, so what was saved is removed.
    const gone = (err as { status?: number })?.status === 404;
    failures.set(f.id, gone ? 'gone' : err instanceof StudyError && err.code !== 'size' ? 'not_as_said' : 'failed');
    // One that is not what the clinic said is not kept either: what was saved is removed, the offer with it, and Spine's copy.
    if (gone || err instanceof StudyError) await api.keptFiles.remove(f.id).then(() => api.inboxes.dropStudy(file.offer.inbox, file.offer.study, 'declined', file.offer.delivery)).catch(() => undefined);
  } finally {
    inFlight.delete(f.id);
    changed();
  }
}

/** The person declined it: Spine's copy goes, and the offer. */
export async function decline(f: KeptFileView): Promise<void> {
  // Removed here first: one the device refuses to remove now (its entry is still being made) is not declined at Spine either.
  await api.keptFiles.remove(f.id);
  if (f.offer) await api.inboxes.dropStudy(f.offer.inbox, f.offer.study, 'declined', f.offer.delivery).catch(() => undefined);
  changed();
}

export async function removeKept(f: KeptFileView): Promise<void> {
  await api.keptFiles.remove(f.id);
  changed();
}

export const downloadFile = (f: KeptFileView) => downloadKept(f, n => api.keptFiles.readPiece(f.id, n));

/** Those still being saved after a reload go on, one after another. */
export async function continueSaving(files: KeptFileView[]): Promise<void> {
  for (const f of files) if (f.state === 'saving' && f.offer) await takeIn(f);
}

/** Asks until `read` answers true, `every` ms apart; the returned function stops it. */
export function keepAsking(read: () => Promise<boolean>, every: number, later: (fn: () => void, ms: number) => unknown, cancel: (handle: never) => void): () => void {
  let live = true;
  let handle: unknown;
  const ask = () => { void read().then(ok => { if (!ok && live) handle = later(ask, every); }); };
  ask();
  return () => { live = false; if (handle !== undefined) cancel(handle as never); };
}

export function useKeptFiles() {
  const [files, setFiles] = useState<KeptFileView[] | null>(null);
  const [, tick] = useState(0);
  // A list that could not be read leaves the files unknown (null), and is asked for again: what was being saved goes on once it is read, not before.
  const load = useCallback(async (): Promise<boolean> => {
    try { const { files: list } = await api.keptFiles.list(); setFiles(list); void tellUntold(list); return true; } catch { return false; }
  }, []);
  useEffect(() => {
    const stop = keepAsking(load, 10_000, (fn, ms) => setTimeout(fn, ms), clearTimeout);
    const listener = () => { tick(n => n + 1); void load(); };
    listeners.add(listener);
    return () => { stop(); listeners.delete(listener); };
  }, [load]);
  return { files, reload: load, progress: (id: string) => inFlight.get(id) ?? null, failure: (id: string) => failures.get(id) ?? null };
}

/** For the visit that offers files: the screens that show them are told to look again. */
export const keptFilesChanged = changed;
