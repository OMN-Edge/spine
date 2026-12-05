import type { Document, ExtractedField, Page } from '../api';
import { LANGUAGES, languageChoice, useI18n } from '../i18n';
import { DOC_TYPE_NAMES, fieldName, labelFromName, tagOptions } from '../titles';
import { useTerms } from '../useListTitles';
import { ChipPicker, Combobox } from './Combobox';
import { DateInput } from './DateInput';
import OriginalNote from './OriginalNote';
import type { Highlight } from './PageImageOverlay';
import { compactFieldClass as input, labelClass as label } from './ui';
import { parseTags, type Draft, type DraftField } from './useDocumentDraft';

/** The owner's form for the head of a document (Review): its title, date, type, clinic, tags, summary, language and notes. */
export function DocumentReviewForm({ doc, draft, set, knownProviders, knownTags }: {
  doc: Document;
  draft: Draft;
  set: (patch: Partial<Draft>) => void;
  knownProviders: Array<{ name: string; document_count: number }>;
  knownTags: string[];
}) {
  const { t, lang } = useI18n();
  const terms = useTerms();
  return (
    <>
      <h1 className="font-display text-xl font-normal text-gray-900 mb-4">{t('Review')}</h1>
      <OriginalNote documentLanguage={doc.language} />
      <div className="mb-3">
        <label htmlFor="d-title" className={label}>{t('Title')}</label>
        <input id="d-title" className={input} value={draft.title} onChange={e => set({ title: e.target.value })} />
      </div>
      <div className="grid grid-cols-2 gap-3 mb-3">
        <div className="min-w-0">
          <label htmlFor="d-date" className={label}>{t('Date')}</label>
          {/* The same box as a result's date below, so the form writes a date one way (the browser's own box wrote it as 16/09/2025 beside 2025-09-16). */}
          <DateInput id="d-date" className={`${input} block h-[2.125rem] min-w-0`} placeholder="YYYY-MM-DD" value={draft.doc_date} onChange={doc_date => set({ doc_date })} />
        </div>
        <div className="min-w-0">
          <label htmlFor="d-type" className={label}>{t('Type')}</label>
          <Combobox id="d-type" options={Object.entries(DOC_TYPE_NAMES).map(([value, name]) => ({ value, label: t(name) }))} value={draft.doc_type} onChange={v => set({ doc_type: v })} />
        </div>
      </div>
      <div className="mb-3">
        <label htmlFor="d-provider" className={label}>{t('Provider')}</label>
        <Combobox
          id="d-provider" options={knownProviders.map(p => ({ value: p.name, label: p.name, hint: String(p.document_count) }))} value={draft.provider}
          onChange={v => set({ provider: v })} newLabel={name => t('Use “{name}”', { name })}
        />
      </div>
      <div className="mb-3">
        <label htmlFor="d-tags" className={label}>{t('Tags')}</label>
        <ChipPicker
          id="d-tags" options={tagOptions(knownTags, t, terms.tag)} value={parseTags(draft.tags)}
          onChange={list => set({ tags: list.join(', ') })} placeholder={t('Search or add a tag')} newLabel={name => t('Add the tag “{name}”', { name })}
        />
      </div>
      <div className="mb-3">
        <label htmlFor="d-summary" className={label}>{t('Summary')}</label>
        <textarea id="d-summary" rows={4} className={`${input} resize-y`} value={draft.ai_summary} onChange={e => set({ ai_summary: e.target.value })} />
      </div>
      <div className="mb-3">
        <label htmlFor="d-language" className={label}>{t('Written in')}</label>
        <Combobox
          id="d-language" value={draft.language} onChange={v => set({ language: v })}
          options={[{ value: '', label: t('Not known') }, ...LANGUAGES.map(l => ({ value: l.code, label: languageChoice(l.code, lang) }))]}
        />
      </div>
      <div>
        <label htmlFor="d-notes" className={label}>{t('Notes')}</label>
        <textarea id="d-notes" rows={3} className={`${input} resize-y`} placeholder={t('Personal notes…')} value={draft.user_notes} onChange={e => set({ user_notes: e.target.value })} />
      </div>
    </>
  );
}

/**
 * The owner's form for the details read (Review): each one's name (from what this type of document usually holds, or typed) and value, removed with a cross and
 * brought back with Undo, a new one on the page shown. A row focused marks the detail on its page.
 */
export function DraftFieldsEditor({ draft, fields, pages, labels, selectedId, onFocus, setField, onAdd, onRestore }: {
  draft: Draft;
  fields: ExtractedField[];
  pages: Page[];
  /** The names this type of document usually holds. */
  labels: string[];
  selectedId: string | undefined;
  onFocus: (field: Highlight) => void;
  setField: (key: string, patch: Partial<DraftField>) => void;
  onAdd: () => void;
  onRestore: () => void;
}) {
  const { t } = useI18n();
  const options = labels.map(l => ({ value: fieldName(l, t), label: fieldName(l, t) }));
  return (
    <>
      <ul className="space-y-2">
        {draft.fields.filter(f => !f.removed).map(f => {
          const source = fields.find(x => x.id === f.id);
          const lit = !!source && selectedId === source.id;
          return (
            <li
              key={f.key}
              onFocus={() => source && onFocus(source)}
              className={`p-2 rounded-lg border transition-colors ${lit ? 'bg-yellow-50 border-yellow-200' : 'border-transparent hover:bg-gray-50'}`}
            >
              <div className="flex items-center gap-2 mb-1">
                <Combobox
                  ariaLabel={t('Field label')} placeholder={t('Label')} className={`${input} font-medium`}
                  options={options} value={fieldName(f.label, t)} onChange={v => setField(f.key, { label: labelFromName(v) })}
                  newLabel={name => t('Use “{name}”', { name })}
                />
                <button
                  type="button" onClick={() => setField(f.key, { removed: true })}
                  aria-label={f.label ? t('Remove {name}', { name: fieldName(f.label, t) }) : t('Remove this field')}
                  className="shrink-0 h-8 w-8 rounded-lg text-gray-500 hover:text-red-600 hover:bg-red-50"
                >
                  <svg viewBox="0 0 24 24" className="h-4 w-4 mx-auto" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                </button>
              </div>
              <textarea
                aria-label={t('Field value')} placeholder={t('Value')} rows={2} className={`${input} resize-y`}
                value={f.value} onChange={e => setField(f.key, { value: e.target.value })}
              />
              {!f.id && pages.length > 1 && (
                <Combobox
                  ariaLabel={t('Page this field is on')} className={input} wrapperClassName="relative w-full mt-1"
                  options={pages.map((p, i) => ({ value: p.id, label: t('Page {n}', { n: i + 1 }) }))} value={f.page_id} onChange={v => setField(f.key, { page_id: v })}
                />
              )}
            </li>
          );
        })}
      </ul>
      {draft.fields.every(f => f.removed) && <p className="text-xs text-gray-500">{t('No fields')}</p>}
      <button
        type="button" onClick={onAdd} disabled={pages.length === 0}
        className="mt-3 text-sm text-brand-600 hover:underline disabled:opacity-50"
      >
        + {t('Add a field')}
      </button>
      {draft.fields.some(f => f.removed) && (
        <p className="text-xs text-gray-500 mt-2">
          {t('{n} removed.', { n: draft.fields.filter(f => f.removed).length })}{' '}
          <button type="button" className="text-brand-600 hover:underline" onClick={onRestore}>
            {t('Undo')}
          </button>
        </p>
      )}
    </>
  );
}
