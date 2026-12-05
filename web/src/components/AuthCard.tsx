import { useId, type InputHTMLAttributes, type ReactNode } from 'react';
import CompanyLine from './CompanyLine';
import { LogoMark } from './Logo';
import { Link } from 'react-router-dom';
import { frontPage, useAuth } from '../auth';
import { useI18n } from '../i18n';
import { LanguageSwitcher } from './LanguageSwitcher';
import { ThemeSwitcher } from './ThemeSwitcher';

/**
 * The centred card the sign-in, signup and recovery pages share. `step` is said above the title where the screen is one of a real
 * sequence (asking for an account, protecting the records); `legal` is false on the one screen whose own boxes hold the same links.
 */
export default function AuthCard({
  title,
  children,
  footer,
  step,
  legal = true,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  step?: { n: number; total: number };
  legal?: boolean;
}) {
  const { t } = useI18n();
  const { authenticated } = useAuth();
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="bg-white p-6 sm:p-8 rounded-lg shadow-[0_1px_2px_rgb(22_24_29/0.04),0_8px_24px_-12px_rgb(22_24_29/0.12)] border border-gray-200 w-full max-w-sm">
        <div className="flex items-start justify-between">
          <Link to={frontPage(authenticated)} aria-label={t('Home')}><LogoMark className="h-9 w-9 text-brand-600 mb-4" /></Link>
          <div className="flex items-center gap-2"><LanguageSwitcher list="screens" /><ThemeSwitcher /></div>
        </div>
        {step && <p className="text-sm text-gray-500 mb-1">{t('Step {n} of {total}', step)}</p>}
        <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900 mb-6 text-balance">{title}</h1>
        {children}
        {footer && <div className="mt-5 text-sm text-gray-500 space-y-1">{footer}</div>}
        {legal && (
          <p className="mt-5 text-xs text-gray-500 flex flex-wrap gap-x-3 gap-y-1">
            <Link to="/privacy" className="hover:underline">{t('Privacy notice')}</Link>
            <Link to="/terms" className="hover:underline">{t('Terms of use')}</Link>
            <Link to="/purpose" className="hover:underline">{t('What Spine is for')}</Link>
          </p>
        )}
        <CompanyLine className={`${legal ? 'mt-3' : 'mt-5'} text-gray-500`} />
      </div>
    </div>
  );
}

/** A field's own look, with no space under it: `Field` and a row of fields put their own. */
export const fieldClass =
  'w-full border border-gray-300 rounded bg-white px-4 py-2 placeholder:text-gray-500 focus:outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-600/25';

export const inputClass = `${fieldClass} mb-3`;

export const buttonClass =
  'w-full bg-brand-600 text-white rounded px-4 py-2 font-medium hover:bg-brand-700 disabled:opacity-50';

/** A button that is not the one thing to do in its section: outlined, so a page of settings does not shout (T-23). */
export const secondaryButtonClass =
  'w-full border border-gray-300 text-gray-800 rounded px-4 py-2 font-medium hover:bg-gray-50 disabled:opacity-50';

/** The same outline at its words' own width, for a row of small actions (the recovery kit's three). */
export const outlinedButtonClass =
  'border border-gray-300 text-gray-800 rounded px-3 py-1.5 font-medium hover:bg-gray-50 disabled:opacity-50';

/**
 * A field with a name that stays: the label above it, what to know about it under it, and what is wrong with it under that, where a
 * screen reader finds both with the field. A placeholder is gone at the first letter typed, and is no field's name here.
 */
export function Field({ label, hint, error, className = '', ...input }: { label: string; hint?: ReactNode; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  const described = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ');
  return (
    <div className="mb-3">
      <label htmlFor={id} className="block text-sm text-gray-700 mb-1">{label}</label>
      <input id={id} aria-describedby={described || undefined} aria-invalid={error ? true : undefined} className={`${fieldClass} ${className}`} {...input} />
      {hint && <p id={`${id}-hint`} className="mt-1 text-xs text-gray-500">{hint}</p>}
      {error && <p id={`${id}-error`} role="alert" className="mt-1 text-sm text-red-600">{error}</p>}
    </div>
  );
}

/** What a screen says back: an error in red, something done in green, and what is important and not wrong (`notice`) as a sky panel. */
export function Notice({ kind, children }: { kind: 'error' | 'ok' | 'notice'; children: ReactNode }) {
  if (kind === 'notice') return <p role="note" className="mb-3 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">{children}</p>;
  return (
    <p className={`text-sm mb-3 ${kind === 'error' ? 'text-red-600' : 'text-green-700'}`}>{children}</p>
  );
}
