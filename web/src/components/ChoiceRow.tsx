import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';

/**
 * How many choices a row of `lines` lines shows, from where each was laid out (its top): all of them (null) when they take no more lines than
 * that, else one fewer than the lines hold, for the button that says how many more, and never none.
 */
export function fitting(tops: number[], lines: number): number | null {
  const rows = [...new Set(tops)].sort((a, b) => a - b);
  return rows.length > lines ? Math.max(1, tops.filter(top => top <= rows[lines - 1]).length - 1) : null;
}

/**
 * Choices in a row that, on a phone, keeps to a few lines (`lines`): what does not fit waits behind a button that says how many, so the documents stay on the first screen. The chosen ones are
 * always shown. `draw` makes a choice's button; the row measures them as they are laid out.
 */
export default function ChoiceRow<C extends { key: string }>({ label, choices, chosen, className, lines, more, lead, draw }: { label: string; choices: C[]; chosen: string[]; className: string; lines: number; more: string; lead?: React.ReactNode; draw: (c: C) => React.ReactNode }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  // How many are shown: all of them until they are measured, and where the phone's lines hold them all.
  const [fits, setFits] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  // Counts the times the width changed: each is measured.
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (open || fits !== null || !box.current || !window.matchMedia?.('(max-width: 639px)').matches) return;
    // The button inside: the span around it takes no box of its own.
    setFits(fitting([...box.current.querySelectorAll<HTMLElement>('[data-choice]')].map(e => (e.firstElementChild as HTMLElement).offsetTop), lines));
  }, [open, fits, lines, width]);
  // A phone turned on its side, or a window made narrow, is measured again.
  useEffect(() => {
    let last = window.innerWidth;
    const again = () => { if (window.innerWidth !== last) { last = window.innerWidth; setFits(null); setWidth(n => n + 1); } };
    window.addEventListener('resize', again);
    return () => window.removeEventListener('resize', again);
  }, []);
  const hidden = open || fits === null ? [] : choices.slice(fits).filter(c => !chosen.includes(c.key));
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
