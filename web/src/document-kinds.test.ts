import { describe, expect, it } from 'vitest';
import roWords from './i18n/ro.json';
import { SPECIALTIES } from 'spine-core/specialties';
import { SPECIALTY_NAMES } from './specialty-names';
import { listedField, narrow, NO_SPECIALTY, toggleSub, toggleType, type Kind, type Kinded } from './document-kinds';

const doc = (doc_type: string, more: Partial<Kinded> = {}): Kinded => ({ doc_type, title: null, ...more });
const DOCS = [
  doc('imaging', { modality: 'RMN' }), doc('imaging', { modality: 'EKG' }), doc('imaging', { title: 'Electrocardiogramă de repaus' }),
  doc('consultation_note', { specialty: 'cardiologie' }), doc('consultation_note', { specialty: 'Cardiology' }), doc('consultation_note'),
  doc('lab_result'),
];
const t = (s: string) => s;
const RO: Record<string, string> = roWords;
/** The Romanian screen's words. */
const ro = (s: string) => RO[s] ?? s;
/** As the screen's language shows them: the two ways the papers say it are one specialty. */
const specialty = (s: string) => (/^cardiolog/i.test(s) ? 'Cardiologie' : s);
const of = (kind: Kind = {}, docs = DOCS) => narrow(docs, kind, t, specialty);
const said = (choices: Array<{ label: string; count: number }> | undefined) => choices?.map(c => [c.label, c.count]);

/** A doctor asked for investigations (an ECG, an MRI) beside consultations and lab results on a shared link (2026-12-04). */
describe('narrowing a list of documents', () => {
  it('offers the types the list holds, with how many, and everything until one is chosen', () => {
    const { types, shown } = of();
    expect(said(types)).toEqual([['Consultations', 3], ['Lab results', 1], ['Investigations', 3]]);
    expect(shown).toHaveLength(7);
  });

  it('gives a long name a short one, for a phone', () => {
    const { types } = of();
    expect(types.find(c => c.key === 'lab_result')?.short).toBe('Lab');
    expect(types.find(c => c.key === 'imaging')?.short).toBeUndefined();
  });

  it('says which types divide, and into what, before any is chosen, so their buttons can open the list', () => {
    const { types, subs } = of();
    expect(types.map(c => [c.key, !!c.divides])).toEqual([['consultation_note', true], ['lab_result', false], ['imaging', true]]);
    expect(Object.keys(subs).sort()).toEqual(['consultation_note', 'imaging']);
    expect(said(subs.imaging)).toEqual([['ECG', 2], ['MRI', 1]]);
  });

  it('divides consultations by specialty, one however the papers write it', () => {
    const docs = [...DOCS, doc('consultation_note', { specialty: 'neurologie' }), doc('consultation_note', { specialty: 'medic primar neurologie' })];
    expect(said(of({}, docs).subs.consultation_note)).toEqual([['Cardiology', 2], ['Neurology', 2], ['No specialty', 1]]);
    expect(of({ consultation_note: ['cardiology'] }, docs).shown).toHaveLength(2);
  });

  // The owner found the specialties "too dynamic", a line for every way a stamp writes one, and wanted the stamp kept as printed with what a consultation
  // is filed under apart from it (2026-12-05).
  it('files a consultation under the specialty the reading placed it in, whatever its doctor\'s stamp says, and names the line from the list', () => {
    const docs = [
      doc('consultation_note', { filed_under: 'Cardiology', specialty: 'Medic primar boli interne' }),
      doc('consultation_note', { filed_under: 'Cardiology' }),
      doc('consultation_note', { specialty: 'medic specialist cardiolog' }), // read before the list: placed by its stamp's wording
      doc('consultation_note', { specialty: 'O.R.L.' }),
      doc('consultation_note', { filed_under: 'homeopatie' }), // on no list: as written
      doc('lab_result'),
    ];
    const lines = narrow(docs, {}, ro, specialty).subs.consultation_note;
    expect(lines.map(c => [c.key, c.label, c.count])).toEqual([['cardiology', 'Cardiologie', 3], ['homeopatie', 'Homeopatie', 1], ['otorhinolaryngology', 'Otorinolaringologie', 1]]);
    expect(narrow(docs, { consultation_note: ['cardiology'] }, ro, specialty).shown).toHaveLength(3);
  });

  it('shows a consultation\'s specialty field by the list\'s name in the page\'s language, and leaves every other field and value alone', () => {
    expect(listedField({ label: 'specialty', value: 'Cardiology' }, ro)).toBe('Cardiologie');
    expect(listedField({ label: 'specialty', value: 'homeopatie' }, ro)).toBeNull();
    expect(listedField({ label: 'diagnosis', value: 'Cardiology' }, ro)).toBeNull();
  });

  // The owner saw "All 5" above lines that added up to 4 (2026-12-05): the consultation no specialty was read from was in no line.
  it('has a line for the consultations with no specialty, last, so the lines add up to the type', () => {
    const { types, subs, shown } = of({ consultation_note: [NO_SPECIALTY] });
    const lines = subs.consultation_note;
    expect(lines.at(-1)).toMatchObject({ key: NO_SPECIALTY, label: 'No specialty', count: 1 });
    expect(lines.reduce((sum, c) => sum + c.count, 0)).toBe(types.find(c => c.key === 'consultation_note')!.count);
    expect(shown).toEqual([DOCS[5]]);
  });

  it('does not divide a type whose documents are all of one kind', () => {
    const docs = [doc('consultation_note', { specialty: 'cardiologie' }), doc('consultation_note', { specialty: 'Cardiology' }), doc('lab_result')];
    expect(of({}, docs).subs).toEqual({});
  });

  it('shows several types together, each whole or by the kinds chosen within it', () => {
    expect(of({ imaging: [], lab_result: [] }).shown).toHaveLength(4);
    expect(of({ imaging: ['mri'] }).shown).toEqual([DOCS[0]]);
    // The cardiology consultations with the MRI: neither the ECGs nor the consultation without a specialty.
    expect(of({ imaging: ['mri'], consultation_note: ['cardiology'] }).shown).toEqual([DOCS[0], DOCS[3], DOCS[4]]);
    expect(of({ imaging: ['mri', 'ecg'] }).kind, 'every kind of a type is the type whole').toEqual({ imaging: [] });
  });

  it('takes a choice the list no longer has as not made', () => {
    expect(of({ vaccination: [] }).shown).toHaveLength(7);
    expect(of({ imaging: ['ct'] }).shown).toHaveLength(3);
    expect(of({ lab_result: [] }, [doc('lab_result')]).types).toEqual([]);
  });
});

describe('pressing a choice', () => {
  const all = ['ecg', 'mri', 'ct'];

  it('chooses a type that does not divide, and takes it back, leaving the others', () => {
    expect(toggleType({ imaging: ['mri'] }, 'lab_result')).toEqual({ imaging: ['mri'], lab_result: [] });
    expect(toggleType({ imaging: ['mri'], lab_result: [] }, 'lab_result')).toEqual({ imaging: ['mri'] });
  });

  it('ticks any number of kinds within a type', () => {
    expect(toggleSub({}, 'imaging', 'mri', all)).toEqual({ imaging: ['mri'] });
    expect(toggleSub({ imaging: ['mri'] }, 'imaging', 'ecg', all)).toEqual({ imaging: ['mri', 'ecg'] });
    expect(toggleSub({ imaging: ['mri', 'ecg'] }, 'imaging', 'mri', all)).toEqual({ imaging: ['ecg'] });
  });

  it('leaves the type when its last kind is unticked, and makes every kind ticked All', () => {
    expect(toggleSub({ imaging: ['mri'], lab_result: [] }, 'imaging', 'mri', all)).toEqual({ lab_result: [] });
    expect(toggleSub({ imaging: ['mri', 'ecg'] }, 'imaging', 'ct', all)).toEqual({ imaging: [] });
  });

  it('has All as the type whole: pressed it is chosen, again it is not, and a kind pressed while it is ticked is that kind alone', () => {
    expect(toggleSub({}, 'imaging', '', all)).toEqual({ imaging: [] });
    expect(toggleSub({ imaging: ['mri'] }, 'imaging', '', all)).toEqual({ imaging: [] });
    expect(toggleSub({ imaging: [] }, 'imaging', '', all)).toEqual({});
    expect(toggleSub({ imaging: [] }, 'imaging', 'mri', all)).toEqual({ imaging: ['mri'] });
  });
});

describe('what the screens call the specialties', () => {
  it('has a name for every specialty of the list and no other, the list\'s own English', () => {
    expect(SPECIALTY_NAMES).toEqual(Object.fromEntries(SPECIALTIES.map(s => [s.key, s.en])));
  });
});
