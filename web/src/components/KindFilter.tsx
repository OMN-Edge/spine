import { useCallback, useState } from 'react';
import type { Choice, Kind } from '../document-kinds';
import { useI18n } from '../i18n';
import ChoiceRow from './ChoiceRow';
import PickList from './PickList';

/**
 * The types a list holds as one row of buttons that say how many. A type that divides (an investigation into ECG, MRI ...; a consultation into specialties) has an arrow: pressed, it is
 * chosen; pressed again, it opens the list of what it divides into, and then says which ("Consultations: Cardiology"). There is no second row: a band of words under the row, and a
 * dropdown on it, were more controls than the owner could take in. The years, where the list is the owner's timeline, are one quiet button that opens the same kind of list.
 */
export default function KindFilter({ types, subs, kind, total, onChange, years = [], year = '', onYear }: {
  types: Choice[]; subs: Choice[]; kind: Kind; total: number; onChange: (kind: Kind) => void;
  /** The years the list holds, newest first, where it can be narrowed to one. */
  years?: string[]; year?: string; onYear?: (year: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState<'' | 'sub' | 'year'>('');
  const close = useCallback(() => setOpen(''), []);
  const byYear = !!onYear && years.length > 1;
  if (types.length === 0 && !byYear) return null;
  const chosenType = types.find(c => c.key === kind.type);
  const chosenSub = subs.find(c => c.key === kind.sub);
  return (
    <div className="space-y-2">
      {types.length > 0 && (
        <div className="relative">
          <ChoiceRow
            key={types.map(c => c.key).join(' ')} label={t('Type')} chosen={kind.type} className="flex flex-wrap gap-1.5" lines={2}
            more="rounded-full border border-dashed border-gray-300 px-3 py-1.5 text-sm text-gray-600 hover:border-gray-400"
            choices={[{ key: '', label: t('All'), count: total }, ...types]}
            draw={c => {
              const on = kind.type === c.key;
              const divides = on ? subs.length > 0 : !!c.divides;
              const name = c.short ? <><span className="sm:hidden">{c.short}</span><span className="hidden sm:inline">{c.label}</span></> : c.label;
              return (
                <button
                  type="button" aria-pressed={on} {...(divides ? { 'aria-haspopup': 'listbox' as const, 'aria-expanded': on && open === 'sub' } : {})}
                  onClick={() => (on && subs.length > 0 ? setOpen('sub') : onChange({ type: c.key, sub: '' }))}
                  className={`rounded-full border px-3 py-1.5 text-left text-sm ${on ? 'border-brand-600 bg-brand-600 text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300'}`}
                >
                  {on && chosenSub ? <>{name}: {chosenSub.label}</> : <>{name} <span className={`tabular-nums ${on ? '' : 'text-gray-500'}`}>{c.count}</span></>}
                  {divides && <span aria-hidden className="ml-1 text-xs opacity-70">▾</span>}
                </button>
              );
            }}
          />
          {open === 'sub' && chosenType && subs.length > 0 && (
            <PickList
              title={chosenType.label} value={kind.sub} onChange={sub => onChange({ type: kind.type, sub })} onClose={close}
              options={[{ value: '', label: t('All'), hint: String(chosenType.count) }, ...subs.map(c => ({ value: c.key, label: c.label, hint: String(c.count) }))]}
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
            <PickList title={t('Year')} value={year} onChange={onYear} onClose={close} options={[{ value: '', label: t('All years') }, ...years.filter(y => y).map(y => ({ value: y, label: y }))]} />
          )}
        </div>
      )}
    </div>
  );
}
