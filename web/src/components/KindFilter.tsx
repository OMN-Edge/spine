import { useLayoutEffect, useRef, useState } from 'react';
import type { Choice, Kind } from '../document-kinds';
import { useI18n } from '../i18n';

/**
 * Choices in a row that, on a phone, keeps to a few lines (`lines`): what does not fit waits behind a button that says how many, so the documents stay on the first screen. The chosen one is
 * always shown. `draw` makes a choice's button; the row measures them as they are laid out.
 */
function Row({ label, choices, chosen, className, lines, more, lead, draw }: { label: string; choices: Choice[]; chosen: string; className: string; lines: number; more: string; lead?: React.ReactNode; draw: (c: Choice) => React.ReactNode }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  // How many are shown: all of them until they are measured, and where the phone's two lines hold them all.
  const [fits, setFits] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (open || fits !== null || !box.current || !window.matchMedia?.('(max-width: 639px)').matches) return;
    // The button inside: the span around it takes no box of its own.
    const tops = [...box.current.querySelectorAll<HTMLElement>('[data-choice]')].map(e => (e.firstElementChild as HTMLElement).offsetTop);
    const rows = [...new Set(tops)].sort((a, b) => a - b);
    // One fewer than the lines hold, for the button that says how many more.
    if (rows.length > lines) setFits(Math.max(1, tops.filter(top => top <= rows[lines - 1]).length - 1));
  }, [open, fits, lines]);
  const hidden = open || fits === null ? [] : choices.slice(fits).filter(c => c.key !== chosen);
  const shown = choices.filter(c => !hidden.includes(c));
  return (
    <div ref={box} role="group" aria-label={label} className={className}>
      {lead}
      {shown.map(c => <span key={c.key || 'all'} data-choice className="contents">{draw(c)}</span>)}
      {hidden.length > 0 && (
        <button type="button" aria-label={t('Show all')} onClick={() => setOpen(true)} className={`tabular-nums ${more}`}>
          +{hidden.length}
        </button>
      )}
    </div>
  );
}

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
      <Row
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
      {chosenType && subs.length > 0 && (
        <Row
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
