import { useEffect, useState } from 'react';
import { api, type Document, type DocumentTypeGuide } from '../api';
import { useI18n } from '../i18n';
import type { DoctorChoice, DraftDoctor } from './DoctorsPanel';
import { draftDoctor } from './DoctorsPanel';
import { draftMeasurement, type DraftMeasurement } from './MeasurementsPanel';

/** One row of the fields' form. */
export interface DraftField {
  /** Stable while editing: the field's id, or a made-up one for a new row. */
  key: string;
  id?: string;
  label: string;
  value: string;
  page_id: string;
  removed: boolean;
}

/** Everything the review form edits, saved together by Done. */
export interface Draft {
  title: string;
  doc_date: string;
  provider: string;
  doc_type: string;
  ai_summary: string;
  user_notes: string;
  language: string;
  tags: string;
  fields: DraftField[];
  measurements: DraftMeasurement[];
  doctors: DraftDoctor[];
}

const draftOf = (doc: Document): Draft => ({
  title: doc.title ?? '',
  doc_date: doc.doc_date ?? '',
  provider: doc.provider ?? '',
  doc_type: doc.doc_type ?? 'other',
  ai_summary: doc.ai_summary ?? '',
  user_notes: doc.user_notes ?? '',
  language: doc.language ?? '',
  tags: (doc.tags ?? []).join(', '),
  fields: (doc.fields ?? []).map(f => ({ key: f.id, id: f.id, label: f.label, value: f.value, page_id: f.page_id, removed: false })),
  measurements: (doc.measurements ?? []).map(draftMeasurement),
  doctors: (doc.doctors ?? []).map(draftDoctor),
});

export const parseTags = (text: string) => [...new Set(text.split(',').map(t => t.trim()).filter(Boolean))];

/**
 * The owner's edit of a document (Review): the draft, non-null exactly while editing, its setters, and Done, which saves it all in one go, marks the document
 * reviewed and reads it again. While editing it offers what the person may want to pick from: the doctors already in the directory, the tags, the
 * clinics and what each type of document usually holds; if any of those cannot be had, editing works without it.
 */
export function useDocumentDraft() {
  const { t } = useI18n();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [knownDoctors, setKnownDoctors] = useState<DoctorChoice[]>([]);
  const [knownTags, setKnownTags] = useState<string[]>([]);
  const [knownProviders, setKnownProviders] = useState<Array<{ name: string; document_count: number }>>([]);
  const [guides, setGuides] = useState<DocumentTypeGuide[]>([]);

  const editing = draft !== null;
  useEffect(() => {
    if (!editing) return;
    api.doctors.list().then(list => setKnownDoctors(list.map(d => ({ id: d.id, name: d.name, specialty: d.specialty, license_code: d.license_code })))).catch(() => {});
    api.tags.list().then(list => setKnownTags(list.map(x => x.name))).catch(() => {});
    api.providers.list().then(setKnownProviders).catch(() => {});
    api.documentTypes().then(setGuides).catch(() => {});
  }, [editing]);

  const set = (patch: Partial<Draft>) => setDraft(d => (d ? { ...d, ...patch } : d));
  const setField = (key: string, patch: Partial<DraftField>) =>
    setDraft(d => (d ? { ...d, fields: d.fields.map(f => (f.key === key ? { ...f, ...patch } : f)) } : d));
  const addField = (pageId: string) =>
    setDraft(d => (d ? { ...d, fields: [...d.fields, { key: `new-${Date.now()}-${d.fields.length}`, label: '', value: '', page_id: pageId, removed: false }] } : d));
  const restoreFields = () => setDraft(d => (d ? { ...d, fields: d.fields.map(f => ({ ...f, removed: false })) } : d));
  const setMeasurement = (key: string, patch: Partial<DraftMeasurement>) =>
    setDraft(d => (d ? { ...d, measurements: d.measurements.map(m => (m.key === key ? { ...m, ...patch } : m)) } : d));
  const addMeasurement = (pageId: string) =>
    setDraft(d => (d ? {
      ...d,
      measurements: [...d.measurements, {
        key: `new-${Date.now()}-${d.measurements.length}`, name: '', canonical: '', value: '', unit: '', ref_low: '', ref_high: '',
        taken_on: d.doc_date, page_id: pageId, removed: false,
      }],
    } : d));
  const setDoctor = (key: string, patch: Partial<DraftDoctor>) =>
    setDraft(d => (d ? { ...d, doctors: d.doctors.map(x => (x.key === key ? { ...x, ...patch } : x)) } : d));
  const addDoctor = () =>
    setDraft(d => (d ? { ...d, doctors: [...d.doctors, { key: `new-${Date.now()}-${d.doctors.length}`, name: '', specialty: '', role: 'author' }] } : d));
  const removeDoctor = (key: string) => setDraft(d => (d ? { ...d, doctors: d.doctors.filter(x => x.key !== key) } : d));

  /** Starts editing what is on the page now. */
  const start = (from: Document) => { setError(''); setNotice(''); setDraft(draftOf(from)); };
  const discard = () => { setError(''); setDraft(null); };
  /** Forgets the draft and what was said about it: another document was opened. */
  const reset = () => { setDraft(null); setNotice(''); setError(''); };

  /** Saves the draft over `doc`, then reads it again (`load`). */
  const done = async (doc: Document, load: () => Promise<unknown>) => {
    if (!draft) return;
    const fields = doc.fields ?? [];
    const kept = draft.fields.filter(f => !f.removed);
    // A blank new row is just an unused row; a half-filled one, or a blanked existing field, is a mistake.
    const rows = kept.filter(f => f.id || f.label.trim() || f.value.trim());
    if (rows.some(f => !f.label.trim() || !f.value.trim())) {
      setError(t('Every field needs both a label and a value. Remove a field you do not want.'));
      return;
    }
    const measurements = doc.measurements ?? [];
    const keptM = draft.measurements.filter(m => !m.removed && (m.id || m.name.trim() || m.value.trim()));
    if (keptM.some(m => !m.name.trim() || !m.value.trim())) {
      setError(t('Every measurement needs both a test name and a value. Remove one you do not want.'));
      return;
    }
    const originalM = new Map(measurements.map(m => [m.id, draftMeasurement(m)]));
    const asInput = (m: DraftMeasurement) => ({
      name: m.name.trim(), canonical: m.canonical, value: m.value.trim(), unit: m.unit.trim() || null,
      ref_low: m.ref_low.trim() || null, ref_high: m.ref_high.trim() || null, taken_on: m.taken_on || null,
    });
    const changedM = (m: DraftMeasurement) => {
      const o = originalM.get(m.id!)!;
      return JSON.stringify(asInput(m)) !== JSON.stringify(asInput({ ...o, canonical: m.canonical }));
    };

    const keptD = draft.doctors.filter(d => d.name.trim());
    const doctorList = (list: Array<{ name: string; specialty: string | null | ''; role: string }>) =>
      JSON.stringify(list.map(d => [d.name.trim(), d.specialty || null, d.role]));
    const doctorsChanged = doctorList(keptD) !== doctorList(doc.doctors ?? []);

    const original = new Map(fields.map(f => [f.id, f]));
    setSaving(true);
    setError('');
    try {
      await api.documents.update(doc.id, {
        title: draft.title,
        doc_date: draft.doc_date,
        provider: draft.provider,
        doc_type: draft.doc_type,
        ai_summary: draft.ai_summary,
        user_notes: draft.user_notes,
        language: draft.language || null,
        tags: parseTags(draft.tags),
        reviewed: true,
        measurements: {
          update: keptM.filter(m => m.id && changedM(m)).map(m => ({ id: m.id!, ...asInput(m) })),
          remove: draft.measurements.filter(m => m.removed && m.id).map(m => m.id!),
          add: keptM.filter(m => !m.id).map(m => ({ ...asInput(m), page_id: m.page_id })),
        },
        ...(doctorsChanged ? { doctors: keptD.map(d => ({ ...(d.id ? { id: d.id } : {}), ...(d.isNew ? { new: true } : {}), name: d.name.trim(), specialty: d.specialty.trim() || null, role: d.role })) } : {}),
        fields: {
          update: rows
            .filter(f => f.id && (original.get(f.id)!.label !== f.label.trim() || original.get(f.id)!.value !== f.value.trim()))
            .map(f => ({ id: f.id!, label: f.label.trim(), value: f.value.trim() })),
          remove: draft.fields.filter(f => f.removed && f.id).map(f => f.id!),
          add: rows.filter(f => !f.id).map(f => ({ label: f.label.trim(), value: f.value.trim(), page_id: f.page_id })),
        },
      });
      await load();
      setDraft(null);
      setNotice(t('Saved, and marked as reviewed.'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not save'));
    } finally {
      setSaving(false);
    }
  };

  return {
    draft, editing, saving, error, notice, start, discard, reset, done,
    set, setField, addField, restoreFields, setMeasurement, addMeasurement, setDoctor, addDoctor, removeDoctor,
    known: { doctors: knownDoctors, tags: knownTags, providers: knownProviders, guides },
  };
}
