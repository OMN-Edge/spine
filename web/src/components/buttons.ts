/**
 * The app's action buttons, written once (docs/design.md, "Shapes"): a 4px-corner rectangle, filled for the one thing most people came to the screen to do,
 * outlined for the others. A screen asks for one with `action()` and adds only where it stands (a margin, its width in a row); it never writes these classes
 * out again, and `buttons.test.ts` fails when one does. The public pages have their own pair (`BUTTON` and `BUTTON_LINK` in `PublicPage.tsx`).
 */

const KIND = {
  /** The one thing most people came to the screen to do. */
  filled: 'bg-brand-600 text-white hover:bg-brand-700',
  /** Every other action: outlined, so a screen does not shout. */
  outlined: 'border border-gray-300 text-gray-800 hover:bg-gray-50',
  /** The last step of a confirmation that deletes or ends something for good: the person has already chosen it once, quietly. */
  danger: 'bg-red-600 text-white hover:bg-red-700',
  /** An outlined action on a dark band (the bar a selection opens), in the band's own colour. */
  onBand: 'border border-white/30 hover:bg-white/10',
} as const;

const SIZE = {
  /** In a row of controls, beside a value, in a menu or a card's corner. */
  sm: 'px-3 py-1.5 text-sm',
  /** A screen's or a section's action. */
  md: 'px-4 py-2 text-sm',
  /** The action a form or a phone's screen ends in, often as wide as its column. */
  lg: 'px-4 py-2.5 text-base',
} as const;

export type ActionKind = keyof typeof KIND;
export type ActionSize = keyof typeof SIZE;

/** An action button's classes. `full` makes it as wide as its column. */
export function action({ kind = 'filled', size = 'md', full = false }: { kind?: ActionKind; size?: ActionSize; full?: boolean } = {}): string {
  return `${full ? 'w-full ' : ''}rounded font-medium disabled:opacity-50 ${KIND[kind]} ${SIZE[size]}`;
}

/** The filled action that ends a form on a card (sign-in, a password, a payment), as wide as the card. */
export const buttonClass = action({ size: 'lg', full: true });
/** Its outlined companion, as wide as the card: what a page of settings uses for an action that is not what its section is for, so it does not shout (T-23, `account-buttons.test.ts`). */
export const secondaryButtonClass = action({ kind: 'outlined', size: 'lg', full: true });
/** A small outlined action. */
export const outlinedButtonClass = action({ kind: 'outlined', size: 'sm' });
