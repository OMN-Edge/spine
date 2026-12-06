import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api, type AdminChecklist, type AdminDashboard, type StaffJobs } from '../../api';
import { useI18n } from '../../i18n';
import { useFormat } from '../../format';
import { useIssueWords, type JobId } from '../AdminChecklist';
import VertebraMark from '../VertebraMark';
import { Loading } from '../ui';

export interface TodayData { checklist: AdminChecklist | null; support: { waiting: number; answered: number; oldest_waiting_at: string | null } | null; numbers: AdminDashboard | null }

/**
 * What the operator's side needs to say what waits: the checklist, support's counts, and the numbers for marketing's line. Loaded on every page opened, so that what
 * was just done on one is ticked on the next, then once a minute while the page is in view; ten seconds later while a step is still being checked.
 */
export function useToday(jobs: StaffJobs | null): TodayData | null {
  const { pathname } = useLocation();
  const [data, setData] = useState<TodayData | null>(null);
  // The newest answer asked for and shown: a slow one from before a change must not come back over it.
  const asked = useRef(0);
  const shown = useRef(0);
  useEffect(() => {
    if (!jobs) return;
    let live = true;
    let soon = 0;
    const load = async () => {
      const mine = ++asked.current;
      const [checklist, today, numbers] = await Promise.all([
        api.admin.checklist().catch(() => null),
        api.admin.today().catch(() => null),
        jobs.admin || jobs.marketing !== 'off' ? api.admin.dashboard().catch(() => null) : Promise.resolve(null),
      ]);
      if (mine < shown.current) return;
      shown.current = mine;
      setData({ checklist, support: today?.support ?? null, numbers });
      if (live && checklist?.steps.some(s => s.checking)) { window.clearTimeout(soon); soon = window.setTimeout(() => void load(), 10_000); }
    };
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 60_000);
    return () => { live = false; window.clearInterval(timer); window.clearTimeout(soon); };
  }, [jobs, pathname]);
  return data;
}

export interface WaitLine { text: string; to: string | null; state: 'waiting' | 'ahead' }

/** What waits under each job, in sentences. Support's requests come first: a person is waiting. */
export function useWaits(data: TodayData | null): Record<JobId, WaitLine[]> {
  const { t, tn } = useI18n();
  const format = useFormat();
  const words = useIssueWords();
  const out: Record<JobId, WaitLine[]> = { support: [], billing: [], marketing: [], service: [] };
  if (!data) return out;
  const s = data.support;
  if (s && s.waiting > 0) {
    out.support.push({
      text: s.oldest_waiting_at
        ? tn(s.waiting, '{n} person waits for an answer, since {when}', '{n} people wait for an answer, the oldest since {when}', { when: format.dateTime(s.oldest_waiting_at) })
        : tn(s.waiting, '{n} person waits for an answer', '{n} people wait for an answer'),
      to: '/admin/support/requests', state: 'waiting',
    });
  }
  for (const i of data.checklist?.issues ?? []) {
    const w = words(i);
    out[w.job].push({ text: w.text, to: w.to, state: 'waiting' });
  }
  const steps = data.checklist?.steps ?? [];
  const left = steps.filter(x => !x.done).length;
  if (left > 0) out.service.push({ text: t('Before you sell: {done} of {all} done', { done: steps.length - left, all: steps.length }), to: '/admin/service/setup', state: 'ahead' });
  return out;
}


/** Today: what waits for this person, under each of their jobs' names, in the order a person waiting comes first. */
export default function Today({ jobs, data }: { jobs: StaffJobs; data: TodayData | null }) {
  const { t } = useI18n();
  const format = useFormat();
  const waits = useWaits(data);
  const JOB_NAMES: Record<JobId, string> = { support: t('Support'), billing: t('Billing'), marketing: t('Marketing'), service: t('The service') };
  const holds: Record<JobId, boolean> = { support: jobs.support, billing: jobs.billing !== 'off', marketing: jobs.marketing !== 'off', service: jobs.admin };
  const order: JobId[] = ['support', 'billing', 'service', 'marketing'];
  const shown = order.filter(j => holds[j]);
  const numbers = data?.numbers;
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="text-xl font-semibold text-gray-900">{t('Today')}</h1>
        <span className="text-sm text-gray-600">{format.date(new Date())}</span>
      </div>
      {!data && <Loading className="mt-6 text-sm text-gray-500" />}
      {data && shown.map(job => (
        <section key={job} className="mt-8" aria-labelledby={`today-${job}`}>
          <h2 id={`today-${job}`} className="text-base font-semibold text-gray-900">{JOB_NAMES[job]}</h2>
          <div className="mt-2 rounded-lg border border-gray-200 bg-white">
            {waits[job].length === 0 ? (
              <p className="flex items-center gap-3 px-4 py-3 text-sm text-gray-600">
                {job === 'marketing' && numbers
                  ? t('Nothing waits. {today} sign-ups today, {week} in seven days.', { today: numbers.windows.today.signup ?? 0, week: numbers.windows.days7.signup ?? 0 })
                  : t('Nothing waits.')}
                {job === 'marketing' && <Link to="/admin/marketing/numbers" className="ml-auto text-sm font-medium text-brand-700 hover:underline">{t('Numbers')}</Link>}
              </p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {waits[job].map((w, k) => (
                  <li key={k} className="flex items-center gap-3 px-4 py-3 text-sm">
                    <VertebraMark state={w.state} />
                    <span className="min-w-0 flex-1 text-gray-800">{w.text}</span>
                    {w.to && <Link to={w.to} className="shrink-0 text-sm font-medium text-brand-700 hover:underline">{t('Open')}</Link>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
