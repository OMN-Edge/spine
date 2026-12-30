import { sealedSizeOf } from './crypto/study';
import type { DeliveryOutcome } from './api/practices';
import { fileOf, recordFile, visitItems, VISIT_ITEMS, type Envelope } from './crypto/inbox';
import type { ClinicRecord } from 'spine-core/clinic-record';
import { entryOf } from './kept-entry';

/** What became of a visit's files: kept and being read, already in the records (left as they were), refused, and past the most one visit holds. */
export interface VisitTaken { taken: number; already: number; refused: number; dropped: number }

/** Sends one file of a visit to the device's core, with its record if it has one and who sent it; answers what the core said. */
export type SendVisitFile = (file: File, record: ClinicRecord | null, sender: string, version?: VisitVersion) => Promise<unknown>;
/** Which visit a file came in, and the earlier visit of the same inbox it corrects ("Correcting a visit"), each '<inbox id>/<delivery id>'. */
export interface VisitVersion { delivery: string; replaces?: string }

/**
 * A visit a clinic sent, taken in on the patient's device: each file, or each record written out as pages, goes to the device's core with who sent
 * it (the inbox's name, not what the envelope calls itself). What the core answered is read: a file already in the records is left as it was
 * (its reading is the patient's, not overwritten), and one refused is counted. An answer that is not a list of outcomes (the core refused the
 * request: no room on the plan, a fault) throws, so the delivery is not taken and is tried again on the next round.
 */
export async function takeInVisit(envelope: Extract<Envelope, { kind: 'visit' }>, sender: string, send: SendVisitFile, version?: VisitVersion): Promise<VisitTaken> {
  const all = visitItems(envelope, sender);
  const total = envelope.visit.files.length + (envelope.visit.records?.length ?? 0);
  const out: VisitTaken = { taken: 0, already: 0, refused: 0, dropped: Math.max(0, total - VISIT_ITEMS) };
  for (const item of all) {
    const file = item.file ? await fileOf(item.file) : recordFile(item.record!);
    const answer = await send(file, item.record, sender, version);
    if (!Array.isArray(answer)) throw new Error('the visit could not be taken in now');
    for (const outcome of answer as Array<{ id?: unknown; reason?: unknown }>) {
      if (typeof outcome?.id === 'string') out.taken += 1;
      else if (outcome?.reason === 'duplicate') out.already += 1;
      else out.refused += 1;
    }
  }
  return out;
}

/**
 * Records the large files a visit offers, each kept with what taking it in needs and waiting for the person; none is downloaded here. The offer is made once: one seen again is
 * left as it is. Each goes with what the visit says of it (a record: its name as its title, the visit's date, the clinic, and `note`, a line in the person's language that the
 * images are not on its page), from which the device's core makes its entry among the documents.
 */
export async function offerStudies(
  envelope: Extract<Envelope, { kind: 'visit' }>, inboxId: string, sender: string,
  offer: (body: { id: string; name: string; type: string; size: number; sent_by: string; sent_at: string; offer: { inbox: string; study: string; key: string; hash: string; chunks: number; sealed: number; delivery?: string }; record?: ClinicRecord }) => Promise<unknown>,
  /** The delivery the visit came in, kept with each offer so the app is told what became of the file. */
  delivery?: string,
  note?: { label: string; value: string },
): Promise<string[]> {
  const names: string[] = [];
  for (const st of envelope.visit.studies ?? []) {
    const record = entryOf(st.name, envelope.visit.date, sender, note);
    await offer({ id: st.id, name: st.name, type: st.type, size: st.size, sent_by: sender, sent_at: envelope.at, offer: { inbox: inboxId, study: st.id, key: st.key, hash: st.hash, chunks: st.chunks, sealed: sealedSizeOf(st.size), ...(delivery ? { delivery } : {}) }, record });
    names.push(st.name);
  }
  return names;
}

/**
 * What waits in an inbox comes in replies of at most about twenty megabytes (`more` says there is more): each delivery is handled once, what is left is asked
 * for again after those are taken out. A reply with nothing not seen already (a link request kept waiting for its answer comes back) ends it, so nothing is asked for for ever.
 */
export async function forEachWaiting<D extends { id: string }>(read: () => Promise<{ deliveries: D[]; more?: boolean }>, handle: (d: D) => Promise<void>): Promise<void> {
  const seen = new Set<string>();
  for (let more = true; more;) {
    const page = await read();
    const fresh = page.deliveries.filter(d => !seen.has(d.id));
    if (fresh.length === 0) break;
    more = page.more === true;
    for (const d of fresh) { seen.add(d.id); await handle(d); }
  }
}

/** What the device tells Spine of a visit it removes: all of it taken in (or already held), some of it (how many files were left out), or none of it. The app's feed says it. */
export function visitOutcome(got: { taken: number; already: number; refused: number; dropped: number }, studies: number, corrects = false): DeliveryOutcome {
  const skipped = got.refused + got.dropped;
  // A correction none of whose files was kept (each already in the records, byte for byte, which is left as it is) did not land: the app is told, so it sends it changed.
  if (corrects && got.taken === 0 && studies === 0 && got.already + skipped > 0) return { outcome: 'partly', skipped: got.already + skipped };
  if (skipped === 0) return { outcome: 'taken' };
  return got.taken + got.already + studies === 0 ? { outcome: 'refused', reason: 'other' } : { outcome: 'partly', skipped };
}
