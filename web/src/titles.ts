import { msg } from './i18n';

/**
 * How a document is named everywhere in the UI: its title (printed on it, or generated
 * when it was read), or failing that its type and provider. Never the upload's file name,
 * which is usually a scanner's "scan_0042.pdf" and says nothing about the contents.
 */
/**
 * What a field is called on screen. The stored label is the machine key the model was asked to use
 * (`reason_for_visit`), which search and grouping rely on; this is only how it is shown. A label that is
 * not here (the model may invent one, or the owner typed one) is shown as written, with underscores
 * read as spaces.
 */
export const FIELD_NAMES: Record<string, string> = {
  report_number: 'Report number', service: 'Service', specialty: 'Specialty',
  reason_for_visit: 'Reason for visit', symptoms: 'Symptoms', examination: 'Examination',
  family_history: 'Family history', personal_history: 'Personal history', allergies: 'Allergies', habits: 'Habits',
  current_treatment: 'Current treatment', investigations: 'Investigations',
  diagnosis: 'Diagnosis', diagnosis_code: 'Diagnosis code (ICD)', diagnosis_uncoded: 'Diagnosis without a code',
  recommended_tests: 'Recommended tests', recommended_vaccines: 'Recommended vaccines',
  prevention: 'Prevention', recommended_medication: 'Recommended medication',
  lifestyle_advice: 'Lifestyle advice', follow_up: 'Follow-up',
  lab: 'Laboratory', sample_date: 'Sample date', specimen: 'Specimen', fasting: 'Fasting', comment: 'Comment',
  valid_until: 'Valid until', drug: 'Drug', dose: 'Dose', frequency: 'Frequency', duration: 'Duration', instructions: 'Instructions',
  vaccine: 'Vaccine', date: 'Date', dose_number: 'Dose number', lot: 'Lot', site: 'Site',
  modality: 'Modality', body_part: 'Body part', findings: 'Findings', impression: 'Impression',
  comparison: 'Comparison', recommendation: 'Recommendation',
  admission_date: 'Admission date', discharge_date: 'Discharge date', procedure: 'Procedure',
  discharge_drug: 'Drug at discharge', discharge_dose: 'Dose at discharge', discharge_frequency: 'Frequency at discharge',
  summary: 'Summary',
};

/** Looks an English string up in the reader's language (the `t` of useI18n); without one, English as written. */
export type Translate = (english: string) => string;
const asWritten: Translate = english => english;

export function fieldName(label: string, t: Translate = asWritten): string {
  if (FIELD_NAMES[label]) return t(FIELD_NAMES[label]);
  if (!label.includes('_')) return label;
  const spaced = label.replace(/_+/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const LABEL_OF_NAME = new Map(Object.entries(FIELD_NAMES).map(([label, name]) => [name.toLowerCase(), label]));

/** What the owner typed in the label box, back to the key it stands for; anything else is kept as typed. */
export function labelFromName(typed: string): string {
  return LABEL_OF_NAME.get(typed.trim().toLowerCase()) ?? typed;
}

/**
 * Fields a reader of a translation must check against the original (FR-TR-03): allergies, the medicines and their doses.
 * A wrong word here is the kind of error that harms; the rest of the page is context.
 */
const CRITICAL_FIELDS = /^(allerg|drug|dose|frequency|duration|discharge_drug|discharge_dose|discharge_frequency|current_treatment|recommended_medication|medication)/;
export const isCriticalField = (label: string): boolean => CRITICAL_FIELDS.test(label);

/** A value this long, or with line breaks, is shown under its name as a section instead of beside it. */
const SECTION_LENGTH = 60;
export const isSection = (value: string): boolean => value.length > SECTION_LENGTH || value.includes('\n');

/** Fields whose value is a list the model joined with semicolons. */
const SEMICOLON_LISTS = new Set(['recommended_tests', 'recommended_vaccines', 'recommended_medication', 'current_treatment']);

/**
 * A long value as lines, for reading: a numbered list ("1, … 2, …") one item per line, a joined list one
 * entry per line, and the model's own line breaks kept. Display only; the stored value is not changed.
 */
export function valueLines(label: string, value: string): string[] {
  let text = value.trim();
  if (/^1[.,)]\s/.test(text)) text = text.replace(/\s+(?=\d{1,2}[.,)]\s)/g, '\n');
  if (SEMICOLON_LISTS.has(label)) text = text.replace(/\s*;\s*/g, '\n');
  return text.split('\n').map(line => line.trim()).filter(Boolean);
}

export const DOC_TYPE_NAMES: Record<string, string> = {
  lab_result: 'Lab result',
  discharge_note: 'Discharge note',
  vaccination: 'Vaccination',
  imaging: 'Investigation',
  prescription: 'Prescription',
  consultation_note: 'Consultation',
  other: 'Document',
};

export interface Nameable {
  title?: string | null;
  doc_type?: string | null;
  provider?: string | null;
}

export function documentTitle(doc: Nameable, t: Translate = asWritten): string {
  if (doc.title?.trim()) return doc.title.trim();
  const type = t((doc.doc_type && DOC_TYPE_NAMES[doc.doc_type]) || 'Document');
  return doc.provider ? `${type} · ${doc.provider}` : type;
}

/**
 * A title as a list shows it: one printed in capitals ("REȚETĂ MEDICALĂ") in sentence case, so a list of them does not shout. The stored
 * title is not changed; a short one (an acronym such as "RMN") is left as it is.
 */
export function listTitle(title: string, locale?: string): string {
  const calm = (text: string) => {
    if (text.length <= 4 || !/\p{Lu}/u.test(text) || /\p{Ll}/u.test(text)) return text;
    const lower = text.toLocaleLowerCase(locale);
    return lower.charAt(0).toLocaleUpperCase(locale) + lower.slice(1);
  };
  // A printed heading in capitals before what tells the paper apart ("BULETIN DE ANALIZE MEDICALE: Funcție tiroidiană") is calmed too, and so is
  // what follows it when that is in capitals ("Lettera medica: ENDOCRINOLOGIA").
  const colon = title.indexOf(':');
  if (colon <= 0) return calm(title);
  const rest = title.slice(colon + 1);
  const lead = rest.match(/^\s*/)?.[0] ?? '';
  return `${calm(title.slice(0, colon))}:${lead}${calm(rest.slice(lead.length))}`;
}

/** The line under a title: who, what and when, skipping what is unknown. */
export function documentByline(doc: Nameable & { doc_date?: string | null }, t: Translate = asWritten, date: (iso: string) => string = iso => iso): string {
  // The kind as the card's pill and the filters name it: "Other", not the "Document" a title falls back to.
  const kind = doc.doc_type === 'other' ? 'Other' : doc.doc_type ? DOC_TYPE_NAMES[doc.doc_type] ?? doc.doc_type : null;
  return [doc.provider, kind ? t(kind) : null, doc.doc_date ? date(doc.doc_date) : null]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The tags an account starts with, in words (`core/src/tags.ts`). A tag the owner or the model made is the owner's own word and is shown as written; one of these is the app's and
 * follows the reader's language, so a doctor reading German does not see "lungs" beside "Kardiologie".
 */
export const STARTER_TAG_NAMES: Record<string, string> = {
  allergy: msg('Allergy'), chronic: msg('Chronic condition'), vaccine: msg('Vaccine'), medication: msg('Medication'), imaging: msg('Imaging'),
  'follow-up-needed': msg('Follow-up needed'), cardiology: msg('Cardiology'), oncology: msg('Oncology'), lab: msg('Lab results'),
};

/** A tag in the screen's language: a starter tag by the interface's own word, any other by its kept translation (`useTerms().tag`) where one is given; a tag the owner wrote, as written. */
export function tagName(tag: string, t: (english: string) => string, term: (text: string) => string = text => text): string {
  const english = STARTER_TAG_NAMES[tag];
  return english ? t(english) : term(tag);
}

/**
 * Tags as a list offers them: each under the name it is shown by and in that name's order. The value stays the stored name, which is what a
 * document is filtered by, shared by and saved with: one tag has one name, whatever language its owner reads in.
 */
export function tagOptions(names: string[], t: (english: string) => string, term?: (text: string) => string): Array<{ value: string; label: string }> {
  return names.map(name => ({ value: name, label: tagName(name, t, term) })).sort((a, b) => a.label.localeCompare(b.label));
}

type Say = (english: string, values?: Record<string, string | number>) => string;

/** A document's pages in words: "page 3" or "pages 3–5". Where a document has nothing else to be called by. */
export function pageRange(from: number, to: number, t: Say): string {
  return from === to ? t('page {n}', { n: from }) : t('pages {from}–{to}', { from, to });
}

/**
 * The page reference a card shows: only for a document of more than one page, since "p. 1" says nothing about a one-page letter and takes the room of the summary.
 * Null for one page, so a caller leaves it out.
 */
export function pageRef(from: number, to: number, t: Say): string | null {
  return from === to ? null : pageRange(from, to, t);
}
