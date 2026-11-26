import { useState } from 'react';
import { api, type ShareRequest } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { countryName } from '../i18n/useTranslation';

/**
 * One browser asking to open a share link, with the buttons that decide it. The device keeps the country the server worked out in `ip_address`
 * (the address itself is never kept) and the visitor's `note`, which is their own words: shown as text, and the owner is told so.
 */
export default function ShareRequestCard({ request, onDecided }: { request: ShareRequest; onDecided: (r: ShareRequest) => void }) {
  const { t, lang } = useI18n();
  const format = useFormat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // A request is approved only after the owner has checked the code with the visitor (SECURITY.md S-40).
  const [same, setSame] = useState(false);

  const decide = async (decision: 'approve' | 'deny') => {
    setBusy(true);
    setError('');
    try {
      const { status } = await api.share.decide(request.id, decision);
      onDecided({ ...request, status, decided_at: new Date().toISOString() });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not save'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-white border border-gray-200 rounded-lg p-4">
      <p className="text-sm font-medium text-gray-900">{request.status === 'pending' ? t('Someone is waiting to open “{label}”', { label: request.link_label ?? t('A share link') }) : request.link_label ?? t('A share link')}</p>
      <dl className="mt-2 text-xs text-gray-600 space-y-1">
        <div><dt className="inline text-gray-500">{t('Asked')}: </dt><dd className="inline">{format.dateTime(request.requested_at)}</dd></div>
        {request.ip_address && <div><dt className="inline text-gray-500">{t('Country')}: </dt><dd className="inline">{countryName(request.ip_address, lang) ?? request.ip_address}</dd></div>}
        {request.note && <div><dt className="inline text-gray-500">{t('Their note')}: </dt><dd className="inline break-words">{request.note}</dd></div>}
      </dl>
      <p className="text-xs text-gray-500 mt-2">{t('The country is worked out from the visitor\'s address and the note is written by them. Neither proves who it is.')}</p>

      {request.status === 'pending' && request.code && (
        <div className="mt-3 rounded-lg bg-gray-50 border border-gray-200 p-3">
          <p className="text-xs text-gray-500">{t('Their code')}</p>
          <p className="font-mono text-lg tracking-widest text-gray-900" data-testid="request-code">{request.code}</p>
          <p className="text-xs text-gray-500 mt-1">{t('Ask them for the code on their screen. Approve only if it is the same.')}</p>
          <label className="flex items-center gap-2 text-sm text-gray-700 mt-2">
            <input type="checkbox" checked={same} onChange={e => setSame(e.target.checked)} />
            {t('It is the same as the one they read to me')}
          </label>
        </div>
      )}

      {request.status === 'pending' ? (
        <div className="flex gap-2 mt-3">
          <button disabled={busy || !request.link_active || (!!request.code && !same)} onClick={() => decide('approve')} className="bg-brand-600 text-white rounded px-4 py-2 text-sm font-medium hover:bg-brand-700 disabled:opacity-50">{t('Approve')}</button>
          <button disabled={busy} onClick={() => decide('deny')} className="border border-gray-200 text-gray-700 rounded-lg px-4 py-2 text-sm hover:bg-gray-50 disabled:opacity-50">{t('Deny')}</button>
        </div>
      ) : (
        <div className="flex items-center gap-3 mt-3">
          <span className={`text-xs font-medium ${request.status === 'approved' ? 'text-green-700' : 'text-gray-500'}`}>
            {request.status === 'approved' ? t('Approved') : t('Denied')}
          </span>
          {request.status === 'approved' && (
            <button disabled={busy} onClick={() => decide('deny')} className="text-xs text-red-500 hover:text-red-700">{t('Withdraw access')}</button>
          )}
        </div>
      )}
      {!request.link_active && request.status === 'pending' && <p className="text-xs text-gray-500 mt-2">{t('This link is no longer active.')}</p>}
      {error && <p className="text-xs text-red-600 mt-2" role="alert">{error}</p>}
    </div>
  );
}
