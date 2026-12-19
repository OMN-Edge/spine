import { useEffect, useState, type FormEvent } from 'react';
import { pendingInvite } from '../invite';
import { pendingSeatInvite } from '../seat';
import { useI18n } from '../i18n';
import { vaultState, OpenError } from '../crypto/vault-state';
import { coreStep } from '../core/client';
import { classifyOpenFailure, type OpenFailure } from '../core/open-failure';
import CopyDetails from './CopyDetails';
import { api } from '../api';
import { prfSupported } from '../crypto/passkey-prf';
import AuthCard, { Field, Notice } from './AuthCard';
import { buttonClass, secondaryButtonClass } from './buttons';

/**
 * Shown when someone is signed in but the records are not open: after a reload, the page has forgotten the key, and the
 * records can only be opened with it. Nothing is sent: the password is turned into the key here.
 */
/** Signs out, or says it could not: a failure that went nowhere left a link that seemed to do nothing (Safari, Dec 11). */
export const signOutOrSay = (logout: () => Promise<unknown>, done: () => void, failed: () => void): Promise<void> => logout().then(done, failed);

export default function UnlockScreen({ opened, signOut, notice }: { opened: () => void; signOut: () => void; /** A word about what brought the person here, said above the password: they came back from the payment page without paying. */ notice?: string }) {
  const { t } = useI18n();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // A sign-out that failed says so here, rather than leave a link that seems to do nothing.
  const [outFailed, setOutFailed] = useState(false);
  const signOutHere = () => { setOutFailed(false); void signOutOrSay(() => api.auth.logout(), signOut, () => setOutFailed(true)); };
  const outFooter = (
    <>
      <button type="button" onClick={signOutHere} className="text-brand-600">{t('Sign out')}</button>
      {outFailed && <p role="alert" className="mt-2 text-sm text-red-700">{t('Could not sign out. Check your connection and try again.')}</p>}
    </>
  );
  // Why the records did not open when the password was not the reason: the sign-in's attempt, or the one made here.
  const [failure, setFailure] = useState<OpenFailure | null>(() => vaultState.openFailure());
  // While the password is typed: the core loads, and the server is asked for what opening the records will need.
  useEffect(() => { vaultState.prefetch(); }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await vaultState.unlock(password);
      opened();
    } catch (err) {
      if (err instanceof OpenError) { setError(t('That is not your password.')); return; }
      console.error('could not open the records', err);
      const found = classifyOpenFailure(err, coreStep());
      if (found.kind === 'key') setError(t('That is not your password.'));
      else setFailure(found);
    } finally {
      setBusy(false);
    }
  };

  // The passkey signs in again (a fresh session) and, if it opens the vault, hands over the key to do so.
  const withPasskey = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await api.auth.passkeys.signIn();
      if (!result.unlock) { setError(t('This passkey does not open your records. Use your password.')); return; }
      await vaultState.unlockWithPasskey(result.unlock);
      opened();
    } catch (err) {
      if (!(err instanceof Error && err.name === 'NotAllowedError')) setError(t('Something went wrong. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  // Tried again from the sign-in's key when there is one, else with the password typed here.
  const tryAgain = async () => {
    setBusy(true);
    try {
      if (await vaultState.startDevice() === 'open') { vaultState.forgetOpenFailure(); opened(); return; }
      if (password) { setFailure(null); await submit({ preventDefault() {} } as FormEvent); return; }
      setFailure(null);
    } catch (err) {
      setFailure(classifyOpenFailure(err, coreStep()));
    } finally {
      setBusy(false);
    }
  };

  if (failure && failure.kind !== 'key') {
    return (
      <AuthCard
        title={t('Your records did not open')}
        footer={outFooter}
      >
        <p className="text-sm text-gray-900 mb-2">{failure.kind === 'vault' ? t('We can’t reach your vault right now.') : t('We couldn’t load your records on this device.')}</p>
        <p className="text-sm text-gray-600 mb-4">{t('Your password was accepted, so there is no need to change it. Try again, and if it keeps happening, copy the details and send them to support.')}</p>
        <button type="button" onClick={() => void tryAgain()} disabled={busy} className={buttonClass}>{busy ? t('Opening…') : t('Try again')}</button>
        <div className="mt-3"><CopyDetails report={failure.report} /></div>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title={t('Open your records')}
      footer={outFooter}
    >
      <form onSubmit={submit}>
        {notice && <Notice kind="notice">{notice}</Notice>}
        <p className="text-sm text-gray-600 mb-4">{t('Your records are encrypted on this device. Type your password to open them.')}</p>
        {/* A link followed before the records were open: what it was for is said here, so the password is not asked for with no word of it (T-98). */}
        {(pendingSeatInvite() || pendingInvite()) && <p className="text-sm text-brand-800 bg-brand-50 rounded px-3 py-2 mb-4">{pendingSeatInvite() ? t('The seat you were offered in a shared plan is shown once your records are open.') : t('The invitation you followed is shown once your records are open.')}</p>}
        <Field label={t('Password')} type="password" autoFocus autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
        {error && <Notice kind="error">{error}</Notice>}
        <button type="submit" disabled={busy || password.length === 0} className={buttonClass}>{busy ? t('Opening…') : t('Open')}</button>
        {prfSupported() && api.auth.passkeys.supported() && (
          <button type="button" onClick={() => void withPasskey()} disabled={busy} className={`${secondaryButtonClass} mt-3`}>{t('Open with a passkey')}</button>
        )}
      </form>
    </AuthCard>
  );
}
