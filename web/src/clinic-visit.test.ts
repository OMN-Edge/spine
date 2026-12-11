import { describe, expect, it } from 'vitest';
import { takeInVisit, type SendVisitFile } from './clinic-visit';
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
});
