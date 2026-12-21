import { ApiError } from '../api/http';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type AppGrant, type AppLogEntry, type AppScope } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';

/**
 * The clinic apps this person signed in to with Spine, and what each may do (docs/integrations.md, SECURITY.md **M-61**). Ending one stops its
 * sign-in and its visits (the inbox made for it ends); what it already received, it keeps. Under each, what the app did and when (never what it
 * sent), opened on request. A link for whoever builds such an app is at the end.
 */
/**
 * Where an app's window for sending the patient's whole history stands, with the one button that opens it (docs/integrations.md, "Sending a history"): open until a time, or
 * "Allow it to send my history now" where one may be opened, or when one may be. The patient opens it; no request of an app can.
 */
export function HistoryLine({ history, onOpen }: { history?: AppGrant['history']; onOpen: () => void }) {
  const { t, tn } = useI18n();
  const format = useFormat();
  if (!history) return null;
  if (history.open_until) return <p className="mt-1 text-sm text-gray-600">{t('It may send your history until {time}.', { time: format.dateTime(history.open_until) })}</p>;
  if (history.may_open) {
    return (
      <p className="mt-1 text-sm">
        <button type="button" onClick={onOpen} className="text-brand-700 hover:underline">{t('Allow it to send my history now')}</button>
        <span className="block text-gray-500">{tn(history.hours, 'It can then send the visits it keeps about you much faster, for {n} hour.', 'It can then send the visits it keeps about you much faster, for {n} hours.')}</span>
      </p>
    );
  }
  return history.next_at ? <p className="mt-1 text-sm text-gray-500">{t('You can allow it to send your history again after {time}.', { time: format.dateTime(history.next_at) })}</p> : null;
}

export default function AppsCard() {
  const { t } = useI18n();
  const format = useFormat();
  const [grants, setGrants] = useState<AppGrant[] | null>(null);
  const [ending, setEnding] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const [log, setLog] = useState<AppLogEntry[] | 'failed' | null>(null);
  const showLog = (id: string) => {
    if (shown === id) { setShown(null); return; }
    setShown(id);
    setLog(null);
    void api.apps.grantLog(id).then(r => setLog(r.entries)).catch(() => setLog('failed'));
  };
  const load = useCallback(() => { void api.apps.grants().then(r => setGrants(r.grants.filter(g => g.state === 'open'))).catch(() => setGrants([])); }, []);
  useEffect(load, [load]);
  const WHAT: Record<AppScope, string> = {
    openid: t('signs you in'), email: t('your email address'), profile: t('your name and date of birth'), health: t('your allergies, medicines and conditions'),
    visits: t('sends you visits'), links: t('asks for links for appointments'), practice: t('your practice'), clinic: t('you work in the clinic’s records with it'),
  };
  const DID: Record<AppLogEntry['kind'], string> = {
    allowed: t('You allowed it'), signed_in: t('Signed you in'), sent: t('Sent you a visit or a request'), refused: t('Something it sent was not accepted'), study_taken: t('You took in a large file it sent'), study_declined: t('You declined a large file it sent'),
    study_expired: t('A large file it sent was not taken in time'), history_window: t('You let it send your history'), inbox_ended: t('You stopped its visits'), ended: t('You ended it'),
    dropbox_keyed: t('A new key for a clinic’s drop box'), clinic_created: t('A clinic was created under your account'), recovery_replaced: t('A new recovery key for a clinic'), member_rekeyed: t('A clinic member’s key changed'),
  };
  /** A key change says which clinic and who made it, beside the app and in its log (SECURITY.md M-62). */
  const keyChange = (e: { kind: AppLogEntry['kind']; clinic?: string | null; by?: string | null }) => e.kind === 'dropbox_keyed'
    ? t('{by} made a new key for the drop box of {clinic}', { by: e.by ?? '—', clinic: e.clinic ?? '—' })
    : e.kind === 'recovery_replaced'
      ? t('{by} made a new recovery key for {clinic}', { by: e.by ?? '—', clinic: e.clinic ?? '—' })
      : e.kind === 'member_rekeyed'
        ? t('The key {by} uses for {clinic} was changed', { by: e.by ?? '—', clinic: e.clinic ?? '—' })
      : t('The clinic {clinic} was created under your account', { clinic: e.clinic ?? '—' });
  // Allow the app to send the history now: whatever the answer (a window is open already, or was a short while ago), the card is read again and says where it stands.
  const openHistory = async (id: string) => {
    setError('');
    try { await api.apps.openHistory(id); } catch (err) { if (!(err instanceof ApiError) || err.status !== 409) setError(t('It was not saved. Check your connection and try again.')); }
    load();
  };
  const end = async (id: string) => {
    setError('');
    try { await api.apps.endGrant(id); setEnding(null); load(); } catch { setError(t('It was not saved. Check your connection and try again.')); }
  };
  return (
    <section className="bg-white border border-gray-200 rounded-lg p-5 mt-6">
      <h3 className="font-medium text-gray-900 mb-1">{t('Apps you signed in to with Spine')}</h3>
      <p className="text-sm text-gray-500 mb-3">{t('A clinic’s app you allowed. Ending it stops its sign-in and its visits; what it already received, it keeps.')}</p>
      {grants === null ? null : grants.length === 0 ? <p className="text-sm text-gray-600">{t('None.')}</p> : (
        <ul className="divide-y divide-gray-100">
          {grants.map(g => (
            <li key={g.id} className="py-3">
              <p className="text-gray-900">{g.app?.name ?? t('An app no longer on Spine')} <span className="text-sm text-gray-500">{t('since {date}', { date: format.date(g.created_at) })}</span></p>
              <p className="text-sm text-gray-600">{g.scopes.filter(s => s in WHAT).map(s => WHAT[s]).join(', ')}</p>
              <HistoryLine history={g.history} onOpen={() => void openHistory(g.id)} />
              {(g.alerts ?? []).map((a, i) => <p key={i} className="mt-1 text-sm text-gray-900">{keyChange(a)} <span className="text-gray-500">{format.dateTime(a.at)}</span></p>)}
              {(g.alerts ?? []).length > 0 && <p className="text-sm text-gray-600">{t('If nobody in the clinic made it, end what you allowed and tell the clinic’s owner.')}</p>}
              <button type="button" onClick={() => showLog(g.id)} aria-expanded={shown === g.id} className="mt-1 text-sm text-brand-700 hover:underline">{shown === g.id ? t('Hide what it did') : t('What it did')}</button>
              {shown === g.id && (
                log === null ? <p className="mt-1 text-sm text-gray-500">{t('Loading…')}</p>
                  : log === 'failed' ? <p role="alert" className="mt-1 text-sm text-red-600">{t('Could not load')}</p>
                    : log.length === 0 ? <p className="mt-1 text-sm text-gray-500">{t('Nothing in the last year.')}</p>
                      : (
                        <ol className="mt-2 space-y-1 border-l-2 border-gray-200 pl-3 text-sm">
                          {log.map((e, i) => <li key={i} className="text-gray-700">{e.kind === 'dropbox_keyed' || e.kind === 'clinic_created' || e.kind === 'recovery_replaced' || e.kind === 'member_rekeyed' ? keyChange(e) : DID[e.kind]} <span className="text-gray-500">{format.dateTime(e.at)}</span></li>)}
                        </ol>
                      )
              )}
              <p className="mt-1 text-sm">{ending === g.id
                ? <><button type="button" onClick={() => void end(g.id)} className="font-medium text-red-600 hover:underline">{t('End it')}</button> <button type="button" onClick={() => setEnding(null)} className="ml-3 text-gray-500 hover:underline">{t('Cancel')}</button></>
                : <button type="button" onClick={() => setEnding(g.id)} className="text-gray-600 hover:underline">{t('End what you allowed')}</button>}</p>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      <p className="mt-3 text-sm text-gray-500">{t('Building an app for a clinic?')} <Link to="/clinic-apps" className="text-brand-700 underline">{t('Register it with Spine')}</Link></p>
    </section>
  );
}
