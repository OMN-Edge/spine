import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { requestError } from '../auth-errors';
import AuthCard, { buttonClass, Field, Notice, outlinedButtonClass } from '../components/AuthCard';
import { useI18n } from '../i18n';
import RecoveryKit from '../components/RecoveryKit';
import { checkPasswordPolicy } from '../crypto/password-policy';
import { prepareSignUp } from '../crypto/vault-client';
import type { NewAccount } from '../crypto/keys';

/** Where on the form a problem is said: under the field it is about, beside the boxes, or above the button. */
type Problem = { at: 'email' | 'password' | 'again' | 'boxes' | 'form'; text: string };

/**
 * The last of the three screens: what was sent and what happens next, in the order it happens. It stays conditional ("if … can receive
 * mail"), since the server answers the same whether or not the address already has an account (SECURITY.md M-6). `approval` adds the
 * one step an open instance does not have; with no mailer there is no link and nobody to write, and the screen says only what is true.
 */
export function CheckYourMail({ email, approval, mailer, onResend, resent, problem }: { email: string; approval: boolean; mailer: boolean; onResend: () => void; resent: boolean; problem: string }) {
  const { t } = useI18n();
  if (approval && !mailer) return <p className="text-sm text-gray-700">{t('Your account request is in. It can be used once the administrator has approved it.')}</p>;
  return (
    <>
      <p className="text-sm text-gray-700 mb-4">{t('If {email} can receive mail, a link to confirm it is on its way.', { email })}</p>
      <h2 className="text-sm font-medium text-gray-900 mb-1">{t('What happens next')}</h2>
      <ol className="list-decimal pl-5 text-sm text-gray-700 space-y-1 mb-4">
        <li>{t('You open the link. It works for 24 hours.')}</li>
        {approval && <li>{t('We approve your request and write to you when your account is ready.')}</li>}
        <li>{t('You sign in.')}</li>
      </ol>
      {resent && <Notice kind="ok">{t('If that address can receive mail, a link is on its way. Nothing after a few minutes? Ask for another.')}</Notice>}
      {problem && <Notice kind="error">{problem}</Notice>}
      <button type="button" onClick={onResend} className={`${outlinedButtonClass} text-sm`}>{t('Send the link again')}</button>
    </>
  );
}

export default function Register() {
  const { t, lang } = useI18n();
  // Which of the loops brought the person here (a shared page, a card, an invitation): a count a day on the server, never who.
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [sent, setSent] = useState(false);
  const [resent, setResent] = useState(false);
  const [resendProblem, setResendProblem] = useState('');
  // Under approval the account waits for the administrator, and each screen says so; with no mailer nothing is sent and nobody is written to.
  const [asks, setAsks] = useState(false);
  const [mailer, setMailer] = useState(true);
  useEffect(() => { api.auth.options().then(o => { setAsks(o.registration === 'approval'); setMailer(o.recovery); }).catch(() => {}); }, []);
  // The keys are made here, on the device, and the kit is shown before anything is sent: no account exists whose kit was not seen.
  const [account, setAccount] = useState<NewAccount | null>(null);
  const [salt, setSalt] = useState<string>();
  const [busy, setBusy] = useState(false);
  // Two separate acts: consent to the use of health data is not the same as accepting the terms (GDPR Art. 9(2)(a)).
  const [health, setHealth] = useState(false);
  const [terms, setTerms] = useState(false);

  const policyMessage = (found: 'short' | 'long' | 'easy') =>
    found === 'short' ? t('The password must be at least 12 characters.')
      : found === 'long' ? t('The password is too long.')
      : t('That password is too easy to guess: use a longer phrase that is not a common word, a pattern or part of your address.');
  const failed = (err: unknown) => setProblem({ at: 'form', text: requestError(t, err, t('The account could not be made just now. Try again in a moment.')) });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setProblem(null);
    // Said here and not after the recovery kit, where the server's refusal of the address would send the person back. The server still decides.
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setProblem({ at: 'email', text: t('That does not look like an email address.') });
    const weak = checkPasswordPolicy(password, { email });
    if (weak) return setProblem({ at: 'password', text: policyMessage(weak) });
    if (password !== again) return setProblem({ at: 'again', text: t('The two passwords do not match.') });
    if (!health || !terms) return setProblem({ at: 'boxes', text: t('Tick both boxes to go on.') });
    setBusy(true);
    try {
      setAccount(await prepareSignUp(password));
    } catch (err) {
      failed(err);
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    if (!account) return;
    setProblem(null);
    setBusy(true);
    try {
      await api.auth.register(email, account, { health_data: health, terms }, params.get('ref') ?? undefined, lang, params.get('by') ?? undefined);
      setSent(true);
      setSalt(account.keys.kdf_salt);
      setAccount(null);
    } catch (err) {
      // Back to the form with what went wrong: an address the server refuses is put right there, and the keys are made again.
      setAccount(null);
      failed(err);
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setResent(false);
    setResendProblem('');
    try {
      await api.auth.resendVerification(email, salt);
      setResent(true);
    } catch (err) {
      setResendProblem(requestError(t, err, t('Could not send the link')));
    }
  };

  // A plan chosen on the pricing page (`?plan=`): nothing is bought here, the trial starts and the plan is said, so the choice is not lost on the way.
  const chosenParam = params.get('plan');
  const chosen = chosenParam === 'free' || chosenParam === 'essential' || chosenParam === 'premium' || chosenParam === 'family' ? chosenParam : null;
  const planName = (plan: 'essential' | 'premium' | 'family') => (plan === 'essential' ? t('Essential') : plan === 'family' ? t('Family') : t('Premium'));
  // Under approval the three months are counted from the day the account is approved, not the day it was asked for.
  const trialLine = !chosen ? null
    : asks ? t('Your three months of everything start when your account is approved.')
    : chosen === 'free' ? t('Your three months of everything start now, and you stay on the free plan after them.')
    : t('Your three months of everything start now. You can choose {plan} on your account page whenever you like.', { plan: planName(chosen) });

  const n = sent ? 3 : account ? 2 : 1;
  const title = sent ? (asks && !mailer ? t('Ask for an account') : t('Check your mail')) : account ? t('Save your recovery kit') : asks ? t('Ask for an account') : t('Create an account');

  return (
    // The first screen's own boxes hold the links to the privacy notice and the terms, so the card does not repeat them under it.
    <AuthCard title={title} step={{ n, total: 3 }} legal={n !== 1} footer={<p><Link to="/login" className="text-brand-600">{t('Back to sign in')}</Link></p>}>
      {sent ? (
        <CheckYourMail email={email} approval={asks} mailer={mailer} onResend={resend} resent={resent} problem={resendProblem} />
      ) : account ? (
        <RecoveryKit recoveryKey={account.recoveryKey} email={email} onDone={create} busy={busy} action={asks ? t('Ask for an account') : t('Create account')} onBack={() => setAccount(null)} />
      ) : (
        <form onSubmit={submit} noValidate>
          {trialLine && <p className="text-sm text-gray-600 mb-3">{trialLine}</p>}
          <Field label={t('Email')} type="email" autoComplete="username" autoFocus error={problem?.at === 'email' ? problem.text : undefined}
            value={email} onChange={e => setEmail(e.target.value)} />
          <Field label={t('Password')} type="password" autoComplete="new-password" hint={t('At least 12 characters.')} error={problem?.at === 'password' ? problem.text : undefined}
            value={password} onChange={e => setPassword(e.target.value)} />
          <Field label={t('Password again')} type="password" autoComplete="new-password" error={problem?.at === 'again' ? problem.text : undefined}
            value={again} onChange={e => setAgain(e.target.value)} />
          <label className="flex items-start gap-2 text-sm text-gray-700 mb-2">
            <input type="checkbox" checked={health} onChange={e => setHealth(e.target.checked)} className="mt-1" />
            <span>{t('I consent to Spine processing the health data I upload, as the privacy notice describes. I can withdraw this at any time by deleting my account.')} <Link to="/privacy" target="_blank" className="text-brand-600 hover:underline">{t('Privacy notice')}</Link></span>
          </label>
          <label className="flex items-start gap-2 text-sm text-gray-700 mb-3">
            <input type="checkbox" checked={terms} onChange={e => setTerms(e.target.checked)} className="mt-1" />
            <span>{t('I accept the terms of use.')} <Link to="/terms" target="_blank" className="text-brand-600 hover:underline">{t('Terms of use')}</Link>, <Link to="/purpose" target="_blank" className="text-brand-600 hover:underline">{t('What Spine is for')}</Link></span>
          </label>
          {problem?.at === 'boxes' && <p role="alert" className="text-sm text-red-600 mb-3">{problem.text}</p>}
          {problem?.at === 'form' && <Notice kind="error">{problem.text}</Notice>}
          <p className="text-xs text-gray-500 mb-3">{t('Your password makes the key to your records on this device. Spine never receives it and cannot reset it for you; you will get a recovery kit on the next screen.')}</p>
          <button type="submit" disabled={busy} className={buttonClass}>{busy ? t('Making your keys…') : t('Continue')}</button>
        </form>
      )}
    </AuthCard>
  );
}
