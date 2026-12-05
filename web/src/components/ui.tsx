import type { ReactNode } from 'react';
import { useI18n } from '../i18n';

/**
 * The app's small shared parts, written once (docs/design.md): a button of each kind, a field and its label, the line that says something is loading,
 * and the white card a part of a page stands on. A screen uses these rather than writing the classes out again, so the look changes in one place.
 */

const BUTTON = {
  /** The one thing most people came to the screen to do. */
  primary: 'bg-brand-600 text-white hover:bg-brand-700',
  /** Any other action: outlined, so a screen does not shout. */
  outlined: 'border border-gray-300 text-gray-800 hover:bg-gray-50',
} as const;

const SIZE = {
  md: 'px-4 py-2 text-sm',
  sm: 'px-3 py-1.5 text-sm',
} as const;

/** A button's classes: `primary` filled, `outlined` for the others; `full` as wide as its column. */
export function button({ variant = 'primary', size = 'md', full = false }: { variant?: keyof typeof BUTTON; size?: keyof typeof SIZE; full?: boolean } = {}): string {
  return `${full ? 'w-full ' : ''}rounded font-medium disabled:opacity-50 ${BUTTON[variant]} ${SIZE[size]}`;
}

const FIELD = 'w-full text-sm border border-gray-200 rounded-lg px-3 focus:outline-none focus:ring-2 focus:ring-brand-500';

/** A field on a card of the app (a form among other things; a sign-in card's own larger field is `fieldClass` in AuthCard). */
export const cardFieldClass = `${FIELD} py-2`;

/** The same a little lower, for a form of many fields in a narrow column (the owner's review of a document). */
export const compactFieldClass = `${FIELD} py-1.5`;

/** The small name above such a field. */
export const labelClass = 'block text-xs font-medium text-gray-500 mb-1';

/** The white surface a part of a page stands on. */
export const cardClass = 'bg-white border border-gray-200 rounded-lg';

/** "Loading…", said to a screen reader as a status as well as shown. */
export function Loading({ className = 'text-sm text-gray-500' }: { className?: string }) {
  const { t } = useI18n();
  return <p role="status" className={className}>{t('Loading…')}</p>;
}

/**
 * A part of a page on its card, with its heading: the owner's document page and a link's both draw theirs with it. `id` is what a link to the part
 * (`?section=`) finds and lights; `heading` is the level the page's outline needs there.
 */
export function Section({ id, title, heading: Heading = 'h2', className = 'p-4', children }: { id?: string; title?: ReactNode; heading?: 'h2' | 'h3'; className?: string; children: ReactNode }) {
  return (
    <section id={id} className={`${cardClass} ${className} transition-shadow`}>
      {title && <Heading className="font-medium text-gray-900 mb-3 text-sm">{title}</Heading>}
      {children}
    </section>
  );
}
