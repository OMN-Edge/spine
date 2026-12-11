import { fileOf, recordFile, visitItems, VISIT_ITEMS, type Envelope } from './crypto/inbox';
import type { ClinicRecord } from 'spine-core/clinic-record';

/** What became of a visit's files: kept and being read, already in the records (left as they were), refused, and past the most one visit holds. */
export interface VisitTaken { taken: number; already: number; refused: number; dropped: number }

/** Sends one file of a visit to the device's core, with its record if it has one and who sent it; answers what the core said. */
export type SendVisitFile = (file: File, record: ClinicRecord | null, sender: string) => Promise<unknown>;

/**
 * A visit a clinic sent, taken in on the patient's device: each file, or each record written out as pages, goes to the device's core with who sent
 * it (the inbox's name, not what the envelope calls itself). What the core answered is read: a file already in the records is left as it was
 * (its reading is the patient's, not overwritten), and one refused is counted. An answer that is not a list of outcomes (the core refused the
 * request: no room on the plan, a fault) throws, so the delivery is not taken and is tried again on the next round.
 */
export async function takeInVisit(envelope: Extract<Envelope, { kind: 'visit' }>, sender: string, send: SendVisitFile): Promise<VisitTaken> {
  const all = visitItems(envelope, sender);
  const total = envelope.visit.files.length + (envelope.visit.records?.length ?? 0);
  const out: VisitTaken = { taken: 0, already: 0, refused: 0, dropped: Math.max(0, total - VISIT_ITEMS) };
  for (const item of all) {
    const file = item.file ? await fileOf(item.file) : recordFile(item.record!);
    const answer = await send(file, item.record, sender);
    if (!Array.isArray(answer)) throw new Error('the visit could not be taken in now');
    for (const outcome of answer as Array<{ id?: unknown; reason?: unknown }>) {
      if (typeof outcome?.id === 'string') out.taken += 1;
      else if (outcome?.reason === 'duplicate') out.already += 1;
      else out.refused += 1;
    }
  }
  return out;
}
