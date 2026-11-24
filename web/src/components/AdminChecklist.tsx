import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type AdminChecklist } from '../api';
import { useI18n } from '../i18n';

/**
 * The top of the admin Overview, one block: what needs the operator now as amber rows first, then the setup steps left before Spine sells and invoices, in the look of the account's
 * Get started list (numbered circles that tick off, the next one leading to its page). The server says which (`server/src/admin-checklist.ts`), as ids and numbers; the words are here. The issues show
 * whenever they are there and cannot be put away; the steps go once all are done. The marketing role sees the list without the ways to the pages only an administrator opens.
 */
type Step = AdminChecklist['steps'][number];
type Issue = AdminChecklist['issues'][number];

/** The pages a reader (the marketing role) may open too; the others are an administrator's. */
const READABLE = new Set(['/admin/invoices']);

export default function AdminChecklistView() {
  const [list, setList] = useState<AdminChecklist | null>(null);
  useEffect(() => {
    let live = true;
    api.admin.checklist().then(c => { if (live) setList(c); }).catch(() => { if (live) setList(null); });
    return () => { live = false; };
  }, []);
  return list ? <ChecklistPanel list={list} /> : null;
}

export function ChecklistPanel({ list }: { list: AdminChecklist }) {
  const { t, tn } = useI18n();
  const STEP: Record<Step['id'], { label: string; to: string | null; how?: string }> = {
    seller: { label: t('Save the company that issues the invoices'), to: '/admin/invoices' },
    vat: { label: t('Say whether the company is registered for VAT'), to: '/admin/invoices' },
    efactura: { label: t('Authorise e-Factura at ANAF'), to: '/admin/invoices' },
    catalog: { label: t('Price the plans and publish them to Stripe'), to: '/admin/products' },
    live_payments: { label: t('Take real payments: the live Stripe key'), to: null, how: t('Stripe runs on a test key. Put the live key and its webhook secret in the deployment’s settings and deploy.') },
    mail: { label: t('Send mail'), to: null, how: t('No mail service is set. Put one in the deployment’s settings and deploy: sign-up codes and invoices need it.') },
    ai: { label: t('The AI model answers'), to: '/admin/ai' },
  };
  const issue = (i: Issue): { text: string; to: string | null } => {
    const n = i.count ?? 0;
    switch (i.id) {
      case 'settings': return { text: t('A setting of the deployment is wrong: {detail}', { detail: i.detail ?? '' }), to: null };
      case 'prices_differ': return { text: tn(n, '{n} price at Stripe is missing or differs from the catalog', '{n} prices at Stripe are missing or differ from the catalog'), to: '/admin/products' };
      case 'model_prices': return { text: tn(n, '{n} model price on the provider’s page differs from the one in use', '{n} model prices on the providers’ pages differ from the ones in use'), to: '/admin/ai' };
      case 'invoices_stopped': return { text: tn(n, '{n} invoice stopped and waits for you', '{n} invoices stopped and wait for you'), to: '/admin/invoices' };
      case 'efactura_rejected': return { text: tn(n, 'ANAF rejected {n} invoice in the last 30 days', 'ANAF rejected {n} invoices in the last 30 days'), to: '/admin/invoices' };
      case 'efactura_expiring': return { text: tn(n, 'The e-Factura authorisation ends in {n} day: authorise it again', 'The e-Factura authorisation ends in {n} days: authorise it again'), to: '/admin/invoices' };
      case 'withdrawals': return { text: tn(n, '{n} request to withdraw waits for your decision', '{n} requests to withdraw wait for your decision'), to: '/admin/subscriptions' };
      case 'approvals': return { text: tn(n, '{n} account waits for approval', '{n} accounts wait for approval'), to: '/admin/accounts' };
      case 'vat_ceiling': return { text: t('This year’s turnover is at {n}% of the ceiling for VAT registration', { n }), to: '/admin/invoices' };
      case 'eu_threshold': return { text: t('Sales to consumers in other EU countries are at {n}% of the yearly threshold', { n }), to: '/admin/invoices' };
      case 'ai_above_alert': return { text: tn(n, '{n} account is above the AI cost alert this month', '{n} accounts are above the AI cost alert this month'), to: null };
      case 'ai_budget': return { text: t('{n}% of this month’s AI budget is used', { n }), to: '/admin/settings' };
      case 'check_failed': return { text: t('Could not check {detail}', { detail: i.detail ?? '' }), to: null };
    }
  };
  const may = (to: string | null) => (to && (list.can_act || READABLE.has(to)) ? to : null);
  const steps = list.steps;
  const showSteps = steps.length > 0 && !steps.every(s => s.done);
  if (list.issues.length === 0 && !showSteps) return null;
  const next = steps.findIndex(s => !s.done);
  const done = steps.filter(s => s.done).length;

  return (
    <div className="overflow-hidden rounded-xl border border-ink/10 bg-surface">
      {list.issues.length > 0 && (
        <section aria-labelledby="checklist-now" className={`bg-amber-500/[0.07] px-5 py-3.5 ${showSteps ? 'border-b border-amber-500/25' : ''}`}>
          <h2 id="checklist-now" className="sr-only">{t('Needs you now')}</h2>
          <ul className="space-y-2">
            {list.issues.map((i, k) => {
              const { text, to } = issue(i);
              const link = may(to);
              return (
                <li key={`${i.id}-${k}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                  <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 self-start rounded-full bg-amber-500" />
                  <span className="min-w-0 flex-1 text-ink/85">{text}</span>
                  {link && <Link to={link} className="shrink-0 text-xs font-medium text-accent hover:underline">{t('Open')}</Link>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {showSteps && (
        <section aria-labelledby="checklist-setup" className="p-5">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="checklist-setup" className="font-display text-xl font-normal">{t('Before you sell')}</h2>
            <span className="text-xs text-ink/55">{t('{done} of {all} done', { done, all: steps.length })}</span>
          </div>
          <ol className="mt-3 space-y-2.5">
            {steps.map((s, k) => {
              const look = STEP[s.id];
              const link = may(look.to);
              const why = !s.done ? (look.how ?? s.detail ?? null) : null;
              return (
                <li key={s.id} className="flex items-start gap-2.5 text-sm">
                  <span aria-hidden="true" className={`mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${s.done ? 'bg-accent text-white' : k === next ? 'border-2 border-accent text-accent' : 'border border-ink/25 text-ink/45'}`}>
                    {s.done ? '✓' : k + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className={s.done ? 'text-ink/45 line-through' : 'text-ink/90'}>{look.label}<span className="sr-only">{s.done ? ` (${t('done')})` : ''}</span></p>
                    {why && <p className="mt-0.5 text-xs text-ink/60">{why}</p>}
                  </div>
                  {!s.done && link && <Link to={link} className="shrink-0 text-xs font-medium text-accent hover:underline">{t('Open')}</Link>}
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
}
