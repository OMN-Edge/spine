import { describe, expect, it } from 'vitest';
import { forEachWaiting, offerStudies, takeInVisit, visitOutcome, type SendVisitFile } from './clinic-visit';
import { sealedSizeOf } from './crypto/study';
import type { Envelope } from './crypto/inbox';

// A visit taken in on the patient's device: what the device's core answered for each file is read, not assumed. Invented clinic and files.

const visit = (files: number, records = 0): Extract<Envelope, { kind: 'visit' }> => ({
  v: 1, at: '2026-11-20T10:00:00.000Z', kind: 'visit',
  clinic: { name: 'Clinica Albastră (as it calls itself)', sign_key: 'k', box_key: 'b' },
  visit: {
    date: '2026-11-20', title: 'Control, dinte 36',
    files: Array.from({ length: files }, (_, i) => ({ name: `f${i}.pdf`, type: 'application/pdf', data: 'JVBERi0' })),
    records: Array.from({ length: records }, (_, i) => ({ title: `Record ${i}` })),
  },
});

describe('a visit taken in', () => {
  it('counts what was kept, what was already in the records and what was refused, and sends who sent it with each', async () => {
    const answers: unknown[] = [[{ id: 'u1', status: 'processing' }], [{ skipped: true, reason: 'duplicate', existing_id: 'u0' }], [{ skipped: true, reason: 'too_large', filename: 'f2.pdf' }]];
    const senders: string[] = [];
    const send: SendVisitFile = async (_file, _record, sender) => { senders.push(sender); return answers.shift(); };
    expect(await takeInVisit(visit(3), 'Exemplu Dent', send)).toEqual({ taken: 1, already: 1, refused: 1, dropped: 0 });
    expect(senders).toEqual(['Exemplu Dent', 'Exemplu Dent', 'Exemplu Dent']);
  });

  it('throws when the core refused the request as a whole, so the delivery is not taken and is tried again', async () => {
    const send: SendVisitFile = async () => ({ error: 'the plan has no pages left' });
    await expect(takeInVisit(visit(1), 'Exemplu Dent', send)).rejects.toThrow();
  });

  it('takes the first twenty files and records, and says how many more there were', async () => {
    let sent = 0;
    const send: SendVisitFile = async () => { sent += 1; return [{ id: `u${sent}`, status: 'processing' }]; };
    expect(await takeInVisit(visit(18, 7), 'Exemplu Dent', send)).toEqual({ taken: 20, already: 0, refused: 0, dropped: 5 });
    expect(sent).toBe(20);
  });
  it('records each large file a visit offers with what taking it in needs, and sends none of it', async () => {
    const envelope = visit(0);
    envelope.visit.studies = [
      { id: 'study-0123456789abcdef', inbox: 'inbox-of-sofia-0001', name: 'cbct-exemplu.zip', type: 'application/zip', size: 9_000_000, chunks: 3, key: 'k'.repeat(43), hash: 'h'.repeat(43) },
      { id: 'study-fedcba9876543210', inbox: 'inbox-of-sofia-0001', name: 'panoramic.dcm', type: 'application/dicom', size: 5, chunks: 1, key: 'k'.repeat(43), hash: 'h'.repeat(43) },
    ];
    const offered: Array<Record<string, unknown>> = [];
    const names = await offerStudies(envelope, 'inbox-of-sofia-0001', 'Cabinet Dr. Exemplu via Mesiodens', async body => { offered.push(body); });
    expect(names).toEqual(['cbct-exemplu.zip', 'panoramic.dcm']);
    expect(offered[0]).toMatchObject({
      id: 'study-0123456789abcdef', size: 9_000_000, sent_by: 'Cabinet Dr. Exemplu via Mesiodens', sent_at: '2026-11-20T10:00:00.000Z',
      offer: { inbox: 'inbox-of-sofia-0001', study: 'study-0123456789abcdef', chunks: 3, sealed: sealedSizeOf(9_000_000), key: 'k'.repeat(43), hash: 'h'.repeat(43) },
    });
    // What the visit says of it goes with it, for its entry among the documents: its name, the visit's date, the clinic, and the line about its images.
    const note = { label: 'Images', value: 'Not part of this page.' };
    const described: Array<Record<string, unknown>> = [];
    await offerStudies(envelope, 'inbox-of-sofia-0001', 'Cabinet Dr. Exemplu via Mesiodens', async body => { described.push(body); }, 'delivery-0001', note);
    expect(described[0]!.record).toEqual({ doc_type: 'imaging', title: 'cbct-exemplu.zip', date: '2026-11-20', provider: 'Cabinet Dr. Exemplu via Mesiodens', fields: [note] });
    expect(offered).toHaveLength(2);
    expect(await offerStudies(visit(1), 'inbox-of-sofia-0001', 'x', async () => { throw new Error('nothing to offer'); })).toEqual([]);
  });

  it('asks for what is left after each reply, handles each delivery once, and stops when a reply brings nothing new', async () => {
    const pages = [{ deliveries: [{ id: 'd1' }, { id: 'd2' }], more: true }, { deliveries: [{ id: 'd3' }], more: false }];
    const handled: string[] = [];
    let asked = 0;
    await forEachWaiting(async () => pages[asked++]!, async d => { handled.push(d.id); });
    expect([asked, handled]).toEqual([2, ['d1', 'd2', 'd3']]);
    // A link request kept waiting comes back in every reply: it is handled once, and the asking ends.
    let again = 0;
    const kept: string[] = [];
    await forEachWaiting(async () => { again++; return { deliveries: [{ id: 'request-1' }], more: true }; }, async d => { kept.push(d.id); });
    expect([again, kept]).toEqual([2, ['request-1']]);
    // Nothing waiting: asked once.
    let none = 0;
    await forEachWaiting(async () => { none++; return { deliveries: [] }; }, async () => undefined);
    expect(none).toBe(1);
  });
});

describe('a visit that corrects an earlier one', () => {
  it('sends every file with the key of the visit it came in and the key of the visit it corrects, both of its own inbox', async () => {
    const seen: unknown[] = [];
    const send: SendVisitFile = async (_f, _r, _s, version) => { seen.push(version); return [{ id: 'u' }]; };
    const version = { delivery: 'inbox-aaaaaa/delivery-002', replaces: 'inbox-aaaaaa/delivery-001' };
    await takeInVisit(visit(2), 'Exemplu Dent', send, version);
    expect(seen).toEqual([version, version]);
    // A visit that corrects nothing sends no key to replace.
    seen.length = 0;
    await takeInVisit(visit(1), 'Exemplu Dent', send, { delivery: 'inbox-aaaaaa/delivery-003' });
    expect(seen).toEqual([{ delivery: 'inbox-aaaaaa/delivery-003' }]);
  });
});

describe('what the device tells Spine of a visit it removes', () => {
  it('says taken when nothing was left out, whether the files were new or already held', () => {
    expect(visitOutcome({ taken: 2, already: 1, refused: 0, dropped: 0 }, 0)).toEqual({ outcome: 'taken' });
    expect(visitOutcome({ taken: 0, already: 0, refused: 0, dropped: 0 }, 1)).toEqual({ outcome: 'taken' });
  });

  it('says partly, with how many files were left out (refused, or past the most a visit holds), when something was taken', () => {
    expect(visitOutcome({ taken: 1, already: 0, refused: 1, dropped: 0 }, 0)).toEqual({ outcome: 'partly', skipped: 1 });
    expect(visitOutcome({ taken: 0, already: 2, refused: 0, dropped: 3 }, 0)).toEqual({ outcome: 'partly', skipped: 3 });
    expect(visitOutcome({ taken: 0, already: 0, refused: 2, dropped: 0 }, 1)).toEqual({ outcome: 'partly', skipped: 2 });
  });

  it('says a correction none of whose files was kept did not land, as partly with every file left out, so the app sends it changed (a file already held is left as it is)', () => {
    expect(visitOutcome({ taken: 0, already: 2, refused: 0, dropped: 0 }, 0, true)).toEqual({ outcome: 'partly', skipped: 2 });
    expect(visitOutcome({ taken: 0, already: 1, refused: 1, dropped: 1 }, 0, true)).toEqual({ outcome: 'partly', skipped: 3 });
    // The same files in a visit that corrects nothing are taken: held already is held.
    expect(visitOutcome({ taken: 0, already: 2, refused: 0, dropped: 0 }, 0, false)).toEqual({ outcome: 'taken' });
    // A correction with something new kept, or a study to take in, landed.
    expect(visitOutcome({ taken: 1, already: 1, refused: 0, dropped: 0 }, 0, true)).toEqual({ outcome: 'taken' });
    expect(visitOutcome({ taken: 0, already: 1, refused: 0, dropped: 0 }, 1, true)).toEqual({ outcome: 'taken' });
  });

  it('says refused when everything in it was left out, so the cabinet does not believe the patient has it', () => {
    expect(visitOutcome({ taken: 0, already: 0, refused: 2, dropped: 0 }, 0)).toEqual({ outcome: 'refused', reason: 'other' });
  });
});
