import type { Choice, Kind } from '../document-kinds';
import { useI18n } from '../i18n';
import ChoiceRow from './ChoiceRow';
import { Combobox } from './Combobox';

/** Up to this many, what a type divides into is words on the band (the kinds of investigation are six at most); more are a dropdown. */
const WORDS = 6;

/**
 * The types a list holds as buttons that say how many, and under the chosen one what it divides into, as words on a tinted band that starts with the type's name: the two do not look
 * alike, so which narrows which is seen. The owner's timeline and a share's list have the same.
 */
export default function KindFilter({ types, subs, kind, total, onChange }: { types: Choice[]; subs: Choice[]; kind: Kind; total: number; onChange: (kind: Kind) => void }) {
  const { t } = useI18n();
  if (types.length === 0) return null;
  const chosenType = types.find(c => c.key === kind.type);
  const count = (c: Choice, on: boolean) => <span className={`tabular-nums ${on ? '' : 'text-gray-500'}`}>{c.count}</span>;
  return (
    <div className="space-y-2">
      <ChoiceRow
        key={types.map(c => c.key).join(' ')} label={t('Type')} chosen={kind.type} className="flex flex-wrap gap-1.5" lines={2}
        more="rounded-full border border-dashed border-gray-300 px-3 py-1.5 text-sm text-gray-600 hover:border-gray-400"
        choices={[{ key: '', label: t('All'), count: total }, ...types]}
        draw={c => (
          <button
            type="button" aria-pressed={kind.type === c.key} onClick={() => onChange({ type: c.key, sub: '' })}
            className={`rounded-full border px-3 py-1.5 text-sm ${kind.type === c.key ? 'border-brand-600 bg-brand-600 text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300'}`}
          >
            {c.short ? <><span className="sm:hidden">{c.short}</span><span className="hidden sm:inline">{c.label}</span></> : c.label} {count(c, kind.type === c.key)}
          </button>
        )}
      />
      {/* A list that grows with the archive (a specialty for every doctor) is chosen from a dropdown on the band: as words it filled the screen. */}
      {chosenType && subs.length > WORDS && (
        <div role="group" aria-label={chosenType.label} className="flex items-center gap-3 rounded-lg bg-tint px-3 py-2 text-sm">
          <span className="shrink-0 font-medium text-gray-900">{chosenType.label}:</span>
          <Combobox
            ariaLabel={chosenType.label} wrapperClassName="relative min-w-0 flex-1 sm:w-60 sm:flex-none" value={kind.sub} onChange={sub => onChange({ type: kind.type, sub })}
            options={[{ value: '', label: t('All') }, ...subs.map(c => ({ value: c.key, label: c.label, hint: String(c.count) }))]}
          />
        </div>
      )}
      {chosenType && subs.length > 0 && subs.length <= WORDS && (
        <ChoiceRow
          key={`${kind.type} ${subs.map(c => c.key).join(' ')}`} label={chosenType.label} chosen={kind.sub} choices={subs} lines={3} more="py-0.5 font-medium text-brand-700 hover:underline"
          className="flex flex-wrap items-baseline gap-x-4 gap-y-1.5 rounded-lg bg-tint px-3 py-2 text-sm"
          lead={<span className="font-medium text-gray-900">{chosenType.label}:</span>}
          draw={c => (
            // Pressed again, a choice is taken back: the band has no "All" of its own.
            <button
              type="button" aria-pressed={kind.sub === c.key} onClick={() => onChange({ type: kind.type, sub: kind.sub === c.key ? '' : c.key })}
              className={`py-0.5 underline-offset-4 decoration-2 ${kind.sub === c.key ? 'font-medium text-brand-700 underline decoration-brand-600' : 'text-gray-700 hover:underline hover:decoration-gray-300'}`}
            >
              {c.label} {count(c, false)}
            </button>
          )}
        />
      )}
    </div>
  );
}
