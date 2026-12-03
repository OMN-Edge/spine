import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, type AuthOptions } from '../api';
import { useAuth } from '../auth';
import { notYet, refusalOf, requestError, signInError } from '../auth-errors';
import AuthCard, { buttonClass, Field, Notice, secondaryButtonClass } from '../components/AuthCard';
import { useI18n } from '../i18n';
import { vaultState } from '../crypto/vault-state';
import { inAppPath } from '../safe-path';

/**
 * The second step, apart from the calls that drive it. No way to an account from here: the person is half way into theirs, and "Use
 * another account" is the way back to the first step. Only a mailed code can be sent again; an authenticator's is made on the phone.
 */
export function CodeStep({ byMail, code, onCode, onSubmit, onNewCode, onBack, newCode, error }: {
  byMail: boolean; code: string; onCode: (code: string) => void; onSubmit: (e: React.FormEvent) => void;
  onNewCode: () => void; onBack: () => void; newCode: boolean; error: string;
}) {
  const { t } = useI18n();
  return (
    <AuthCard title={byMail ? t('Your sign-in code') : t('Sign in')} footer={<p><button type="button" onClick={onBack} className="text-brand-600">{t('Use another account')}</button></p>}>
      <form onSubmit={onSubmit}>
        <Field
          label={t('Code')} type="text" autoComplete="one-time-code" autoFocus
          inputMode={byMail ? 'numeric' : 'text'} autoCapitalize="characters" spellCheck={false}
          hint={byMail ? t('We sent a six-digit code to your email address. Type it here; it works for five minutes.') : t('Enter the code from your authenticator app, or one of your recovery codes.')}
          value={code} onChange={e => onCode(e.target.value)}
        />
        {newCode && <Notice kind="ok">{t('A new code is on its way. The earlier one no longer works.')}</Notice>}
        {error && <Notice kind="error">{error}</Notice>}
        <button type="submit" className={buttonClass}>{t('Continue')}</button>
        {byMail && <button type="button" onClick={onNewCode} className={`${secondaryButtonClass} mt-3`}>{t('Send a new code')}</button>}
      </form>
    </AuthCard>
  );
}

export default function Login() {
  const { t } = useI18n();
  const { setAuthenticated } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // Router state set by the app itself from the address it was opened at, which anyone can craft; only an in-app path is followed.
  const home = inAppPath((location.state as { from?: unknown } | null)?.from);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [unverified, setUnverified] = useState(false);
  // The password was right and the account is not approved yet: nothing is wrong, so it is said as a notice and not as an error.
  const [waiting, setWaiting] = useState(false);
  // The password was right and the account has a second factor: ask for the code.
  const [needsCode, setNeedsCode] = useState(false);
  // Where the code comes from: the authenticator app (or a recovery code), or a message the server mailed after the password.
  const [codeByMail, setCodeByMail] = useState(false);
  const [code, setCode] = useState('');
  const [resent, setResent] = useState(false);
  const [newCode, setNewCode] = useState(false);
  const [options, setOptions] = useState<AuthOptions>({ registration: 'operator', recovery: false, instance: 'public', billing: false, waitlist: false });

  useEffect(() => {
    api.auth.options().then(setOptions).catch(() => {});
  }, []);
  // The core loads while the address and password are typed, and the key is derived in it, not in the page.
  useEffect(() => { vaultState.prefetch(); }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setUnverified(false);
    setWaiting(false);
    setResent(false);
    try {
      const result = await api.auth.login(email, password);
      if (result.second_factor_required) {
        setPassword(''); // it has done its job; do not keep it in the page
        setCodeByMail(result.method === 'email');
        setNeedsCode(true);
        return;
      }
      setAuthenticated(true, result.email ?? email);
      navigate(home);
    } catch (err) {
      // The server does not say which half of a wrong login was wrong, and the sentence here does not either.
      const step = notYet(err);
      if (step === 'waiting') return setWaiting(true);
      setUnverified(step === 'unverified');
      if (!step) setError(signInError(t, err, 'password'));
    }
  };

  const startAgain = () => {
    setNeedsCode(false);
    setCode('');
    setNewCode(false);
  };

  const submitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNewCode(false);
    try {
      const result = await api.auth.secondFactor(code);
      setAuthenticated(true, result.email);
      navigate(home);
    } catch (err) {
      // Too many wrong codes, or too long since the password: start again.
      if (refusalOf(err).code === 'login_expired') startAgain();
      setError(signInError(t, err, 'code'));
    }
  };

  // Another mailed code: the earlier one stops working, and a sign-in gets only a few (SECURITY.md S-20).
  const sendNewCode = async () => {
    setError('');
    setNewCode(false);
    try {
      await api.auth.resendCode();
      setCode('');
      setNewCode(true);
    } catch (err) {
      if (refusalOf(err).code === 'login_expired') startAgain();
      setError(signInError(t, err, 'code'));
    }
  };

  // Signing in with the device's fingerprint, face or PIN. The browser shows its own sheet; cancelling it is not an error.
  const withPasskey = async () => {
    setError('');
    setWaiting(false);
    try {
      const result = await api.auth.passkeys.signIn();
      vaultState.setEmail(result.email);
      // A passkey that opens the vault leaves the records open; otherwise the password is asked for, as after a reload.
      if (result.unlock) await vaultState.unlockWithPasskey(result.unlock).catch(() => undefined);
      setAuthenticated(true, result.email);
      navigate(home);
    } catch (err) {
      if (err instanceof Error && err.name === 'NotAllowedError') return;
      if (refusalOf(err).code === 'awaiting_approval') return setWaiting(true);
      setError(signInError(t, err, 'passkey'));
    }
  };

  const resend = async () => {
    setResent(false);
    try {
      await api.auth.resendVerification(email);
      setResent(true);
      setError('');
    } catch (err) {
      setError(requestError(t, err, t('Could not send the link')));
    }
  };

  if (needsCode) {
    return <CodeStep byMail={codeByMail} code={code} onCode={setCode} onSubmit={submitCode} onNewCode={sendNewCode} onBack={() => { startAgain(); setError(''); }} newCode={newCode} error={error} />;
  }

  return (
    <AuthCard
      title={t('Sign in')}
      footer={
        <>
          {options.recovery && <p><Link to="/forgot" className="text-brand-600">{t('Forgot your password?')}</Link></p>}
          <p><Link to="/pair" className="text-brand-600">{t('Use a code from another device')}</Link></p>
          {options.registration !== 'operator' && <p>{t('No account?')} <Link to="/register" className="text-brand-600">{options.registration === 'approval' ? t('Ask for one') : t('Create one')}</Link></p>}
        </>
      }
    >
      <form onSubmit={submit}>
        <Field label={t('Email')} type="email" required autoComplete="username" autoFocus value={email} onChange={e => setEmail(e.target.value)} />
        <Field label={t('Password')} type="password" required autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
        {waiting && (
          <Notice kind="notice">
            {options.recovery ? t('Your account is not approved yet. We will write to you when it is ready.') : t('Your account is not approved yet. You can sign in once it is.')}
          </Notice>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        {unverified && (
          <Notice kind="notice">
            {t('Confirm your email address first: follow the link in the message we sent you.')}{' '}
            <button type="button" onClick={resend} className="underline">{t('Send the confirmation link again')}</button>
          </Notice>
        )}
        {resent && <Notice kind="ok">{t('If that address can receive mail, a link is on its way. Nothing after a few minutes? Ask for another.')}</Notice>}
        <button type="submit" className={buttonClass}>{t('Sign in')}</button>
        {api.auth.passkeys.supported() && (
          <button type="button" onClick={withPasskey} className={`${secondaryButtonClass} mt-3`}>
            {t('Sign in with a passkey')}
          </button>
        )}
      </form>
    </AuthCard>
  );
}
