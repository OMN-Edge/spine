import CompanyLine from '../components/CompanyLine';
import { useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Field, Notice } from '../components/AuthCard';
import { secondaryButtonClass } from '../components/buttons';
import TwoFactor from '../components/TwoFactor';
import Sessions from '../components/Sessions';
import YourData from '../components/YourData';
import PeopleCard from '../components/PeopleCard';
import InviteCard from '../components/InviteCard';
import PlanCard from '../components/PlanCard';
import AdministrationCard from '../components/AdministrationCard';
import ClinicAppsCard from '../components/ClinicAppsCard';
import SeatsCard from '../components/SeatsCard';
import Passkeys from '../components/Passkeys';
import AddDevice from '../components/AddDevice';
import RecoveryKitSettings from '../components/RecoveryKitSettings';
import EmailRecovery from '../components/EmailRecovery';
import AppsCard from '../components/AppsCard';
import AccountLanguage from '../components/AccountLanguage';
import MailNotes from '../components/MailNotes';
import { checkPasswordPolicy, PasswordPolicyError } from '../crypto/password-policy';
import { policyMessage } from '../crypto/password-words';
import { useI18n } from '../i18n';
import PasswordConfirm from '../components/PasswordConfirm';

export default function Account() {
  const { t } = useI18n();
  const { email } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setDone(false);
    if (next !== again) return setError(t('The two new passwords do not match'));
    const problem = checkPasswordPolicy(next, { email });
    if (problem) return setError(t(policyMessage(problem)));
    try {
      await api.auth.changePassword(current, next);
      setDone(true);
      setCurrent(''); setNext(''); setAgain('');
    } catch (err) {
      setError(err instanceof PasswordPolicyError ? t(policyMessage(err.problem)) : err instanceof Error ? err.message : t('Could not change the password'));
    }
  };

  // Four groups, each a heading of its own, with an index beside them on a wide screen: the page was eight cards in one column.
  const groups = [
    { id: 'plan', label: t('Plan and people') },
    { id: 'security', label: t('Sign-in and security') },
    { id: 'devices', label: t('Devices') },
    { id: 'data', label: t('Data and privacy') },
  ];
  // Each card below keeps its own top margin, so a heading has none below it.
  const heading = 'text-xs font-medium uppercase tracking-wide text-gray-500 mt-10 scroll-mt-6';

  return (
    <div className="max-w-4xl mx-auto lg:grid lg:grid-cols-[11rem_minmax(0,42rem)] lg:gap-10 lg:justify-center">
      <nav aria-label={t('Account')} className="hidden lg:block">
        <ul className="sticky top-6 space-y-1 text-sm">
          {groups.map(g => <li key={g.id}><a href={`#${g.id}`} className="block rounded-lg px-3 py-1.5 text-gray-600 hover:bg-white hover:text-gray-900">{g.label}</a></li>)}
        </ul>
      </nav>

      <div className="max-w-2xl mx-auto w-full lg:max-w-none">
        <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900 mb-1">{t('Account')}</h1>
        <p className="text-sm text-gray-500 mb-6">{email}</p>

        <h2 id="plan" className={`${heading} !mt-0`}>{t('Plan and people')}</h2>
        <PlanCard />
        {/* The seats of a shared plan come before the invitation of a friend: the two are different links, and a family's is the one meant for its own. */}
        <SeatsCard />
        <InviteCard />
        <PeopleCard />
        <AccountLanguage />
        <MailNotes />

        <h2 id="security" className={heading}>{t('Sign-in and security')}</h2>
        <form onSubmit={submit} className="bg-white border border-gray-200 rounded-lg p-5 mt-6">
          <h3 className="font-medium text-gray-900 mb-1">{t('Change your password')}</h3>
          <p className="text-sm text-gray-500 mb-4">{t('The one you sign in with and that opens your records.')}</p>
          <PasswordConfirm password={current} onPassword={setCurrent} passwordLabel={t('Current password')} />
          <Field label={t('New password (at least 12 characters)')} type="password" autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} />
          <Field label={t('New password again')} type="password" autoComplete="new-password" value={again} onChange={e => setAgain(e.target.value)} />
          {error && <Notice kind="error">{error}</Notice>}
          {done && <Notice kind="ok">{t('Password changed. Your other sessions have been signed out.')}</Notice>}
          <button type="submit" className={secondaryButtonClass}>{t('Change password')}</button>
        </form>
        <TwoFactor />
        <Passkeys />
        <RecoveryKitSettings />
        <EmailRecovery />
        <AppsCard />

        <h2 id="devices" className={heading}>{t('Devices')}</h2>
        <AddDevice />
        <Sessions />

        <h2 id="data" className={heading}>{t('Data and privacy')}</h2>
        <YourData />
        <ClinicAppsCard />
        <AdministrationCard />
        {/* Who operates this Spine: on the public pages, the legal pages and the sign-in, and here, rather than under every screen of the app. */}
        <CompanyLine className="mt-10 text-gray-500" />
      </div>
    </div>
  );
}
