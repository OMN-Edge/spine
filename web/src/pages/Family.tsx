import { useEffect } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { Wordmark } from '../components/Logo';
import { keepSeatInvite } from '../seat';
import { useI18n } from '../i18n';

/**
 * Where a link to a seat in a shared plan lands (`/family#<id>.<secret>`): the invitation is taken out of the address and kept for this
 * tab, and the person is sent on to sign in or make an account or, if already signed in, to the account page where it is offered.
 */
export default function Family() {
  const { t } = useI18n();
  const { authenticated } = useAuth();
  const code = window.location.hash.replace(/^#/, '');
  useEffect(() => {
    if (keepSeatInvite(code)) window.history.replaceState(null, '', window.location.pathname);
  }, [code]);
  if (authenticated) return <Navigate to="/account#shared" replace />;
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto px-4 py-8">
        <Link to="/" aria-label={t('Spine, home')} className="inline-block mb-6"><Wordmark /></Link>
        <article className="bg-white border border-gray-200 rounded-lg p-6 space-y-4 text-sm text-gray-700">
          <h1 className="font-display text-2xl font-normal text-gray-900">{t('You have been invited to a shared plan')}</h1>
          <p>{t('Someone has offered you a seat in their plan. Sign in, or make an account, and you will be offered to take it.')}</p>
          <p className="flex gap-4">
            <Link to="/register?ref=invite" className="rounded bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700">{t('Create an account')}</Link>
            <Link to="/login" className="self-center text-brand-600 hover:underline">{t('Sign in')}</Link>
          </p>
        </article>
      </div>
    </div>
  );
}
