import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type DeskKeyView, type JobLevel, type StaffPerson } from '../../api';
import { useI18n } from '../../i18n';
import { useFormat } from '../../format';
import { Notice } from '../AuthCard';
import Pager, { usePage } from '../Pager';
import { giveSupportKey, keyCode } from '../../crypto/support';
import { openDeskKeys, PasswordPrompt, useUnlockedKeys } from './keys';

type Jobs = Pick<StaffPerson, 'support' | 'billing' | 'marketing'>;
const hhmm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

/**
 * Service › People (DESIGN-10 section 1): who holds which job, set person by person, and the operator's log. The administrators are named in the
 * deployment's settings and shown, not changed, here. A change asks for the password again (the server says so), holds from the person's next request,
 * is mailed to them and written in the log. Support needs one step more: the support key, given after the two of you read the same code.
 */
export default function People({ email }: { email: string | null }) {
  const { t } = useI18n();
  const [people, setPeople] = useState<StaffPerson[] | null>(null);
  const [key, setKey] = useState<DeskKeyView | null>(null);
  const [error, setError] = useState('');
  const [logTick, setLogTick] = useState(0);
  const load = useCallback(() => {
    api.admin.people().then(r => setPeople(r.people)).catch(() => setPeople(null));
    api.desk.key().then(setKey).catch(() => setKey(null));
    setLogTick(n => n + 1);
  }, []);
  useEffect(load, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setError('');
    try { await fn(); load(); } catch (err) {
      setError(err instanceof ApiError && err.code === 'needs_second_factor' ? t('A job is given only to an account with two-step sign-in on. Ask the person to turn it on in their account first.')
        : err instanceof ApiError && err.code === 'no_account' ? t('There is no Spine account at this address. The person signs up first.')
        : err instanceof ApiError && err.status === 403 ? t('Type your password again to change jobs: sign out and in, then try again.')
        : err instanceof Error ? err.message : t('Could not save'));
    }
  };
  const covered = (people ?? []).flatMap(p => p.notices && (p.admin || p.support) ? [p.notices] : []);
  const SHORT = [t('Mon'), t('Tue'), t('Wed'), t('Thu'), t('Fri'), t('Sat'), t('Sun')];

  return (
    <div className="space-y-10">
      <section>
        <h1 className="text-xl font-semibold text-gray-900">{t('People')}</h1>
        <p className="mt-1 text-sm text-gray-600">{t('Who holds which job. A job opens pages, never a record.')}</p>
        {error && <div className="mt-4"><Notice kind="error">{error}</Notice></div>}
        <ul className="mt-5 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
          {(people ?? []).map(p => <PersonRow key={p.id} p={p} onChange={(jobs) => void act(() => api.admin.setJobs(p.id, jobs))} keyView={key} email={email} onGiven={load} />)}
        </ul>
        <AddPerson onAdd={(address, jobs) => act(() => api.admin.addPerson(address, jobs))} />
        {covered.length > 0 && <p className="mt-4 text-sm text-gray-600">{t('Someone answers: {hours}.', { hours: covered.map(n => `${n.days.split('').map((d, i) => (d === '1' ? SHORT[i] : null)).filter(Boolean).join(', ')} ${hhmm(n.from)}–${hhmm(n.to)}`).join('; ') })}</p>}
      </section>
      <OperatorLog tick={logTick} />
    </div>
  );
}

function JobSelect({ label, value, onChange, levels }: { label: string; value: JobLevel; onChange: (v: JobLevel) => void; levels: JobLevel[] }) {
  const { t } = useI18n();
  // Support is on or off; billing and marketing each may look, or may change.
  const words: Record<JobLevel, string> = { off: t('off'), look: t('may look'), change: levels.length === 2 ? t('on') : t('may change') };
  return (
    <label className="text-sm text-gray-800">{label}{' '}
      <select value={value} onChange={e => onChange(e.target.value as JobLevel)} className="ml-1 rounded border border-gray-300 bg-white px-2 py-1 text-sm">
        {levels.map(l => <option key={l} value={l}>{words[l]}</option>)}
      </select>
    </label>
  );
}

function PersonRow({ p, onChange, keyView, email, onGiven }: { p: StaffPerson; onChange: (jobs: Jobs) => void; keyView: DeskKeyView | null; email: string | null; onGiven: () => void }) {
  const { t } = useI18n();
  const jobs: Jobs = { support: p.support, billing: p.billing, marketing: p.marketing };
  return (
    <li className="px-4 py-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-medium text-gray-900">{p.name ?? p.email}</span>
        {p.name && <span className="text-sm text-gray-600 break-all">{p.email}</span>}
        {!p.two_step && !p.admin && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">{t('two-step sign-in off: the jobs wait')}</span>}
      </div>
      {p.admin ? (
        <p className="mt-1 text-sm text-gray-600">{t('Administrator, named in the deployment’s settings')}</p>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2">
          <JobSelect label={t('Support')} value={p.support ? 'change' : 'off'} levels={['off', 'change']} onChange={v => onChange({ ...jobs, support: v !== 'off' })} />
          <JobSelect label={t('Billing')} value={p.billing} levels={['off', 'look', 'change']} onChange={v => onChange({ ...jobs, billing: v })} />
          <JobSelect label={t('Marketing')} value={p.marketing} levels={['off', 'look', 'change']} onChange={v => onChange({ ...jobs, marketing: v })} />
          <button type="button" onClick={() => onChange({ support: false, billing: 'off', marketing: 'off' })} className="ml-auto text-sm text-gray-600 hover:text-red-700">{t('Remove')}</button>
        </div>
      )}
      {(p.support || p.admin) && keyView?.current && (
        p.holds_key ? <p className="mt-2 text-sm text-gray-600">{p.key_opened ? t('Holds the support key.') : t('Was given the support key; it opens the next time they open Requests.')}</p>
          : !p.admin && <GiveKey person={p} keyView={keyView} email={email} onGiven={onGiven} />
      )}
    </li>
  );
}

/** Giving the support key: the code of the key the server says is theirs, which they read from their own Requests page; Give only when the two agree. */
function GiveKey({ person, keyView, email, onGiven }: { person: StaffPerson; keyView: DeskKeyView; email: string | null; onGiven: () => void }) {
  const { t } = useI18n();
  const { unlocked, unlock } = useUnlockedKeys(email);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [receiver, setReceiver] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    api.desk.receiver(person.id).then(async r => { setReceiver(r.public_key); setCode(await keyCode(r.public_key, 'person')); }).catch(() => setError(t('This person has not opened Spine yet: they sign in once, then you can give them the key.')));
  }, [open, person.id, t]);
  const give = async () => {
    setError('');
    try {
      const pairs = await openDeskKeys(keyView, unlocked!);
      const pair = keyView.current ? pairs.get(keyView.current) : undefined;
      if (!pair || !receiver) { setError(t('Your device cannot open the support key.')); return; }
      await api.desk.give(person.id, pair.id, await giveSupportKey(unlocked!, pair, receiver));
      onGiven();
    } catch (err) { setError(err instanceof Error ? err.message : t('Could not give the key')); }
  };
  if (!open) return <p className="mt-2 text-sm text-gray-600">{t('Waiting for the support key.')} <button type="button" onClick={() => setOpen(true)} className="font-medium text-brand-700 hover:underline">{t('Give the support key')}</button></p>;
  return (
    <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm">
      {!unlocked ? <PasswordPrompt unlock={unlock} text={t('The support key opens with your account’s keys. Enter your password.')} /> : (
        <>
          <p className="text-gray-800">{t('Ask {name} to open Requests. Their screen shows a code. Give the key only if it is this one:', { name: person.name ?? person.email })}</p>
          <p className="mt-2 font-mono text-lg tracking-wider text-gray-900">{code ?? '…'}</p>
          {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
          <div className="mt-3 flex gap-3">
            <button type="button" disabled={!code} onClick={() => void give()} className="rounded bg-brand-600 px-4 py-1.5 font-medium text-white hover:bg-brand-700 disabled:opacity-40">{t('The codes are the same: give')}</button>
            <button type="button" onClick={() => setOpen(false)} className="rounded border border-gray-300 px-4 py-1.5 text-gray-800 hover:bg-gray-100">{t('Cancel')}</button>
          </div>
        </>
      )}
    </div>
  );
}

function AddPerson({ onAdd }: { onAdd: (email: string, jobs: Jobs) => Promise<void> }) {
  const { t } = useI18n();
  const [address, setAddress] = useState('');
  const [jobs, setJobs] = useState<Jobs>({ support: true, billing: 'off', marketing: 'off' });
  const add = async (e: FormEvent) => { e.preventDefault(); await onAdd(address.trim(), jobs); setAddress(''); };
  return (
    <form onSubmit={e => void add(e)} className="mt-5 rounded-lg border border-gray-200 bg-white p-4">
      <p className="text-sm font-medium text-gray-900">{t('Add a person')}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2">
        <input type="email" required value={address} onChange={e => setAddress(e.target.value)} placeholder={t('The address of their Spine account')} aria-label={t('The address of their Spine account')} className="min-w-[16rem] flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm" />
        <JobSelect label={t('Support')} value={jobs.support ? 'change' : 'off'} levels={['off', 'change']} onChange={v => setJobs({ ...jobs, support: v !== 'off' })} />
        <JobSelect label={t('Billing')} value={jobs.billing} levels={['off', 'look', 'change']} onChange={v => setJobs({ ...jobs, billing: v })} />
        <JobSelect label={t('Marketing')} value={jobs.marketing} levels={['off', 'look', 'change']} onChange={v => setJobs({ ...jobs, marketing: v })} />
        <button type="submit" className="rounded border border-gray-300 px-4 py-1.5 text-sm text-gray-800 hover:bg-gray-100">{t('Add')}</button>
      </div>
    </form>
  );
}

/** The operator's log: who did what, newest first. Never a word of a request. */
function OperatorLog({ tick }: { tick: number }) {
  const { t } = useI18n();
  const format = useFormat();
  const [page, setPage] = usePage();
  const [data, setData] = useState<Awaited<ReturnType<typeof api.admin.log>> | null>(null);
  useEffect(() => { api.admin.log(page).then(setData).catch(() => setData(null)); }, [page, tick]);
  if (!data || data.lines.length === 0) return null;
  const said = (l: (typeof data.lines)[number]) => {
    const who = l.actor ?? t('An erased account');
    const whom = l.subject ?? t('an erased account');
    switch (l.kind) {
      case 'job_given': return t('{who} gave {whom} a job', { who, whom });
      case 'job_changed': return t('{who} changed the jobs of {whom}', { who, whom });
      case 'job_taken': return t('{who} took the jobs of {whom} away', { who, whom });
      case 'support_key_made': return t('{who} made the support key', { who });
      case 'support_key_replaced': return t('{who} made a new support key', { who });
      case 'support_key_given': return t('{who} gave the support key to {whom}', { who, whom });
      case 'key_holding_ended': return t('{whom} no longer holds the support key, having no support job', { whom });
      case 'support_deleted': return t('{whom} deleted a conversation with support (opened on {date})', { whom, date: typeof l.detail?.opened_at === 'string' ? format.date(l.detail.opened_at) : '' });
      default: return `${who}: ${l.kind}`;
    }
  };
  return (
    <section>
      <h2 className="text-base font-semibold text-gray-900">{t('What changed')}</h2>
      <ul className="mt-3 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white text-sm">
        {data.lines.map((l, i) => (
          <li key={i} className="flex flex-wrap gap-x-4 px-4 py-2.5"><span className="w-40 shrink-0 text-gray-600">{format.dateTime(l.at)}</span><span className="min-w-0 flex-1 text-gray-800">{said(l)}</span></li>
        ))}
      </ul>
      <Pager page={page} total={data.total} limit={data.limit} onPage={setPage} />
    </section>
  );
}
