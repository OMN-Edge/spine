import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type AdminChecklist } from '../api';
import { useI18n } from '../i18n';

/**
 * The checklist (`server/src/admin-checklist.ts`), as ids and numbers, in words: what needs someone now, each said under the job whose page fixes it (Today
 * shows a person the ones of their jobs), and the setup steps left before Spine sells and invoices (Service › Before you sell), in the look of the account's
 * Get started list (numbered circles that tick off, the next one leading to its page).
 */
type Step = AdminChecklist['steps'][number];
type Issue = AdminChecklist['issues'][number];
export type JobId = 'support' | 'billing' | 'marketing' | 'service';
export interface IssueLine { text: string; to: string | null; job: JobId }

export const COMPANY = '/admin/billing/company';

/** An issue in a sentence, the page that fixes it and whose job it is. */
export function useIssueWords(): (i: Issue) => IssueLine {
  const { t, tn } = useI18n();
  return (i: Issue): IssueLine => {
    const n = i.count ?? 0;
    switch (i.id) {
      case 'settings': return { text: t('A setting of the deployment is wrong: {detail}', { detail: i.detail ?? '' }), to: null, job: 'service' };
      case 'prices_differ': return { text: tn(n, '{n} price at Stripe is missing or differs from the catalog', '{n} prices at Stripe are missing or differ from the catalog'), to: '/admin/billing/products', job: 'billing' };
      case 'model_prices': return { text: tn(n, '{n} model price on the provider’s page differs from the one in use', '{n} model prices on the providers’ pages differ from the ones in use'), to: '/admin/service/ai', job: 'service' };
      case 'invoices_stopped': return { text: tn(n, '{n} invoice stopped and waits for you', '{n} invoices stopped and wait for you'), to: '/admin/billing/invoices', job: 'billing' };
      case 'efactura_rejected': return { text: tn(n, 'ANAF rejected {n} invoice in the last 30 days', 'ANAF rejected {n} invoices in the last 30 days'), to: '/admin/billing/invoices?anaf=nok', job: 'billing' };
      case 'efactura_expiring': return { text: tn(n, 'The e-Factura authorisation ends in {n} day: authorise it again', 'The e-Factura authorisation ends in {n} days: authorise it again'), to: COMPANY, job: 'billing' };
      case 'withdrawals': return { text: tn(n, '{n} request to withdraw waits for your decision', '{n} requests to withdraw wait for your decision'), to: '/admin/billing/withdrawals', job: 'billing' };
      case 'approvals': return { text: tn(n, '{n} account waits for approval', '{n} accounts wait for approval'), to: '/admin/support/accounts', job: 'support' };
      case 'apps_waiting': return { text: tn(n, '{n} clinic app waits for review', '{n} clinic apps wait for review'), to: '/admin/support/clinic-apps', job: 'support' };
      case 'practices_waiting': return { text: tn(n, '{n} practice waits for review', '{n} practices wait for review'), to: '/admin/support/practices', job: 'support' };
      case 'vat_ceiling': return { text: t('This year’s turnover is at {n}% of the ceiling for VAT registration', { n }), to: COMPANY, job: 'billing' };
      case 'eu_threshold': return { text: t('Sales to consumers in other EU countries are at {n}% of the yearly threshold', { n }), to: COMPANY, job: 'billing' };
      case 'ai_above_alert': return { text: tn(n, '{n} account is above the AI cost alert this month', '{n} accounts are above the AI cost alert this month'), to: null, job: 'service' };
      case 'ai_budget': return { text: t('{n}% of this month’s AI budget is used', { n }), to: '/admin/service/ai', job: 'service' };
      case 'check_failed': return { text: t('Could not check {detail}', { detail: i.detail ?? '' }), to: null, job: 'service' };
    }
  };
}

export default function AdminChecklistView() {
  const [list, setList] = useState<AdminChecklist | null>(null);
  useEffect(() => {
    let live = true;
    api.admin.checklist().then(c => { if (live) setList(c); }).catch(() => { if (live) setList(null); });
    return () => { live = false; };
  }, []);
  return list ? <ChecklistPanel list={list} /> : null;
}

/** The setup steps, for Service › Before you sell; with `issues`, what needs someone now above them (each leading to its page where `can_open` says so). */
export function ChecklistPanel({ list, issues = true, canOpen }: { list: AdminChecklist; issues?: boolean; canOpen?: (job: JobId) => boolean }) {
  const { t } = useI18n();
  const words = useIssueWords();
  const STEP: Record<Step['id'], { label: string; to: string | null; how?: string }> = {
    seller: { label: t('Save the company that issues the invoices'), to: COMPANY },
    vat: { label: t('Say whether the company is registered for VAT'), to: COMPANY },
    efactura: { label: t('Authorise e-Factura at ANAF'), to: COMPANY },
    catalog: { label: t('Price the plans and publish them to Stripe'), to: '/admin/billing/products' },
    live_payments: { label: t('Take real payments: the live Stripe key'), to: null, how: t('Stripe runs on a test key. Put the live key and its webhook secret in the deployment’s settings and deploy.') },
    mail: { label: t('Send mail'), to: null, how: t('No mail service is set. Put one in the deployment’s settings and deploy: sign-up codes and invoices need it.') },
    ai: { label: t('The AI model answers'), to: '/admin/service/ai' },
  };
  const opens = canOpen ?? ((job: JobId) => list.can_act || job === 'billing');
  const shown = issues ? list.issues : [];
  const steps = list.steps;
  const showSteps = steps.length > 0 && !steps.every(s => s.done);
  if (shown.length === 0 && !showSteps) return null;
  const next = steps.findIndex(s => !s.done);
  const done = steps.filter(s => s.done).length;

  return (
    <div className="overflow-hidden rounded-xl border border-gray-200 bg-surface">
      {shown.length > 0 && (
        <section aria-labelledby="checklist-now" className={`bg-amber-500/[0.07] px-5 py-3.5 ${showSteps ? 'border-b border-amber-500/25' : ''}`}>
          <h2 id="checklist-now" className="sr-only">{t('Needs you now')}</h2>
          <ul className="space-y-2">
            {shown.map((i, k) => {
              const { text, to, job } = words(i);
              const link = to && opens(job) ? to : null;
              return (
                <li key={`${i.id}-${k}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                  <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 self-start rounded-full bg-amber-500" />
                  <span className="min-w-0 flex-1 text-gray-800">{text}</span>
                  {link && <Link to={link} className="shrink-0 text-xs font-medium text-brand-700 hover:underline">{t('Open')}</Link>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {showSteps && (
        <section aria-labelledby="checklist-setup" className="p-5">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="checklist-setup" className="text-lg font-semibold">{t('Before you sell')}</h2>
            <span className="text-xs text-gray-600">{t('{done} of {all} done', { done, all: steps.length })}</span>
          </div>
          <ol className="mt-3 space-y-2.5">
            {steps.map((s, k) => {
              const look = STEP[s.id];
              const link = look.to && opens(look.to.startsWith('/admin/billing') ? 'billing' : 'service') ? look.to : null;
              const why = s.done ? null : s.checking ? t('Asking the model…') : s.id === 'ai' && s.detail ? t('The last try did not work: {detail}. It is tried again by itself.', { detail: s.detail }) : look.how ?? s.detail ?? null;
              return (
                <li key={s.id} className="flex items-start gap-2.5 text-sm">
                  <span aria-hidden="true" className={`mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${s.done ? 'bg-brand-600 text-white' : k === next ? 'border-2 border-brand-500 text-brand-700' : 'border border-gray-300 text-gray-500'}`}>
                    {s.done ? '✓' : k + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className={s.done ? 'text-gray-500 line-through' : 'text-gray-800'}>{look.label}<span className="sr-only">{s.done ? ` (${t('done')})` : ''}</span></p>
                    {why && <p className="mt-0.5 text-xs text-gray-600">{why}</p>}
                  </div>
                  {!s.done && link && <Link to={link} className="shrink-0 text-xs font-medium text-brand-700 hover:underline">{t('Open')}</Link>}
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
}
