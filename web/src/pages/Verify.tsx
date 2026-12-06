import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { takeTokenFromUrl } from '../auth';
import { verifyError } from '../auth-errors';
import AuthCard, { Notice } from '../components/AuthCard';
import { buttonClass } from '../components/buttons';
import { useI18n } from '../i18n';

/** `waiting`: the address is confirmed and the account is not approved yet, so there is no signing in to offer. */
export type VerifyState = 'working' | 'done' | 'waiting' | 'failed';

/** What the link's page shows for each outcome, apart from the call that finds it out. */
export function VerifyCard({ state, error }: { state: VerifyState; error: string }) {
  const { t } = useI18n();
  const confirmed = state === 'done' || state === 'waiting';
  return (
    <AuthCard
      title={confirmed ? t('Your address is confirmed') : t('Confirm your email')}
      footer={state === 'failed' ? <p><Link to="/login" className="text-brand-600">{t('Go to sign in')}</Link></p> : undefined}
    >
      {state === 'working' && <p className="text-gray-500">{t('Confirming…')}</p>}
      {state === 'done' && <Link to="/login" className={`${buttonClass} block text-center`}>{t('Sign in')}</Link>}
      {state === 'waiting' && <p className="text-sm text-gray-700">{t('Your request is waiting for approval. We will write to you when your account is ready; there is nothing more to do until then.')}</p>}
      {state === 'failed' && <Notice kind="error">{error}</Notice>}
    </AuthCard>
  );
}

export default function Verify() {
  const { t } = useI18n();
  const [state, setState] = useState<VerifyState>('working');
  const [error, setError] = useState('');
  // React's StrictMode runs effects twice in development; the link works once, so
  // the second run would turn a success into "invalid link".
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const token = takeTokenFromUrl();
    if (!token) {
      setError(t('This link is incomplete. Use the link from the email in full.'));
      return setState('failed');
    }
    api.auth.verify(token)
      .then(r => setState(r.waiting ? 'waiting' : 'done'))
      .catch(err => { setError(verifyError(t, err)); setState('failed'); });
  }, []);

  return <VerifyCard state={state} error={error} />;
}
