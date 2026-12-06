import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { inputClass, Notice } from './AuthCard';
import { secondaryButtonClass } from './buttons';
import { useFormat } from '../format';
import { useI18n } from '../i18n';
import { prfSupported } from '../crypto/passkey-prf';

type Passkey = Awaited<ReturnType<typeof api.auth.passkeys.list>>[number];

/**
 * Whether a passkey can open the records too, said when it is known. A password manager's extension can step in front of the device's
 * own prompt, and the passkey it keeps usually only signs in. `can`: the passkey said so when it was made. `unknown`: it said nothing
 * then, which settles nothing. `cannot`: it was asked ("Open my records with it") and gave nothing to make a key from.
 */
export type PasskeyOpens = 'can' | 'unknown' | 'cannot';

export function PasskeyAnswer({ opens }: { opens: PasskeyOpens }) {
  const { t } = useI18n();
  if (opens === 'can') return <Notice kind="ok">{t('This passkey can open your records. To use it for that, choose "Open my records with it".')}</Notice>;
  return (
    <Notice kind="notice">
      {opens === 'unknown'
        ? t('This passkey signs you in. It may not be able to open your records: one kept by a password manager often cannot. To find out, choose "Open my records with it".')
        : t('This passkey signs you in, but it cannot open your records. If a password manager keeps it, add one kept by this device instead (its fingerprint, face or PIN), and remove this one.')}
    </Notice>
  );
}

/** Passkeys on the account page: add one for this device, rename, remove. Adding and removing ask for the password again. */
export default function Passkeys() {
  const { t } = useI18n();
  const format = useFormat();
  const [list, setList] = useState<Passkey[] | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // What is known of a passkey opening the records: after one is added, and after one is asked to; null otherwise.
  const [opens, setOpens] = useState<PasskeyOpens | null>(null);
  const load = useCallback(() => api.auth.passkeys.list().then(setList).catch(() => setList([])), []);
  useEffect(() => { void load(); }, [load]);
  if (!api.auth.passkeys.supported()) return null;

  const add = async () => {
    setBusy(true); setError(''); setOpens(null);
    try {
      const made = await api.auth.passkeys.add(name.trim() || t('This device'));
      // Only where this browser could open the records with a passkey at all: elsewhere the page makes no such offer to answer.
      if (prfSupported()) setOpens(made.saidItOpensRecords ? 'can' : 'unknown');
      setName('');
      await load();
    } catch (err) {
      // Closing the browser's sheet is a choice, not a failure.
      if (!(err instanceof Error && err.name === 'NotAllowedError')) setError(err instanceof Error ? err.message : t('Could not add the passkey'));
    }
    setBusy(false);
  };
  const act = async (fn: () => Promise<unknown>) => {
    setError(''); setOpens(null);
    try { await fn(); } catch (err) {
      // Asked, the passkey gave nothing to make a key from: said as what it is and what to do, not as a failure of the page.
      if (err instanceof ApiError && err.code === 'passkey_no_prf') setOpens('cannot');
      else setError(err instanceof Error ? err.message : t('Something went wrong. Try again.'));
    }
    await load();
  };

  return (
    <section className="bg-white border border-gray-200 rounded-lg p-5 mt-6" aria-labelledby="passkeys">
      <h2 id="passkeys" className="font-medium text-gray-900 mb-1">{t('Passkeys')}</h2>
      <p className="text-xs text-gray-500 mb-4">{t('Sign in with your fingerprint, face or device PIN instead of a password. A passkey is also your second factor, so it does not ask for a code.')}</p>
      {prfSupported() && <p className="text-xs text-gray-500 mb-4">{t('A passkey can also open your records without your password, if your device supports it. The records stay encrypted: the passkey makes the key on this device and only a sealed copy is kept for it.')}</p>}
      {list && list.length > 0 && (
        <ul className="space-y-2 mb-4">
          {list.map(p => (
            <li key={p.id} className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0">
                <input
                  defaultValue={p.name} maxLength={60} aria-label={t('Passkey name')}
                  onBlur={e => { const v = e.target.value.trim(); if (v && v !== p.name) void act(() => api.auth.passkeys.rename(p.id, v)); }}
                  className="border border-transparent hover:border-gray-200 rounded px-1 py-0.5 text-gray-900 w-44 max-w-full"
                />
                <span className="block text-xs text-gray-500 px-1">
                  {t('added {date}', { date: format.date(p.created_at) })}{p.last_used_at ? ` · ${t('used {date}', { date: format.date(p.last_used_at) })}` : ''}{p.opens_vault ? ` · ${t('opens your records')}` : ''}{p.backed_up ? ` · ${t('synced between your devices')}` : ''}
                </span>
              </span>
              {prfSupported() && (
                <button type="button" onClick={() => void act(() => (p.opens_vault ? api.auth.passkeys.disableVaultUnlock(p.id) : api.auth.passkeys.enableVaultUnlock(p.id)))} className="text-xs text-brand-600 hover:underline shrink-0">
                  {p.opens_vault ? t('Stop opening my records with it') : t('Open my records with it')}
                </button>
              )}
              <button type="button" onClick={() => void act(() => api.auth.passkeys.remove(p.id))} className="text-xs text-gray-500 hover:text-red-600 hover:underline shrink-0">{t('Remove')}</button>
            </li>
          ))}
        </ul>
      )}
      <input value={name} onChange={e => setName(e.target.value)} maxLength={60} placeholder={t('Name for this passkey (optional)')} aria-label={t('Name for this passkey (optional)')} className={inputClass} />
      {opens && <PasskeyAnswer opens={opens} />}
      {error && <Notice kind="error">{error}</Notice>}
      <button type="button" onClick={add} disabled={busy} className={secondaryButtonClass}>{t('Add a passkey on this device')}</button>
    </section>
  );
}
