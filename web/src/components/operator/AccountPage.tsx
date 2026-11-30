import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type AccountView } from '../../api';
import { useI18n } from '../../i18n';
import { useFormat } from '../../format';
import AdminAccounts from '../AdminAccounts';

/** What the server holds about one account, in lines: never a record, which the server does not have (T-160). Shared by the account's page, the desk's right column and what the desk's assistant is given. */
export function AccountFacts({ a, compact = false }: { a: AccountView; compact?: boolean }) {
  const lines = useAccountLines()(a, compact);
  return <ul className="space-y-1.5 text-sm text-gray-800">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>;
}

export function useAccountLines(): (a: AccountView, compact?: boolean) => string[] {
  const { t, tn } = useI18n();
  const format = useFormat();
  return (a, compact = false) => {
  const plan = a.plan ? `${t(planName(a.plan.plan))}${a.plan.trial && a.plan.plan !== 'trial' ? `, ${t('trial')}` : ''}${a.subscription?.interval ? `, ${t(a.subscription.interval === 'year' ? 'yearly' : 'monthly')}` : ''}` : t('No plan');
  const lines: string[] = [
    plan,
    ...(a.subscription ? [a.subscription.status === 'active' ? (a.subscription.ends ? t('Ends on {date}', { date: a.subscription.until ? format.date(a.subscription.until) : '' }) : a.subscription.until ? t('Paid. The next payment is on {date}', { date: format.date(a.subscription.until) }) : t('Paid')) : t('Payment state: {state}', { state: a.subscription.status })] : []),
    a.plan?.pages ? t('{used} of {all} pages this month, {q} questions', { used: a.this_month.pages, all: a.plan.pages, q: a.this_month.questions }) : t('{used} pages this month, {q} questions', { used: a.this_month.pages, q: a.this_month.questions }),
    a.last_seen ? tn(a.sessions, '{n} signed-in browser, the last on {date}', '{n} signed-in browsers, the last on {date}', { date: format.date(a.last_seen) }) : t('Not signed in anywhere now'),
    ...(compact ? [] : [t('Account made on {date}', { date: format.date(a.created_at) }), a.two_step ? t('Two-step sign-in on') : t('Two-step sign-in off'), ...(a.language ? [t('Writes in {language}', { language: a.language })] : [])]),
    ...(a.withdrawal ? [t('Asked to withdraw on {date}', { date: format.date(a.withdrawal.requested_at) })] : []),
  ];
  return lines;
  };
}

export const planName = (p: string) => ({ free: 'Free', trial: 'Trial', essential: 'Essential', premium: 'Premium', family: 'Family' } as Record<string, string>)[p] ?? p;

/** Support › Accounts: find one account by address or name, the accounts waiting for approval, and one account's page. */
export default function AccountsPage({ canApprove }: { canApprove: boolean }) {
  const { t } = useI18n();
  const { id } = useParams();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Array<{ id: string; email: string; name: string | null }> | null>(null);
  const [account, setAccount] = useState<AccountView | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!id) { setAccount(null); return; }
    api.admin.account(id).then(r => setAccount(r.account)).catch(() => setError(t('Could not load this account.')));
  }, [id, t]);
  const find = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try { setFound((await api.admin.findAccounts(q.trim())).accounts); } catch { setError(t('Type at least three letters of an address or a name.')); }
  };
  if (id) {
    return (
      <div className="max-w-2xl">
        <Link to="/admin/support/accounts" className="text-sm text-gray-600 hover:text-gray-900">‹ {t('Accounts')}</Link>
        {error && <p className="mt-4 text-sm text-red-700">{error}</p>}
        {account && (
          <>
            <h1 className="mt-3 text-xl font-semibold text-gray-900">{account.name ?? account.email}</h1>
            <p className="text-sm text-gray-600 break-all">{account.email}</p>
            <div className="mt-5 rounded-lg border border-gray-200 bg-white p-5"><AccountFacts a={account} /></div>
            <p className="mt-3 text-sm text-gray-600">{t('What the server holds about this account. Its documents are on its own devices: nobody here can see them.')}</p>
            {account.requests > 0 && <Link to={`/admin/support/requests/${encodeURIComponent(account.id)}`} className="mt-4 inline-block text-sm font-medium text-brand-700 hover:underline">{t('Open the conversation')}</Link>}
          </>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-10">
      <section>
        <h1 className="text-xl font-semibold text-gray-900">{t('Accounts')}</h1>
        <form onSubmit={e => void find(e)} className="mt-4 flex max-w-xl gap-2">
          <input type="search" value={q} onChange={e => setQ(e.target.value)} aria-label={t('An address or a name')} placeholder={t('An address or a name')} className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm" />
          <button type="submit" className="rounded border border-gray-300 px-4 py-1.5 text-sm text-gray-800 hover:bg-gray-100">{t('Find')}</button>
        </form>
        {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
        {found && (
          found.length === 0 ? <p className="mt-3 text-sm text-gray-600">{t('No account found.')}</p> : (
            <ul className="mt-3 max-w-xl divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
              {found.map(a => (
                <li key={a.id}><Link to={`/admin/support/accounts/${encodeURIComponent(a.id)}`} className="block px-4 py-2.5 text-sm hover:bg-gray-50"><span className="text-gray-900">{a.name ?? a.email}</span>{a.name && <span className="ml-2 text-gray-500">{a.email}</span>}</Link></li>
              ))}
            </ul>
          )
        )}
      </section>
      {canApprove && <AdminAccounts />}
    </div>
  );
}
