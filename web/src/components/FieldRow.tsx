import type { ReactNode } from 'react';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { isSection, valueLines } from '../titles';
import { CheckBadge } from './MeasurementsPanel';
import { Section } from './ui';

/**
 * One detail read from a document, the owner's page and a link's alike: a short value beside its name, a long one under it. Under a translation the
 * original is shown under the translated value, and allergies, medicines and doses (`critical`) are marked to be checked against it, for the owner
 * as for a link's reader. `check` is a value the reading was not sure of (the owner's, until they review); `pageMarker` says which page it is on.
 * One that can be shown on the paper is pressed to show it there; chosen, it is lit without moving (the border is there before, only its colour changes).
 */
export function FieldRow({ label: name, stored, value: read, original = null, critical = false, check = false, pageMarker, onSelect, selected = false }: {
  label: string;
  /** The label as stored: how a list's value is split into lines depends on it. */
  stored: string;
  value: string;
  original?: string | null;
  critical?: boolean;
  check?: boolean;
  pageMarker?: ReactNode;
  onSelect?: () => void;
  selected?: boolean;
}) {
  const { t } = useI18n();
  const format = useFormat();
  // A date the reading wrote as 2025-09-16 is shown as the page writes dates; the stored value and the form keep it as it is.
  const value = format.dateOrAsIs(read);
  const border = critical ? 'border-amber-300' : selected ? 'border-yellow-200' : 'border-transparent';
  const ground = selected ? 'bg-yellow-50' : critical ? 'bg-amber-50' : onSelect ? 'hover:bg-gray-50' : '';
  const choose = onSelect ? {
    role: 'button', tabIndex: 0, 'aria-pressed': selected, onClick: onSelect,
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(); } },
  } : {};
  const named = <span className="font-medium text-gray-500 shrink-0">{name}{check && <CheckBadge />}</span>;
  const was = original && (
    <p className="mt-1 text-gray-500 break-words">{critical && <span className="font-medium text-amber-800">{t('Check against the original')}: </span>}{t('Original')}: {original}</p>
  );
  return (
    <div {...choose} className={`p-2 text-xs rounded-lg border transition-colors ${onSelect ? 'cursor-pointer' : ''} ${border} ${ground}`}>
      {isSection(value) ? (
        <>
          <div className="flex items-center justify-between gap-3">{named}{pageMarker}</div>
          <div className="mt-1 space-y-1 text-gray-900 leading-relaxed break-words">
            {valueLines(stored, value).map((line, i) => <p key={i}>{line}</p>)}
          </div>
        </>
      ) : (
        <div className="flex items-start justify-between gap-3">
          {named}
          <span className="text-gray-900 text-right break-words min-w-0">{value}</span>
          {pageMarker}
        </div>
      )}
      {was}
    </div>
  );
}

/** The fields that share a group number (one prescription line), in the order the groups first appear. */
export function groupsOf<F extends { group_no: number | null }>(fields: F[]): Array<[number, F[]]> {
  const groups = new Map<number, F[]>();
  for (const f of fields) if (f.group_no !== null) groups.set(f.group_no, [...(groups.get(f.group_no) ?? []), f]);
  return [...groups.entries()];
}

/**
 * The details of a document on their card: the single ones, then each group together. Each page names the part as its reader knows it (`title`), and
 * says so when there are none (`empty`) or leaves the part out. `children` stands in for the list (the owner's form, while editing).
 */
export function FieldsSection<F extends { id: string; group_no: number | null }>({ fields, title, heading, empty, className = '', row, children }: {
  fields: F[];
  title: string;
  heading: 'h2' | 'h3';
  empty?: string;
  /** On the list (the owner's pulses while its translation comes). */
  className?: string;
  row: (field: F) => ReactNode;
  children?: ReactNode;
}) {
  // A page passes its form only while editing (`{draft !== null && …}`), so `false` is no form: the list is drawn.
  const form = children === false || children === null || children === undefined ? null : children;
  if (!form && fields.length === 0 && !empty) return null;
  return (
    <Section id="section-fields" title={title} heading={heading}>
      {form ?? (fields.length === 0 ? <p className="text-xs text-gray-500">{empty}</p> : (
        <div className={`space-y-1 ${className}`}>
          {fields.filter(f => f.group_no === null).map(row)}
          {groupsOf(fields).map(([no, members]) => (
            <div key={no} className="border border-gray-100 rounded-lg p-1 my-2">
              {members.map(row)}
            </div>
          ))}
        </div>
      ))}
    </Section>
  );
}
