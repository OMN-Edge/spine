import { useId, useState } from 'react';
import { useI18n } from '../i18n';
import { action } from './buttons';
import { fieldClass } from './AuthCard';

/**
 * The statement a buyer sends to withdraw from a purchase, in the form the law gives it (docs/billing.md, "The withdrawal button"): who withdraws, from what, and where the confirmation
 * goes, each shown to be confirmed or put right, and a second button that says what it does and nothing else. The name is the person's to give or leave out.
 */
export default function WithdrawForm({ what, name, email, children, busy, keep, onConfirm, onClose }: {
  /** The purchase: the plan and how it is paid. */
  what: string;
  name: string | null;
  email: string;
  /** What withdrawing does, and until when it can be done. */
  children: React.ReactNode;
  busy: boolean;
  /** What the button that changes nothing is called. */
  keep: string;
  onConfirm: (name: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [given, setGiven] = useState(name ?? '');
  return (
    <form onSubmit={e => { e.preventDefault(); onConfirm(given); }} className="mt-3 border border-gray-200 rounded-lg p-4 space-y-3">
      {children}
      <div>
        <label htmlFor={id} className="block text-sm text-gray-700">{t('Your name')}</label>
        <input id={id} type="text" autoComplete="name" maxLength={200} value={given} onChange={e => setGiven(e.target.value)} className={`${fieldClass} mt-1 w-full max-w-sm`} />
      </div>
      <dl className="text-sm space-y-2">
        <div><dt className="text-gray-500">{t('You withdraw from')}</dt><dd className="text-gray-900">{what}</dd></div>
        <div><dt className="text-gray-500">{t('The confirmation goes to')}</dt><dd className="text-gray-900 break-all">{email}</dd></div>
      </dl>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="submit" disabled={busy} className={action({ kind: 'outlined' })}>{t('Confirm withdrawal')}</button>
        <button type="button" disabled={busy} onClick={onClose} className="text-sm text-brand-600 hover:underline">{keep}</button>
      </div>
    </form>
  );
}
