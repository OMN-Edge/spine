import { useEffect, useState, type ReactNode } from 'react';
import PracticesPage from '../components/operator/PracticesPage';
import ClinicAppsPage from '../components/operator/ClinicAppsPage';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { wherePersonWas } from '../safe-path';
import { api, ApiError, type StaffJobs } from '../api';
import { useAuth } from '../auth';
import TopBar from '../components/TopBar';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import AdminDashboardView from '../components/AdminDashboard';
import { ChecklistPanel, type JobId } from '../components/AdminChecklist';
import AdminSettings from '../components/AdminSettings';
import AdminFairUse from '../components/AdminFairUse';
import AdminAi from '../components/AdminAi';
import AdminCodes from '../components/AdminCodes';
import AdminInvoices from '../components/AdminInvoices';
import AdminSeller from '../components/AdminSeller';
import AdminInvoiceArchive from '../components/AdminInvoiceArchive';
import AdminInvoiceExport from '../components/AdminInvoiceExport';
import AdminVat from '../components/AdminVat';
import AdminCatalog from '../components/AdminCatalog';
import AdminEfactura from '../components/AdminEfactura';
import AdminWithdrawals from '../components/AdminWithdrawals';
import AdminSubscriptions from '../components/AdminSubscriptions';
import Today, { useToday, useWaits } from '../components/operator/Today';
import AccountsPage from '../components/operator/AccountPage';
import People from '../components/operator/People';
import Notices from '../components/operator/Notices';
import Desk from '../components/operator/Desk';
import { useI18n } from '../i18n';
import { Loading } from '../components/ui';

/**
 * The operator's side, `/admin` and the pages under it (DESIGN-10 section 1): apart from the app (no records, outside the records' lock), under the app's own
 * bar, by job. Today says what waits for this person under each of their jobs; each job has its pages in a row under the bar (on a phone, in the sheet).
 * Who holds which job is the server's to say on every request (`server/src/staff/jobs.ts`): the administrator holds them all, and a person given a job
 * on People sees that job and lands on it. Anyone else is told it is not for them and sees nothing. It is not linked from anywhere and is kept out of search.
 */
interface Job { id: JobId; label: string; base: string; pages: Array<[string, string]>; holds: (j: StaffJobs) => boolean }
const JOBS: Job[] = [
  { id: 'support', label: 'Support', base: '/admin/support', pages: [['requests', 'Requests'], ['accounts', 'Accounts'], ['practices', 'Practices'], ['clinic-apps', 'Clinic apps']], holds: j => j.support },
  { id: 'billing', label: 'Billing', base: '/admin/billing', pages: [['subscriptions', 'Subscriptions'], ['withdrawals', 'Withdrawals'], ['invoices', 'Invoices'], ['products', 'Products and prices'], ['company', 'Company']], holds: j => j.billing !== 'off' },
  { id: 'marketing', label: 'Marketing', base: '/admin/marketing', pages: [['numbers', 'Numbers'], ['targets', 'Targets'], ['codes', 'Codes'], ['mail', 'Mail to people']], holds: j => j.marketing !== 'off' },
  { id: 'service', label: 'Service', base: '/admin/service', pages: [['setup', 'Before you sell'], ['ai', 'AI'], ['limits', 'Limits'], ['people', 'People']], holds: j => j.admin },
];

/** Where the addresses of the page before the jobs lead now. */
const MOVED: Array<[string, string]> = [
  ['subscriptions', '/admin/billing/subscriptions'], ['products', '/admin/billing/products'], ['codes', '/admin/marketing/codes'], ['invoices', '/admin/billing/invoices'],
  ['accounts', '/admin/support/accounts'], ['ai', '/admin/service/ai'], ['settings', '/admin/service/ai'],
];

export default function Admin() {
  const { t } = useI18n();
  const { authenticated, email } = useAuth();
  const location = useLocation();
  const [jobs, setJobs] = useState<StaffJobs | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'forbidden' | 'failed'>('loading');
  useEffect(() => {
    if (!authenticated) return;
    api.admin.role()
      .then(r => { if (r.role) { setJobs(r.jobs); setState('ok'); } else setState(r.jobs.waitsForSecondFactor ? 'failed' : 'forbidden'); if (r.jobs.waitsForSecondFactor) setJobs(r.jobs); })
      .catch(err => setState(err instanceof ApiError && err.status === 403 ? 'forbidden' : 'failed'));
  }, [authenticated]);
  const today = useToday(state === 'ok' ? jobs : null);
  const waits = useWaits(today);

  if (!authenticated) return <Navigate to="/login" replace state={{ from: wherePersonWas(location) }} />;
  const WORDS: Record<string, string> = {
    Support: t('Support'), Billing: t('Billing'), Marketing: t('Marketing'), Service: t('The service'), Requests: t('Requests'), Accounts: t('Accounts'), Subscriptions: t('Subscriptions'),
    Withdrawals: t('Withdrawals'), Invoices: t('Invoices'), 'Products and prices': t('Products and prices'), Company: t('Company'), Numbers: t('Numbers'), Targets: t('Targets'),
    Codes: t('Codes'), 'Mail to people': t('Mail to people'), 'Before you sell': t('Before you sell'), AI: t('AI'), Limits: t('Limits'), People: t('People'),
  };
  const say = (w: string) => WORDS[w] ?? w;
  const held = jobs ? JOBS.filter(j => j.holds(jobs)) : [];
  const count = (id: JobId) => waits[id].filter(w => w.state === 'waiting').length;
  const total = held.reduce((n, j) => n + count(j.id), 0);
  const active = held.find(j => location.pathname.startsWith(j.base)) ?? null;
  const badge = (n: number) => (n > 0 ? <span className="ml-1.5 rounded-full bg-gray-200 px-1.5 text-xs font-medium text-gray-700">{n}</span> : null);
  const linkClass = ({ isActive }: { isActive: boolean }) => `inline-flex items-center text-sm whitespace-nowrap ${isActive ? 'text-gray-900 font-medium' : 'text-gray-600 hover:text-gray-900'}`;
  const own = (
    <details className="relative">
      <summary className="cursor-pointer list-none text-sm text-gray-600 hover:text-gray-900">{email} ▾</summary>
      <div className="absolute right-0 z-30 mt-2 w-48 rounded-lg border border-gray-200 bg-white py-1 shadow-lg">
        <Link to="/admin/notices" className="block px-4 py-2 text-sm text-gray-700 hover:bg-gray-50">{t('My notices')}</Link>
        <Link to="/" className="block px-4 py-2 text-sm text-gray-700 hover:bg-gray-50">{t('Back to Spine')}</Link>
      </div>
    </details>
  );

  return (
    <div className="min-h-screen bg-gray-50">
      <TopBar
        home="/admin"
        homeLabel={t('The operator’s side, Today')}
        after={<span className="text-sm text-gray-600">{t('Admin')}</span>}
        wide={state === 'ok' ? <>
          <NavLink to="/admin" end className={linkClass}>{t('Today')}{badge(total)}</NavLink>
          {held.map(j => <NavLink key={j.id} to={j.base} className={linkClass}>{say(j.label)}{badge(count(j.id))}</NavLink>)}
          <div className="ml-auto flex items-center gap-4"><LanguageSwitcher />{own}</div>
        </> : <div className="ml-auto flex items-center gap-4"><LanguageSwitcher />{own}</div>}
        sheet={<>
          <NavLink to="/admin" end className={({ isActive }) => `flex items-center py-3 text-base border-b border-gray-100 ${isActive ? 'text-gray-900 font-medium' : 'text-gray-600'}`}>{t('Today')}{badge(total)}</NavLink>
          {held.map(j => (
            <div key={j.id} className="border-b border-gray-100 py-2">
              <p className="py-1 text-base font-medium text-gray-900">{say(j.label)}{badge(count(j.id))}</p>
              {j.pages.map(([path, label]) => <NavLink key={path} to={`${j.base}/${path}`} className={({ isActive }) => `block py-2 pl-3 text-base ${isActive ? 'text-gray-900 font-medium' : 'text-gray-600'}`}>{say(label)}</NavLink>)}
            </div>
          ))}
          <Link to="/admin/notices" className="block py-3 text-base text-gray-600 border-b border-gray-100">{t('My notices')}</Link>
          <Link to="/" className="block py-3 text-base text-gray-600">{t('Back to Spine')}</Link>
          <div className="py-3"><LanguageSwitcher /></div>
        </>}
      />
      {active && (
        <nav aria-label={say(active.label)} className="hidden border-b border-gray-200 bg-white lg:block">
          <div className="flex gap-x-6 px-6">
            {active.pages.map(([path, label]) => (
              <NavLink key={path} to={`${active.base}/${path}`} className={({ isActive }) => `whitespace-nowrap border-b-2 py-2.5 text-sm ${isActive ? 'border-brand-600 font-medium text-gray-900' : 'border-transparent text-gray-600 hover:text-gray-900'}`}>{say(label)}</NavLink>
            ))}
          </div>
        </nav>
      )}
      <main className="px-4 py-6 sm:px-6 sm:py-8">
        {state === 'loading' && <Loading className="text-gray-500" />}
        {state === 'forbidden' && <p className="text-lg text-gray-900">{t('This page is for the people who hold a job at Spine.')}</p>}
        {state === 'failed' && (jobs?.waitsForSecondFactor
          ? <p className="max-w-xl text-gray-800">{t('Your jobs here wait for two-step sign-in. Turn it on in your account, then come back.')} <Link to="/account" className="text-brand-700 underline">{t('Your account')}</Link></p>
          : <p className="text-red-700">{t('Could not load this page.')}</p>)}
        {state === 'ok' && jobs && (
          <Routes>
            <Route index element={<Wide><Today jobs={jobs} data={today} /></Wide>} />
            <Route path="notices" element={<Wide><Notices /></Wide>} />
            {jobs.support && <>
              <Route path="support" element={<Navigate to="/admin/support/requests" replace />} />
              <Route path="support/requests" element={<Desk jobs={jobs} email={email} />} />
              <Route path="support/requests/:userId" element={<Desk jobs={jobs} email={email} />} />
              <Route path="support/practices" element={<Wide><PracticesPage /></Wide>} />
              <Route path="support/clinic-apps" element={<Wide><ClinicAppsPage /></Wide>} />
            </>}
            {(jobs.support || jobs.billing !== 'off') && <>
              <Route path="support/accounts" element={<Wide><AccountsPage canApprove={jobs.support} /></Wide>} />
              <Route path="support/accounts/:id" element={<Wide><AccountsPage canApprove={jobs.support} /></Wide>} />
            </>}
            {jobs.billing !== 'off' && <>
              <Route path="billing" element={<Navigate to="/admin/billing/subscriptions" replace />} />
              <Route path="billing/subscriptions" element={<Wide><AdminSubscriptions /></Wide>} />
              <Route path="billing/withdrawals" element={<Wide><AdminWithdrawals /></Wide>} />
              <Route path="billing/invoices" element={<Wide><AdminInvoices /><div className="mt-14"><AdminInvoiceArchive /></div><div className="mt-14"><AdminInvoiceExport /></div></Wide>} />
              <Route path="billing/products" element={<Wide><AdminCatalog /></Wide>} />
              <Route path="billing/company" element={<Wide><AdminSeller /><div className="mt-14"><AdminVat /></div><div className="mt-14"><AdminEfactura /></div></Wide>} />
            </>}
            {jobs.marketing !== 'off' && <>
              <Route path="marketing" element={<Navigate to="/admin/marketing/numbers" replace />} />
              <Route path="marketing/numbers" element={<Wide>{today?.numbers ? <AdminDashboardView data={today.numbers} /> : <Loading className="text-gray-500" />}</Wide>} />
              <Route path="marketing/targets" element={<Wide><AdminSettings onChanged={() => undefined} prefixes={['target.']} title={t('Targets')} /></Wide>} />
              <Route path="marketing/codes" element={<Wide><AdminCodes /></Wide>} />
              <Route path="marketing/mail" element={<Wide><AdminSettings onChanged={() => undefined} prefixes={['mail.']} title={t('Mail to people')} /></Wide>} />
            </>}
            {jobs.admin && <>
              <Route path="service" element={<Navigate to="/admin/service/setup" replace />} />
              <Route path="service/setup" element={<Wide>{today?.checklist ? <SetupSteps list={today.checklist} /> : null}</Wide>} />
              <Route path="service/ai" element={<Wide><AdminAi /><div className="mt-14"><AdminSettings onChanged={() => undefined} prefixes={['ai.']} title={t('The AI budget')} /></div></Wide>} />
              <Route path="service/limits" element={<Wide><AdminFairUse /></Wide>} />
              <Route path="service/people" element={<Wide><People email={email} /></Wide>} />
            </>}
            {MOVED.map(([from, to]) => <Route key={from} path={from} element={<Moved to={to} />} />)}
            <Route path="*" element={<Navigate to="/admin" replace />} />
          </Routes>
        )}
      </main>
    </div>
  );
}

const Wide = ({ children }: { children: ReactNode }) => <div className="mx-auto max-w-6xl">{children}</div>;

/** An address of the page before the jobs: the same page under its job, with what the address carried (ANAF's answer comes back to the invoices). */
function Moved({ to }: { to: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const target = to === '/admin/billing/invoices' && location.search.includes('efactura=') ? '/admin/billing/company' : to;
  useEffect(() => { navigate(`${target}${location.search}`, { replace: true }); }, [navigate, target, location.search]);
  return null;
}

function SetupSteps({ list }: { list: Parameters<typeof ChecklistPanel>[0]['list'] }) {
  const { t } = useI18n();
  return list.steps.every(s => s.done)
    ? <p className="text-sm text-gray-600">{t('Every step before selling is done.')}</p>
    : <ChecklistPanel list={list} issues={false} canOpen={() => true} />;
}
