import { useCallback, useState } from 'react';
import { toggleSub, toggleType, type Choice, type Kind } from '../document-kinds';
import { useI18n } from '../i18n';
import ChoiceRow from './ChoiceRow';
import PickList from './PickList';

/**
 * The types a list holds as one row of buttons that say how many, of which any number can be chosen. A type that does not divide is chosen when pressed and no longer when pressed
 * again. A type that divides (an investigation into ECG, MRI ...; a consultation into specialties) has an arrow and opens the list of what it divides into, each line with a box to
 * tick and "All" first; its button then says which ("Consultations: Cardiology"; of several, the first and how many more, "Cardiology +1"). "All" at the start of the row takes every choice back. There is no second
 * row: a band of words under the row, and a dropdown on it, were more controls than the owner could take in. The years, where the list is the owner's timeline, are one quiet button
 * that opens a list of which one is chosen.
 */
export default function KindFilter({ types, subs, kind, total, showing, onChange, years = [], year = '', onYear }: {
  types: Choice[]; subs: Record<string, Choice[]>; kind: Kind; total: number; onChange: (kind: Kind) => void;
  /** How many documents the choices leave: said on the button that closes a phone's list. */
  showing: number;
  /** The years the list holds, newest first, where it can be narrowed to one. */
  years?: string[]; year?: string; onYear?: (year: string) => void;
}) {
  const { t, tn } = useI18n();
  // The type whose list is open, or the years'.
  const [open, setOpen] = useState<{ type: string } | 'year' | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const byYear = !!onYear && years.length > 1;
  if (types.length === 0 && !byYear) return null;
  const any = Object.keys(kind).length > 0;
  const opened = open && open !== 'year' ? types.find(c => c.key === open.type) : undefined;
  const within = opened ? subs[opened.key] ?? [] : [];
  return (
    <div className="space-y-2">
      {types.length > 0 && (
        <div className="relative">
          <ChoiceRow
            key={types.map(c => c.key).join(' ')} label={t('Type')} chosen={Object.keys(kind)} className="flex flex-wrap gap-1.5" lines={2}
            more="rounded-full border border-dashed border-gray-300 px-3 py-1.5 text-sm text-gray-600 hover:border-gray-400"
            choices={[{ key: '', label: t('All'), count: total }, ...types]}
            draw={c => {
              const picked = kind[c.key];
              const on = c.key === '' ? !any : !!picked;
              const list = subs[c.key];
              // What is ticked within it: its name, and of several the first in the list with how many more ("Cardiology +1"). A bare number read as how many documents, beside the other buttons' counts.
              const first = picked?.length ? list?.find(s => picked.includes(s.key))?.label : undefined;
              const said = first && picked!.length > 1 ? `${first} +${picked!.length - 1}` : first;
              const name = c.short ? <><span className="sm:hidden">{c.short}</span><span className="hidden sm:inline">{c.label}</span></> : c.label;
              return (
                <button
                  type="button" aria-pressed={on} {...(list ? { 'aria-haspopup': 'listbox' as const, 'aria-expanded': opened?.key === c.key } : {})}
                  onClick={() => (c.key === '' ? onChange({}) : list ? setOpen({ type: c.key }) : onChange(toggleType(kind, c.key)))}
                  className={`rounded-full border px-3 py-1.5 text-left text-sm ${on ? 'border-brand-600 bg-brand-600 text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300'}`}
                >
                  {said ? <>{name}: {said}</> : <>{name} <span className={`tabular-nums ${on ? '' : 'text-gray-500'}`}>{c.count}</span></>}
                  {list && <span aria-hidden className="ml-1 text-xs opacity-70">▾</span>}
                </button>
              );
            }}
          />
          {opened && within.length > 0 && (
            <PickList
              title={opened.label} several onClose={close} done={tn(showing, 'Show {n} document', 'Show {n} documents')}
              // "All" is ticked while the type is chosen whole; a kind's box only when it was picked by itself.
              values={kind[opened.key] ? (kind[opened.key].length === 0 ? [''] : kind[opened.key]) : []}
              onChange={sub => onChange(toggleSub(kind, opened.key, sub, within.map(c => c.key)))}
              options={[{ value: '', label: t('All'), hint: String(opened.count) }, ...within.map(c => ({ value: c.key, label: c.label, hint: String(c.count) }))]}
            />
          )}
        </div>
      )}
      {byYear && (
        <div className="relative" role="group" aria-label={t('Year')}>
          <button type="button" aria-haspopup="listbox" aria-expanded={open === 'year'} onClick={() => setOpen('year')} className="py-0.5 text-sm font-medium text-brand-700 hover:underline">
            {year || t('All years')}<span aria-hidden className="ml-1 text-xs opacity-70">▾</span>
          </button>
          {open === 'year' && (
            <PickList title={t('Year')} values={[year]} onChange={onYear} onClose={close} options={[{ value: '', label: t('All years') }, ...years.filter(y => y).map(y => ({ value: y, label: y }))]} />
          )}
        </div>
      )}
    </div>
  );
}
