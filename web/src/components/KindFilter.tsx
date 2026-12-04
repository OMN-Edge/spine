import type { Choice, Kind } from '../document-kinds';
import { useI18n } from '../i18n';

/** The types a list holds as buttons that say how many, and under the chosen one what it divides into: the owner's timeline and a share's list have the same. */
export default function KindFilter({ types, subs, kind, total, onChange }: { types: Choice[]; subs: Choice[]; kind: Kind; total: number; onChange: (kind: Kind) => void }) {
  const { t } = useI18n();
  if (types.length === 0) return null;
  const row = (label: string, choices: Choice[], chosen: string, pick: (key: string) => void, small: boolean) => (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {choices.map(c => (
        <button
          key={c.key || 'all'} type="button" aria-pressed={chosen === c.key} onClick={() => pick(c.key)}
          className={`rounded-full border px-3 py-1.5 ${small ? 'text-xs' : 'text-sm'} ${chosen === c.key ? 'border-brand-600 bg-brand-600 text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300'}`}
        >
          {c.label} <span className={`tabular-nums ${chosen === c.key ? '' : 'text-gray-500'}`}>{c.count}</span>
        </button>
      ))}
    </div>
  );
  const chosenType = types.find(c => c.key === kind.type);
  return (
    <div className="space-y-2">
      {row(t('Type'), [{ key: '', label: t('All'), count: total }, ...types], kind.type, type => onChange({ type, sub: '' }), false)}
      {chosenType && subs.length > 0 && row(chosenType.label, [{ key: '', label: t('All'), count: chosenType.count }, ...subs], kind.sub, sub => onChange({ type: kind.type, sub }), true)}
    </div>
  );
}
