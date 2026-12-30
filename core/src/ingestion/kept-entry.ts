import path from 'path';
import { fileSystem } from '../files.js';
import { sha256 } from '../digest.js';
import { getStore } from '../store/index.js';
import { resolveDataDir } from '../config.js';
import { logger } from '../logger.js';
import { describeError } from '../failure.js';
import { clinicRecordText, parseClinicRecord, type ClinicRecord } from '../clinic-record.js';
import type { KeptFile } from '../store/types.js';
import type { SourceFile } from '../types.js';
import { forgetWaits } from './model-wait.js';
import { acceptFile, newUploadPath } from './accept-upload.js';
import { removeUploadFiles } from './remove-upload.js';

/**
 * A scan a clinic sent is an entry among the documents of its own (docs/integrations.md, "A large file in a visit"), so it is in the list, the timeline, search, the
 * assistant's view and an episode like any document, and its page shows the scan instead of pages and text. The entry is an upload made from what the visit said of the
 * file (its name, the clinic, the date: a record, `clinic-record.ts`), written out as a page as a record sent alone is; no model reads it, since the record has no free
 * text. The scan itself is not in it: it stays a kept file, which nothing reads, and is never part of a share's copy or an export. The two go together: removing one removes
 * the other.
 */

/** Where a kept file's pieces are: `kept/<user>/<id>/<n>`, each a vault file. */
export const keptDirOf = (userId: string, id: string) => path.join(resolveDataDir(), 'kept', userId, id);

/**
 * What the entry says of the file: what the device gave (`said`, a record as a visit's would be, in the person's language), and the file's own name, sender and day where it
 * gives none. It is an image study, and has no free text, so nothing of it goes to a model. Something given that is not a record is left out, not refused: the file is kept either way.
 */
export function entryRecord(f: Pick<KeptFile, 'name' | 'sent_by' | 'sent_at'>, said?: unknown): ClinicRecord {
  const given = said === undefined ? null : parseClinicRecord(said);
  const record: ClinicRecord = given?.ok ? { ...given.record } : {};
  delete record.text;
  const fallback = parseClinicRecord({ title: f.name.slice(0, 200), date: f.sent_at.slice(0, 10), ...(f.sent_by ? { provider: f.sent_by } : {}) });
  return { ...(fallback.ok ? fallback.record : {}), doc_type: 'imaging', ...record };
}

/**
 * Makes the file's entry and ties the file to it; one made already (the same file offered again, a page reloaded while it was being saved) is the one tied. The upload's checksum is
 * the file's id, so two scans with the same name are two entries, and the same scan asked for twice is one, whatever is said of it the second time (an attempt that stopped before the file was tied). Null when no entry could be made; the file is kept all the same.
 */
export async function makeEntry(userId: string, f: KeptFile, record: ClinicRecord): Promise<string | null> {
  const store = getStore();
  try {
    const text = clinicRecordText(record);
    const { fileId, filePath } = newUploadPath(userId, '.txt');
    const out = fileSystem().writeStream(filePath);
    await out.write(new TextEncoder().encode(text));
    await out.end();
    const outcome = await acceptFile(userId, {
      id: fileId, path: filePath, filename: `${f.name.replace(/[/\\\p{Cc}]/gu, '_').slice(0, 120)}.txt`, checksum: sha256().update(`kept-file:${f.id}`).hex(),
      // Its visit's key, as the visit's other files carry it: a correction of the visit replaces it as it does them, and the documents of one visit are one episode.
      clinicRecord: JSON.stringify(record), sentBy: f.sent_by, deliveryId: f.delivery_id ?? null,
    });
    const id = 'id' in outcome ? outcome.id : outcome.reason === 'duplicate' ? outcome.existing_id : null;
    if (id) await store.keptFiles.setSource(userId, f.id, id);
    return id;
  } catch (err) {
    logger.warn('a kept file\'s entry could not be made; the file is kept', { error: describeError(err) });
    return null;
  }
}

/** The file's rows and pieces go. */
export async function removeKeptFile(userId: string, f: Pick<KeptFile, 'id'>): Promise<void> {
  await getStore().keptFiles.remove(userId, f.id);
  fileSystem().rmSync(keptDirOf(userId, f.id));
}

/** How long a removal waits for an entry still being made: a page of text and no model, about a second. */
const ENTRY_WAIT_MS = 15_000;

/**
 * The entry of a file that goes, with its page and what was read from it. One still being made (the file declined at once) is waited for, `waitMs` at most; false, removing
 * nothing, if it is still being made then: the caller keeps the file too, so no entry is left naming a scan that is gone.
 */
export async function removeEntry(userId: string, sourceFileId: string, busy: (file: SourceFile) => boolean, waitMs = ENTRY_WAIT_MS): Promise<boolean> {
  const store = getStore();
  const until = Date.now() + waitMs;
  let file = await store.sourceFiles.findFor(userId, sourceFileId);
  while (file && busy(file) && Date.now() < until) {
    await new Promise(r => setTimeout(r, 100));
    file = await store.sourceFiles.findFor(userId, sourceFileId);
  }
  if (!file) return true;
  if (busy(file)) return false;
  forgetWaits(sourceFileId);
  removeUploadFiles(userId, file);
  await store.sourceFiles.delete(userId, sourceFileId);
  return true;
}
