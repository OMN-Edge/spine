import { describe, expect, it } from 'vitest';
import { narrow, type Kinded } from './document-kinds';

const doc = (doc_type: string, more: Partial<Kinded> = {}): Kinded => ({ doc_type, title: null, ...more });
const DOCS = [
  doc('imaging', { modality: 'RMN' }), doc('imaging', { modality: 'EKG' }), doc('imaging', { title: 'Electrocardiogramă de repaus' }),
  doc('consultation_note', { specialty: 'cardiologie' }), doc('consultation_note', { specialty: 'Cardiology' }), doc('consultation_note'),
  doc('lab_result'),
];
const t = (s: string) => s;
/** As the screen's language shows them: the two ways the papers say it are one specialty. */
const specialty = (s: string) => (/^cardiolog/i.test(s) ? 'Cardiologie' : s);
const of = (type: string, sub = '', docs = DOCS) => narrow(docs, { type, sub }, t, specialty);

/** A doctor asked for investigations (an ECG, an MRI) beside consultations and lab results on a shared link (2026-12-04). */
describe('narrowing a list of documents', () => {
  it('offers the types the list holds, with how many, and everything until one is chosen', () => {
    const { types, subs, shown } = of('');
    expect(types.map(c => [c.label, c.count])).toEqual([['Consultations', 3], ['Lab results', 1], ['Investigations', 3]]);
    expect(subs).toEqual([]);
    expect(shown).toHaveLength(7);
  });

  it('gives a long name a short one, for a phone', () => {
    const { types } = of('');
    expect(types.find(c => c.key === 'lab_result')?.short).toBe('Lab');
    expect(types.find(c => c.key === 'imaging')?.short).toBeUndefined();
  });

  it('says which types divide before one is chosen, so their buttons can show that they open a list', () => {
    const { types } = of('');
    // Two kinds of investigation; the consultations are of one specialty, and a lab result divides into nothing.
    expect(types.map(c => [c.key, !!c.divides])).toEqual([['consultation_note', false], ['lab_result', false], ['imaging', true]]);
  });

  it('divides investigations by what they are', () => {
    expect(of('imaging').subs.map(c => [c.label, c.count])).toEqual([['ECG', 2], ['MRI', 1]]);
    expect(of('imaging', 'mri').shown).toEqual([DOCS[0]]);
  });

  it('divides consultations by specialty, one however the papers write it', () => {
    const docs = [...DOCS, doc('consultation_note', { specialty: 'neurologie' }), doc('consultation_note', { specialty: 'medic primar neurologie' })];
    expect(of('consultation_note', '', docs).subs.map(c => [c.label, c.count])).toEqual([['Cardiologie', 2], ['Neurologie', 2]]);
    expect(of('consultation_note', 'cardiologie', docs).shown).toHaveLength(2);
    expect(of('consultation_note').subs, 'one specialty is no choice').toEqual([]);
  });

  it('takes a choice the list no longer has as not made', () => {
    expect(of('vaccination').shown).toHaveLength(7);
    expect(of('imaging', 'ct').shown).toHaveLength(3);
    expect(of('lab_result', '', [doc('lab_result')]).types).toEqual([]);
  });
});
