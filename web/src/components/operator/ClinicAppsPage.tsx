import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import type { DeskApp } from '../../api/apps';
import { useI18n } from '../../i18n';
import { useFormat } from '../../format';
import { action } from '../buttons';
import { Loading } from '../ui';
import AppUsage from '../AppUsage';

/**
 * Clinic apps registered with Spine, those that wait first and then those open (an open one that misbehaves is closed here). Those that wait before people can sign in to them with Spine (docs/integrations.md, SECURITY.md **M-61**). Someone with the support job looks
 * at the name (is it a clinic's, and not one pretending to be another's or Spine's), the addresses it sends people back to (do they belong to it),
 * and who registered it, and opens it or declines it with a reason its owner reads.
 */
export default function ClinicAppsPage() {
  const { t } = useI18n();
  const format = useFormat();
  const [apps, setApps] = useState<DeskApp[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => { void api.apps.waiting().then(r => setApps(r.apps)).catch(() => setError(t('Could not load this page.'))); }, [t]);
  useEffect(load, [load]);
  return (
    <div>
      <h1 className="font-display text-2xl text-gray-900">{t('Clinic apps')}</h1>
      <p className="mt-1 max-w-2xl text-sm text-gray-600">{t('Check that the name is a clinic’s own, not one pretending to be another’s or Spine’s, and that the addresses belong to it. Open it, or say why not. An open app that misbehaves can be closed: everyone it signed in is signed out of it, and it can send nothing more.')}</p>
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      {apps === null ? <Loading className="mt-4 text-sm text-gray-500" /> : apps.length === 0 ? <p className="mt-6 text-sm text-gray-600">{t('Nothing waits.')}</p> : (
        <ul className="mt-6 space-y-4">{apps.map(a => <Waiting key={a.id} a={a} when={format.dateTime(a.updated_at)} onDone={load} />)}</ul>
      )}
    </div>
  );
}

/** How an app stands with paying for its clinics, in a line for whoever answers its developer. */
export function appPays(b: NonNullable<DeskApp['billing']>, t: (s: string, v?: Record<string, string>) => string, day: (iso: string) => string, now = Date.now()): string {
  if (b.unpaid_since && b.stops_at) return Date.parse(b.stops_at) <= now ? t('Not paid for since {date}: its clinics can add no records', { date: day(b.unpaid_since) }) : t('Not paid for since {date}: its clinics can add records until {until}', { date: day(b.unpaid_since), until: day(b.stops_at) });
  if (b.status && b.status !== 'canceled') return t('Billing is set up');
  return Date.parse(b.free_until) > now ? t('Free until {date}', { date: day(b.free_until) }) : t('Nothing to pay');
}

export function Waiting({ a, when, onDone }: { a: DeskApp; when: string; onDone: () => void }) {
  const { t } = useI18n();
  const format = useFormat();
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [giving, setGiving] = useState(false);
  const [email, setEmail] = useState('');
  const decide = async (decision: 'open' | 'declined') => {
    setBusy(true); setError('');
    try { await api.apps.decide(a.id, decision, note.trim()); onDone(); } catch { setError(t('It was not saved. Check your connection and try again.')); } finally { setBusy(false); }
  };
  const give = async () => {
    setBusy(true); setError('');
    try { await api.apps.give(a.id, email.trim()); onDone(); } catch (err) {
      const code = (err as { code?: string })?.code;
      setError(code === 'no_account' ? t('No account of that address can take it: it must exist, with its address confirmed.') : code === 'has_developer' ? t('Someone gave it to an account already.') : t('It was not saved. Check your connection and try again.'));
      if (code === 'has_developer') onDone();
    } finally { setBusy(false); }
  };
  return (
    <li className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><p className="font-medium text-gray-900">{a.name} <span className="text-sm font-normal text-gray-600">{a.state === 'open' ? t('open') : t('waiting')}</span></p><p className="text-xs text-gray-500">{when}</p></div>
      <dl className="mt-3 grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-gray-500">{t('Registered by')}</dt><dd className="text-gray-900">{a.needs_developer ? t('Nobody now: its developer’s account was deleted. It keeps working for its clinics and patients, and nobody can change it until you give it to an account.') : a.owner_email ?? ''}</dd>
        <dt className="text-gray-500">{t('Contact')}</dt><dd className="text-gray-900">{a.contact}</dd>
        {a.billing && <><dt className="text-gray-500">{t('Paying')}</dt><dd className="text-gray-900">{appPays(a.billing, t, format.date)}</dd></>}
        <dt className="text-gray-500">{t('Returns to')}</dt><dd className="break-all text-gray-900">{a.redirect_uris.join(', ')}</dd>
      </dl>
      {a.keys_changed_at && (!a.reviewed_at || a.keys_changed_at > a.reviewed_at) && <p className="mt-3 text-sm text-gray-900">{t('Its keys were replaced on {date}. Ask its owner why before opening it again.', { date: format.dateTime(a.keys_changed_at) })}</p>}
      {a.state === 'open' && <AppUsage load={() => api.apps.usageForDesk(a.id)} />}
      {giving && <input type="email" aria-label={t('The address of the account to give it to')} placeholder={t('The address of the account to give it to')} value={email} onChange={e => setEmail(e.target.value)} className="mt-3 w-full rounded border border-gray-300 px-3 py-2" />}
      {declining && <textarea aria-label={t('Why, in words its owner reads')} rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)} className="mt-3 w-full rounded border border-gray-300 px-3 py-2" />}
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {giving
          ? <><button type="button" disabled={busy || !email.trim()} onClick={() => void give()} className={action({ size: 'sm' })}>{t('Give it')}</button><button type="button" onClick={() => setGiving(false)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Cancel')}</button></>
          : declining
          ? <><button type="button" disabled={busy || !note.trim()} onClick={() => void decide('declined')} className={action({ kind: 'danger', size: 'sm' })}>{a.state === 'open' ? t('Close it') : t('Decline')}</button><button type="button" onClick={() => setDeclining(false)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Cancel')}</button></>
          : a.state === 'open'
            ? <button type="button" onClick={() => setDeclining(true)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Close it, with a reason')}</button>
            : <><button type="button" disabled={busy} onClick={() => void decide('open')} className={action({ size: 'sm' })}>{t('Open the app')}</button><button type="button" onClick={() => setDeclining(true)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Decline, with a reason')}</button></>}
        {!giving && !declining && a.needs_developer && <button type="button" onClick={() => setGiving(true)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Give it to an account')}</button>}
      </div>
    </li>
  );
}
