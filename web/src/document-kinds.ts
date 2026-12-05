import { cleanSpecialty } from 'spine-core/doctors';
import { specialtyKey } from 'spine-core/specialties';
import { INVESTIGATIONS, investigationsOf, type Investigation } from 'spine-core/investigations';
import { msg } from './i18n';
import { SPECIALTY_NAMES } from './specialty-names';

/**
 * What a list of documents is narrowed to: each type chosen, with what is chosen within it (what an investigation is, the specialty a consultation was in); none within a type is all of
 * it, and no type is everything. Several of each can be chosen: the urology consultations with the ECGs and the MRIs.
 */
export type Kind = Record<string, string[]>;
/** A consultation no specialty was read from: a choice of its own among the specialties, so their numbers add up to the type's. */
export const NO_SPECIALTY = '-';
/** `short` is the name a phone has room for, where the full one is long. */
export interface Choice { key: string; label: string; count: number; short?: string; /** Its documents are of more than one kind, so its button opens a list of them. */ divides?: boolean }
export interface Kinded { doc_type: string | null; title: string | null; modality?: string | null; specialty?: string | null; filed_under?: string | null }

/** Each type by its plural, in the order a reader looks for them. */
const SHORT: Record<string, string> = { lab_result: msg('Lab') };
const TYPES: Array<[string, string]> = [
  ['consultation_note', msg('Consultations')], ['lab_result', msg('Lab results')], ['imaging', msg('Investigations')], ['prescription', msg('Prescriptions')],
  ['discharge_note', msg('Discharge notes')], ['vaccination', msg('Vaccinations')], ['other', msg('Other')],
];
const INVESTIGATION_NAMES: Record<Investigation, string> = {
  ecg: msg('ECG'), ultrasound: msg('Ultrasound'), xray: msg('X-ray'), ct: msg('CT'), mri: msg('MRI'), endoscopy: msg('Endoscopy'), other: msg('Other'),
};
const fold = (text: string): string => text.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

/**
 * What a consultation is filed under: the specialty of Spine's list the reading placed it in (its own field), else the one its doctor's stamp is a wording of, else the words
 * themselves as they are shown. The stamp is not changed by this: it is what the doctor's line says, and this is only what a list is narrowed by.
 */
const filedUnder = (doc: Kinded): string | null => specialtyKey(doc.filed_under) ?? specialtyKey(doc.specialty);
const writtenAs = (doc: Kinded): string | null => doc.filed_under?.trim() || doc.specialty?.trim() || null;
const subsOf = (doc: Kinded, specialtyOf: (s: string) => string): string[] =>
  doc.doc_type === 'imaging' ? investigationsOf(doc)
    : doc.doc_type === 'consultation_note' ? [filedUnder(doc) ?? (writtenAs(doc) ? fold(specialtyOf(writtenAs(doc)!)) : NO_SPECIALTY)]
    : [];

/**
 * A consultation's `specialty` field as a page shows it: the interface's own name for it where the reading placed it on the list (it is kept in English, and is no
 * translation's to make); null for any other field or value, which is shown as it is.
 */
export const listedField = (field: { label: string; value: string }, t: (s: string) => string): string | null => {
  const key = field.label === 'specialty' ? specialtyKey(field.value) : null;
  return key && SPECIALTY_NAMES[key] ? t(SPECIALTY_NAMES[key]) : null;
};

/** A type that does not divide, pressed: chosen, or no longer. */
export function toggleType(kind: Kind, type: string): Kind {
  const { [type]: was, ...rest } = kind;
  return was ? rest : { ...kind, [type]: [] };
}

/**
 * A line of a type's list, pressed (`sub` '' is its "All"). All is the type whole, and pressed again the type is no longer chosen; a kind pressed while All is ticked is that kind alone;
 * the last one unticked leaves the type, and every one of `all` ticked is All.
 */
export function toggleSub(kind: Kind, type: string, sub: string, all: string[]): Kind {
  const { [type]: was, ...rest } = kind;
  if (sub === '') return was && was.length === 0 ? rest : { ...kind, [type]: [] };
  const now = !was ? [sub] : was.includes(sub) ? was.filter(k => k !== sub) : [...was, sub];
  if (was && now.length === 0) return rest;
  return { ...kind, [type]: all.every(k => now.includes(k)) ? [] : now };
}

/**
 * The choices a list offers and what they leave of it. Only what the list holds is offered, and a row of one choice is none. A choice the list no longer has (a search was
 * typed, another filter was set) counts as not made. `subs` is what each type that divides divides into.
 */
export function narrow<D extends Kinded>(docs: D[], chosen: Kind, t: (s: string) => string, shownAs: (s: string) => string): { types: Choice[]; subs: Record<string, Choice[]>; kind: Kind; shown: D[] } {
  // One read before grades were left out of a specialty is cleaned here.
  const specialtyOf = (s: string) => { const name = cleanSpecialty(shownAs(s)) ?? s; return name.charAt(0).toUpperCase() + name.slice(1); };
  const subs: Record<string, Choice[]> = {};
  for (const [type] of TYPES) {
    const names = new Map<string, string>();
    const counts = new Map<string, number>();
    for (const d of docs) if (d.doc_type === type) for (const key of subsOf(d, specialtyOf)) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (!names.has(key)) names.set(key, type === 'imaging' ? t(INVESTIGATION_NAMES[key as Investigation]) : key === NO_SPECIALTY ? t(msg('No specialty')) : SPECIALTY_NAMES[key] ? t(SPECIALTY_NAMES[key]) : specialtyOf(writtenAs(d)!));
    }
    // Investigations in their own order; specialties by name, with the consultations that have none last.
    const order = (key: string) => (type === 'imaging' ? INVESTIGATIONS.indexOf(key as Investigation) : key === NO_SPECIALTY ? 1 : 0);
    const all = [...counts].map(([key, count]) => ({ key, label: names.get(key)!, count })).sort((a, b) => order(a.key) - order(b.key) || a.label.localeCompare(b.label));
    // A type divides when its documents are of more than one kind (or specialty): its button then opens that list.
    if (all.length > 1) subs[type] = all;
  }
  const found: Choice[] = TYPES.map(([key, label]) => ({ key, label: t(label), count: docs.filter(d => d.doc_type === key).length, ...(SHORT[key] ? { short: t(SHORT[key]) } : {}), ...(subs[key] ? { divides: true } : {}) })).filter(c => c.count > 0);
  const types = found.length > 1 ? found : [];
  const kind: Kind = {};
  for (const c of types) {
    const within = chosen[c.key];
    if (!within) continue;
    const has = within.filter(k => subs[c.key]?.some(s => s.key === k));
    kind[c.key] = has.length === subs[c.key]?.length ? [] : has;
  }
  const any = Object.keys(kind).length > 0;
  const shown = any ? docs.filter(d => { const within = kind[d.doc_type ?? '']; return !!within && (within.length === 0 || subsOf(d, specialtyOf).some(k => within.includes(k))); }) : docs;
  return { types, subs: types.length > 0 ? subs : {}, kind, shown };
}
