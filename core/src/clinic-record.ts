import { z } from 'zod';
import { DOC_TYPES, DOCTOR_ROLES } from './llm/types.js';
import type { ExtractionResult } from './types.js';

/**
 * A visit's record: what a clinic's app may send with a file of a visit, or in place of one (docs/integrations.md, step 4). Its values are the
 * fields Spine keeps for any document, kept as the clinic sent them, so the file is not read by a model; only the free text (`text`, the doctor's
 * notes) is, and what the model finds there is added where the clinic said nothing. It is signed data from outside: every string is bounded,
 * stripped of control characters, and kept and shown as text; anything not in the guide is refused, not ignored, so a clinic's mistake is
 * found when it is made. The patient's device checks it when it opens the delivery (`web/src/crypto/inbox.ts`), and the core again when it is kept.
 */

/** One line: control and format characters (bidirectional overrides, zero-width ones) and line breaks become spaces, and the ends are trimmed. */
const line = (max: number) => z.string().max(max * 2).transform(s => s.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim()).pipe(z.string().min(1).max(max));
/** Text of several lines: line breaks and tabs stay, every other control or format character goes. */
const prose = (max: number) => z.string().max(max * 2).transform(s => s.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, '').trim()).pipe(z.string().min(1).max(max));
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(d => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), 'not a calendar date');

export const CLINIC_RECORD_LIMITS = { doctors: 10, fields: 100, measurements: 300, follow_ups: 20, tags: 20, text: 20_000, summary: 4_000 } as const;

export const clinicRecordSchema = z.strictObject({
  doc_type: z.enum(DOC_TYPES).optional(),
  title: line(200).optional(),
  date: isoDate.optional(),
  provider: line(200).optional(),
  language: z.string().regex(/^[a-z]{2}$/).optional(),
  summary: prose(CLINIC_RECORD_LIMITS.summary).optional(),
  doctors: z.array(z.strictObject({
    name: line(200),
    specialty: line(100).optional(),
    code: line(40).optional(),
    role: z.enum(DOCTOR_ROLES).optional(),
  })).max(CLINIC_RECORD_LIMITS.doctors).optional(),
  fields: z.array(z.strictObject({ label: line(100), value: prose(2_000) })).max(CLINIC_RECORD_LIMITS.fields).optional(),
  measurements: z.array(z.strictObject({
    name: line(200),
    value: line(100),
    unit: line(40).optional(),
    ref_low: line(40).optional(),
    ref_high: line(40).optional(),
    flag: z.enum(['low', 'high', 'normal']).optional(),
    date: isoDate.optional(),
  })).max(CLINIC_RECORD_LIMITS.measurements).optional(),
  follow_ups: z.array(z.strictObject({
    text: line(500),
    after_months: z.number().int().min(1).max(120).optional(),
    on_date: isoDate.optional(),
  })).max(CLINIC_RECORD_LIMITS.follow_ups).optional(),
  tags: z.array(line(60)).max(CLINIC_RECORD_LIMITS.tags).optional(),
  text: prose(CLINIC_RECORD_LIMITS.text).optional(),
});

export type ClinicRecord = z.infer<typeof clinicRecordSchema>;

/** A record as sent, checked: the record with its strings made safe, or the first thing wrong with it, by its path (`fields.2.label`). */
export function parseClinicRecord(value: unknown): { ok: true; record: ClinicRecord } | { ok: false; why: string } {
  const parsed = clinicRecordSchema.safeParse(value);
  if (parsed.success) return { ok: true, record: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, why: `${issue?.path.join('.') || 'record'}: ${issue?.message ?? 'not a record'}` };
}

/** The sender's name as the device gives it (the inbox's name): one line of 200 characters at most, or none. */
/** A visit's key, '<inbox id>/<delivery id>' (each 8 to 64 characters of `A-Za-z0-9_-`): what a file records of the visit it came in, and what a correction names. Anything else is none. */
export function cleanVisitKey(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,64}\/[A-Za-z0-9_-]{8,64}$/.test(value) ? value : null;
}

export function cleanSender(value: unknown): string | null {
  const parsed = line(200).safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A record kept with an upload, read back; null for an upload with none, or one that no longer checks. */
export function storedClinicRecord(json: string | null | undefined): ClinicRecord | null {
  if (!json) return null;
  try {
    const parsed = parseClinicRecord(JSON.parse(json));
    return parsed.ok ? parsed.record : null;
  } catch {
    return null;
  }
}

/** The record as plain text, a heading and a line each: the pages of a visit the clinic sent as a record alone, so it has an original to look at, share and print. */
export function clinicRecordText(record: ClinicRecord): string {
  const out: string[] = [];
  const add = (s: string) => out.push(s);
  add(record.title ?? 'Visit');
  if (record.provider || record.date) add([record.provider, record.date].filter(Boolean).join(', '));
  for (const d of record.doctors ?? []) add([d.name, d.specialty, d.code].filter(Boolean).join(', '));
  if (record.summary) { add(''); add(record.summary); }
  if (record.fields?.length) { add(''); for (const f of record.fields) add(`${f.label}: ${f.value}`); }
  if (record.measurements?.length) {
    add('');
    for (const m of record.measurements) {
      const range = m.ref_low || m.ref_high ? ` (${m.ref_low ?? ''}–${m.ref_high ?? ''})` : '';
      add(`${m.name}: ${m.value}${m.unit ? ` ${m.unit}` : ''}${range}${m.date ? `, ${m.date}` : ''}`);
    }
  }
  if (record.text) { add(''); add(record.text); }
  if (record.follow_ups?.length) {
    add('');
    for (const f of record.follow_ups) add(`${f.text}${f.on_date ? ` (${f.on_date})` : f.after_months ? ` (in ${f.after_months} ${f.after_months === 1 ? 'month' : 'months'})` : ''}`);
  }
  return out.join('\n');
}

/** What the record says, in the shape a reading has, on the document's first page: confidence 1, since it is the clinic's own value, not a guess. */
export function recordExtraction(record: ClinicRecord, pageNumber: number): ExtractionResult {
  return {
    language: record.language ?? null,
    title: record.title ?? null,
    doc_date: record.date ?? null,
    provider: record.provider ?? null,
    doc_type: record.doc_type ?? 'consultation_note',
    ai_summary: record.summary ?? '',
    summary_by: record.summary ? 'clinic' : null,
    suggested_tags: record.tags ?? [],
    doctors: (record.doctors ?? []).map(d => ({ name: d.name, specialty: d.specialty ?? null, code: d.code ?? null, role: d.role ?? 'author' })),
    follow_ups: (record.follow_ups ?? []).map(f => ({ text: f.text, after_months: f.after_months ?? null, on_date: f.on_date ?? null, page_number: pageNumber })),
    fields: (record.fields ?? []).map(f => ({ label: f.label, value: f.value, group: null, source_snippet: f.value, page_number: pageNumber, confidence: 1 })),
    measurements: (record.measurements ?? []).map(m => ({
      name: m.name, canonical: m.name, value: m.value, unit: m.unit ?? null, ref_low: m.ref_low ?? null, ref_high: m.ref_high ?? null,
      flag: m.flag ?? null, date: m.date ?? null, source_snippet: `${m.name} ${m.value}`, page_number: pageNumber, confidence: 1,
    })),
  };
}

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The document's reading: the record, with what the model read from its free text added. Where the clinic gave a value, the clinic's stands; the
 * model's fills what it left out, and adds the doctors, fields, results, follow-ups and tags the clinic did not name. `model` is null when no text
 * was read. Everything sits on the document's first page: the text the model read is the record's, not a page of the file.
 */
export function readingOfRecord(record: ClinicRecord, pageNumber: number, model: ExtractionResult | null): ExtractionResult {
  const fromRecord = recordExtraction(record, pageNumber);
  if (!model) return fromRecord;
  const doctors = new Set(fromRecord.doctors.map(d => fold(d.name)));
  const labels = new Set(fromRecord.fields.map(f => fold(f.label)));
  const tests = new Set(fromRecord.measurements.map(m => fold(m.name)));
  const tags = new Set(fromRecord.suggested_tags.map(fold));
  const followUps = new Set((fromRecord.follow_ups ?? []).map(f => fold(f.text)));
  const onPage = <T extends { page_number?: number | null }>(x: T): T => ({ ...x, page_number: pageNumber });
  return {
    language: record.language ?? model.language ?? null,
    title: record.title ?? model.title,
    doc_date: record.date ?? model.doc_date,
    provider: record.provider ?? model.provider,
    doc_type: record.doc_type ?? model.doc_type,
    ai_summary: record.summary ?? model.ai_summary,
    summary_by: record.summary ? 'clinic' : null,
    suggested_tags: [...fromRecord.suggested_tags, ...model.suggested_tags.filter(t => !tags.has(fold(t)))],
    doctors: [...fromRecord.doctors, ...model.doctors.filter(d => !doctors.has(fold(d.name)))],
    follow_ups: [...(fromRecord.follow_ups ?? []), ...(model.follow_ups ?? []).filter(f => !followUps.has(fold(f.text))).map(onPage)],
    fields: [...fromRecord.fields, ...model.fields.filter(f => !labels.has(fold(f.label))).map(onPage)],
    measurements: [...fromRecord.measurements, ...model.measurements.filter(m => !tests.has(fold(m.name)) && !tests.has(fold(m.canonical))).map(onPage)],
  };
}
