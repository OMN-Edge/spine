import { cleanSpecialty } from 'spine-core/doctors';
import { INVESTIGATIONS, investigationsOf, type Investigation } from 'spine-core/investigations';
import { msg } from './i18n';

/** What a list of documents is narrowed by: its type, and within it what an investigation is (an ECG, an MRI) or the specialty a consultation was in. */
export interface Kind { type: string; sub: string }
/** `short` is the name a phone has room for, where the full one is long. */
export interface Choice { key: string; label: string; count: number; short?: string; /** Its documents are of more than one kind, so its button opens a list of them. */ divides?: boolean }
export interface Kinded { doc_type: string | null; title: string | null; modality?: string | null; specialty?: string | null }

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

/** The specialties are told apart as they are shown, so "Cardiologie" on one paper and "cardiology" on another are one choice. */
const subsOf = (doc: Kinded, specialtyOf: (s: string) => string): string[] =>
  doc.doc_type === 'imaging' ? investigationsOf(doc) : doc.doc_type === 'consultation_note' && doc.specialty ? [fold(specialtyOf(doc.specialty))] : [];

/**
 * The choices a list offers and what they leave of it. Only what the list holds is offered, and a row of one choice is none. A choice the list no longer has (a search was
 * typed, another filter was set) counts as not made.
 */
export function narrow<D extends Kinded>(docs: D[], chosen: Kind, t: (s: string) => string, shownAs: (s: string) => string): { types: Choice[]; subs: Choice[]; kind: Kind; shown: D[] } {
  // One read before grades were left out of a specialty is cleaned here.
  const specialtyOf = (s: string) => { const name = cleanSpecialty(shownAs(s)) ?? s; return name.charAt(0).toUpperCase() + name.slice(1); };
  // A type divides when its documents are of more than one kind (or specialty): its button then opens that list.
  const divides = (key: string) => new Set(docs.filter(d => d.doc_type === key).flatMap(d => subsOf(d, specialtyOf))).size > 1;
  const types: Choice[] = TYPES.map(([key, label]) => ({ key, label: t(label), count: docs.filter(d => d.doc_type === key).length, ...(SHORT[key] ? { short: t(SHORT[key]) } : {}), ...(divides(key) ? { divides: true } : {}) })).filter(c => c.count > 0);
  const type = types.length > 1 && types.some(c => c.key === chosen.type) ? chosen.type : '';
  const among = type ? docs.filter(d => d.doc_type === type) : docs;
  const names = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const d of type ? among : []) for (const key of subsOf(d, specialtyOf)) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (!names.has(key)) names.set(key, type === 'imaging' ? t(INVESTIGATION_NAMES[key as Investigation]) : specialtyOf(d.specialty!));
  }
  const order = (key: string) => (type === 'imaging' ? INVESTIGATIONS.indexOf(key as Investigation) : 0);
  const all = [...counts].map(([key, count]) => ({ key, label: names.get(key)!, count })).sort((a, b) => order(a.key) - order(b.key) || a.label.localeCompare(b.label));
  const subs = all.length > 1 ? all : [];
  const sub = subs.some(c => c.key === chosen.sub) ? chosen.sub : '';
  return { types: types.length > 1 ? types : [], subs, kind: { type, sub }, shown: sub ? among.filter(d => subsOf(d, specialtyOf).includes(sub)) : among };
}
