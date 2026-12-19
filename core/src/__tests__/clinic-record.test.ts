import { describe, expect, it } from 'vitest';
import { clinicRecordText, parseClinicRecord, readingOfRecord, storedClinicRecord, CLINIC_RECORD_LIMITS } from '../clinic-record.js';
import type { ExtractionResult } from '../types.js';

// The record a clinic's app sends with a visit (docs/integrations.md, step 4). Invented clinic, people and values.

describe('a visit\'s record, checked', () => {
  it('takes the guide\'s example whole', () => {
    const parsed = parseClinicRecord({
      doc_type: 'consultation_note', title: 'Control, dinte 36', date: '2026-11-20', provider: 'Clinica Exemplu Dent', language: 'ro',
      summary: 'Carie simplă tratată.', doctors: [{ name: 'Ioana Exemplu', specialty: 'Stomatologie', code: 'X12345', role: 'author' }],
      fields: [{ label: 'Diagnostic', value: 'Carie simplă 36' }], measurements: [{ name: 'Tensiune sistolică', value: '120', unit: 'mmHg', ref_low: '90', ref_high: '140', flag: 'normal', date: '2026-11-20' }],
      follow_ups: [{ text: 'Control peste 6 luni', after_months: 6 }, { text: 'Detartraj', on_date: '2027-05-20' }], tags: ['dentist'], text: 'Note.',
    });
    expect(parsed.ok).toBe(true);
  });

  it('refuses what is not in the guide, or not in its form, naming the first thing wrong', () => {
    expect(parseClinicRecord({ diagnosis: 'x' })).toMatchObject({ ok: false });
    expect(parseClinicRecord({ date: '2026-02-30' })).toEqual({ ok: false, why: 'date: not a calendar date' });
    expect(parseClinicRecord({ doc_type: 'invoice' })).toMatchObject({ ok: false, why: expect.stringMatching(/^doc_type:/) });
    expect(parseClinicRecord({ fields: [{ label: 'Diagnostic' }] })).toMatchObject({ ok: false, why: expect.stringMatching(/^fields\.0\.value:/) });
    expect(parseClinicRecord({ fields: [{ label: '   ', value: 'x' }] })).toMatchObject({ ok: false, why: expect.stringMatching(/^fields\.0\.label:/) });
    expect(parseClinicRecord({ tags: Array.from({ length: CLINIC_RECORD_LIMITS.tags + 1 }, (_, i) => `t${i}`) })).toMatchObject({ ok: false });
    expect(parseClinicRecord({ text: 'x'.repeat(CLINIC_RECORD_LIMITS.text + 1) })).toMatchObject({ ok: false });
    expect(parseClinicRecord({ follow_ups: [{ text: 'Control', after_months: 0 }] })).toMatchObject({ ok: false });
    expect(parseClinicRecord('a string')).toMatchObject({ ok: false });
    expect(parseClinicRecord(null)).toMatchObject({ ok: false });
  });

  it('keeps every string as text on one line where it is one, with no control characters', () => {
    const parsed = parseClinicRecord({ title: '  Control\n\u0007dinte  36 ', fields: [{ label: 'Note', value: 'one\r\ntwo\u0000' }] });
    expect(parsed).toEqual({ ok: true, record: { title: 'Control dinte 36', fields: [{ label: 'Note', value: 'one\ntwo' }] } });
  });

  it('leaves out every control and format character, not only the first thirty-two: a direction override or a zero-width space shows nothing', () => {
    // U+202E turns the text after it right to left; U+200B, U+2066 and U+FEFF are invisible; U+0085 is a C1 control.
    const parsed = parseClinicRecord({ title: 'Control\u202e 63 tnid', fields: [{ label: 'Dia\u200bgnostic', value: 'Carie\u2066 36\u0085\nobturată\ufeff' }] });
    expect(parsed).toEqual({ ok: true, record: { title: 'Control 63 tnid', fields: [{ label: 'Dia gnostic', value: 'Carie 36\nobturată' }] } });
  });

  it('is read back from where it was kept, and nothing is read from a value that no longer checks', () => {
    expect(storedClinicRecord(JSON.stringify({ title: 'Control' }))).toEqual({ title: 'Control' });
    expect(storedClinicRecord('{not json')).toBeNull();
    expect(storedClinicRecord(JSON.stringify({ title: 1 }))).toBeNull();
    expect(storedClinicRecord(null)).toBeNull();
  });

  it('is written out as text, a line each, for a visit sent as a record alone', () => {
    const text = clinicRecordText({ title: 'Control, dinte 36', date: '2026-11-20', provider: 'Clinica Exemplu Dent', fields: [{ label: 'Diagnostic', value: 'Carie simplă 36' }], measurements: [{ name: 'Glicemie', value: '92', unit: 'mg/dL', ref_low: '70', ref_high: '100' }], text: 'Note.' });
    expect(text.split('\n')).toEqual(['Control, dinte 36', 'Clinica Exemplu Dent, 2026-11-20', '', 'Diagnostic: Carie simplă 36', '', 'Glicemie: 92 mg/dL (70–100)', '', 'Note.']);
    // A follow-up's months are said as months, not a bare number.
    expect(clinicRecordText({ follow_ups: [{ text: 'Control', after_months: 6 }, { text: 'Detartraj', after_months: 1 }, { text: 'Radiografie', on_date: '2027-05-20' }] }).split('\n'))
      .toEqual(['Visit', '', 'Control (in 6 months)', 'Detartraj (in 1 month)', 'Radiografie (2027-05-20)']);
  });
});

describe('a record\'s reading', () => {
  const model: ExtractionResult = {
    language: 'ro', title: 'Alt titlu', doc_date: '2026-01-01', provider: 'Alt cabinet', doc_type: 'other', ai_summary: 'Rezumat.',
    suggested_tags: ['Dentist', 'sensibilitate'], doctors: [{ name: 'IOANA EXEMPLU', specialty: null, role: 'author' }, { name: 'Mihai Exemplu', specialty: null, role: 'referrer' }],
    follow_ups: [{ text: 'Revenire la nevoie', page_number: 3 }],
    fields: [{ label: 'diagnostic', value: 'Altceva', source_snippet: 'x', page_number: 4, confidence: 0.5 }, { label: 'Recomandare', value: 'Pastă', source_snippet: 'Pastă', page_number: 4, confidence: 0.9 }],
    measurements: [{ name: 'Glicemie', canonical: 'Glucose', value: '200', unit: 'mg/dL', ref_low: null, ref_high: null, flag: null, date: null, source_snippet: 'x', page_number: 2, confidence: 0.5 }],
  };
  const record = { title: 'Control, dinte 36', date: '2026-11-20', doctors: [{ name: 'Ioana Exemplu' }], fields: [{ label: 'Diagnostic', value: 'Carie simplă 36' }], measurements: [{ name: 'Glicemie', value: '92' }], tags: ['dentist'] };

  it('is the record alone when nothing was read, on the document\'s first page, as the clinic\'s own values', () => {
    const r = readingOfRecord(record, 3, null);
    expect(r).toMatchObject({ title: 'Control, dinte 36', doc_date: '2026-11-20', provider: null, doc_type: 'consultation_note', ai_summary: '', suggested_tags: ['dentist'] });
    expect(r.fields).toEqual([{ label: 'Diagnostic', value: 'Carie simplă 36', group: null, source_snippet: 'Carie simplă 36', page_number: 3, confidence: 1 }]);
  });

  it('adds what the model read where the clinic said nothing, and never over what it said', () => {
    const r = readingOfRecord(record, 3, model);
    expect(r).toMatchObject({ title: 'Control, dinte 36', doc_date: '2026-11-20', provider: 'Alt cabinet', doc_type: 'other', ai_summary: 'Rezumat.', language: 'ro' });
    expect(r.fields.map(f => `${f.label}: ${f.value} p${f.page_number}`)).toEqual(['Diagnostic: Carie simplă 36 p3', 'Recomandare: Pastă p3']);
    expect(r.measurements.map(m => m.value)).toEqual(['92']);
    expect(r.doctors.map(d => d.name)).toEqual(['Ioana Exemplu', 'Mihai Exemplu']);
    expect(r.suggested_tags).toEqual(['dentist', 'sensibilitate']);
    expect(r.follow_ups).toEqual([{ text: 'Revenire la nevoie', page_number: 3 }]);
  });
});
