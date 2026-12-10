import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type AppGrant, type AppScope } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';

/**
 * The clinic apps this person signed in to with Spine, and what each may do (docs/integrations.md, SECURITY.md **M-61**). Ending one stops its
 * sign-in and its visits (the inbox made for it ends); what it already received, it keeps. A link for whoever builds such an app is at the end.
 */
export default function AppsCard() {
  const { t } = useI18n();
  const format = useFormat();
  const [grants, setGrants] = useState<AppGrant[] | null>(null);
  const [ending, setEnding] = useState<string | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => { void api.apps.grants().then(r => setGrants(r.grants.filter(g => g.state === 'open'))).catch(() => setGrants([])); }, []);
  useEffect(load, [load]);
  const WHAT: Record<AppScope, string> = {
    openid: t('signs you in'), email: t('your email address'), profile: t('your name and date of birth'), health: t('your allergies, medicines and conditions'),
    visits: t('sends you visits'), links: t('asks for links for appointments'), practice: t('your practice'), clinic: t('you work in the clinic’s records with it'),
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
              <p className="text-sm text-gray-600">{g.scopes.map(s => WHAT[s]).join(', ')}</p>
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
