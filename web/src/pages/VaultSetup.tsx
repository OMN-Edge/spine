import { useState } from 'react';
import { api } from '../api';
import AuthCard, { buttonClass, Field, Notice } from '../components/AuthCard';
import RecoveryKit from '../components/RecoveryKit';
import { checkPasswordPolicy } from '../crypto/password-policy';
import { createAccountKeys, type NewAccount } from '../crypto/keys';
import { VaultSession } from '../crypto/vault-client';
import { vaultState } from '../crypto/vault-state';
import { useAuth } from '../auth';
import { useI18n } from '../i18n';

/**
 * What an account sees when it has no vault yet: one the operator made, or one from before records were sealed on the device. It
 * chooses a password, which is new to the server by design, and gets its recovery kit. The kit is shown before anything is
 * sent.
 */
export default function VaultSetup({ done }: { done: () => void }) {
  const { t } = useI18n();
  const { email, setAuthenticated } = useAuth();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  // A problem with the new password is said under the field it is about.
  const [fieldError, setFieldError] = useState<{ at: 'password' | 'again'; text: string } | null>(null);
  const [account, setAccount] = useState<NewAccount | null>(null);
  const [busy, setBusy] = useState(false);

  const message = (problem: 'short' | 'long' | 'easy') =>
    problem === 'short' ? t('The password must be at least 12 characters.')
      : problem === 'long' ? t('The password is too long.')
      : t('That password is too easy to guess: use a longer phrase that is not a common word, a pattern or part of your address.');

  const choose = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFieldError(null);
    const problem = checkPasswordPolicy(password, { email });
    if (problem) return setFieldError({ at: 'password', text: message(problem) });
    if (password !== again) return setFieldError({ at: 'again', text: t('The two passwords do not match.') });
    setBusy(true);
    try { setAccount(await createAccountKeys(password)); } catch { setError(t('Something went wrong. Try again.')); } finally { setBusy(false); }
  };

  const save = async () => {
    if (!account) return;
    setError('');
    setBusy(true);
    try {
      await api.auth.createVault(account);
      vaultState.adopt(VaultSession.adopt(account.unlocked, account.keys));
      // The records open with the password chosen a moment ago, as the unlock screen would open them, instead of asking for it again.
      // If that fails, the unlock screen asks: nothing is lost.
      await vaultState.unlock(password).catch(() => undefined);
      setPassword(''); setAgain('');
      done();
    } catch {
      setError(t('Something went wrong. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => { await api.auth.logout(); setAuthenticated(false); };

  return (
    <AuthCard title={account ? t('Save your recovery kit') : t('Protect your records')} step={{ n: account ? 2 : 1, total: 2 }} footer={<button type="button" onClick={signOut} className="text-brand-600">{t('Sign out')}</button>}>
      {account ? (
        <>
          <RecoveryKit recoveryKey={account.recoveryKey} email={email} onDone={save} busy={busy} />
          {busy && <p role="status" className="text-sm text-gray-500 mt-2">{t('Opening your records…')}</p>}
          {error && <Notice kind="error">{error}</Notice>}
        </>
      ) : (
        <form onSubmit={choose}>
          <p className="text-sm text-gray-600 mb-4">{t('Your records will be locked with a key made from your password. Spine never receives it and cannot reset it for you. Choose a new one; it replaces the password you signed in with.')}</p>
          <Field label={t('Password')} type="password" autoComplete="new-password" autoFocus hint={t('At least 12 characters.')} error={fieldError?.at === 'password' ? fieldError.text : undefined}
            value={password} onChange={e => setPassword(e.target.value)} />
          <Field label={t('Password again')} type="password" autoComplete="new-password" error={fieldError?.at === 'again' ? fieldError.text : undefined}
            value={again} onChange={e => setAgain(e.target.value)} />
          {error && <Notice kind="error">{error}</Notice>}
          <button type="submit" disabled={busy} className={buttonClass}>{busy ? t('Making your keys…') : t('Continue')}</button>
        </form>
      )}
    </AuthCard>
  );
}
