import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type ClinicApp } from '../api';
import { useI18n } from '../i18n';
import { action } from '../components/buttons';
import { Loading } from '../components/ui';
import AppUsage from '../components/AppUsage';

/**
 * Registering a clinic's app with Spine (docs/integrations.md, SECURITY.md **M-61**): its name, the addresses it sends people back to, and the public
 * halves of its keys. A person at Spine looks at it before anyone can sign in to it; a change sends it back to them. An app on a server gets a secret,
 * shown once; one in a page or on a phone proves itself by PKCE alone.
 */
export default function ClinicApps() {
  const { t } = useI18n();
  const [apps, setApps] = useState<ClinicApp[] | null>(null);
  const [secret, setSecret] = useState<{ id: string; value: string } | null>(null);
  // A new form after each registration, so what was just sent is not left in it.
  const [round, setRound] = useState(0);
  const load = useCallback(() => { void api.apps.mine().then(r => setApps(r.apps)).catch(() => setApps([])); }, []);
  useEffect(load, [load]);
  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <h1 className="font-display text-3xl text-gray-900">{t('Clinic apps')}</h1>
      <p className="mt-2 text-gray-700">{t('Register an app a clinic uses, so its patients and doctors can sign in to it with Spine. The guides say what it may do and how it should look:')} <Link to="/developers" className="text-brand-700 underline">{t('Build a clinic app on Spine')}</Link>.</p>
      {secret && (
        <div role="status" className="mt-5 rounded-lg border border-brand-200 bg-white p-4">
          <p className="font-medium text-gray-900">{t('The app’s secret, shown once')}</p>
          <p className="mt-1 break-all font-mono text-sm text-gray-900">{secret.value}</p>
          <p className="mt-1 text-sm text-gray-600">{t('Keep it on the app’s server as you keep its other secrets. Spine keeps only its hash.')}</p>
        </div>
      )}
      {apps === null ? <Loading className="mt-6" /> : (
        <ul className="mt-6 space-y-4">{apps.map(a => <AppCard key={a.id} app={a} onChanged={load} onSecret={value => setSecret({ id: a.id, value })} />)}</ul>
      )}
      {apps !== null && apps.length < 5 && <AppForm key={round} onDone={(made, s) => { if (s) setSecret({ id: made.id, value: s }); setRound(r => r + 1); load(); }} />}
    </div>
  );
}

function AppCard({ app, onChanged, onSecret }: { app: ClinicApp; onChanged: () => void; onSecret: (s: string) => void }) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const state = { review: t('Waiting for a person at Spine'), open: t('Open: people can sign in to it'), declined: t('Not open') }[app.state];
  return (
    <li className="rounded-lg border border-gray-200 bg-white p-4">
      <p className="font-medium text-gray-900">{app.name}</p>
      <p className="text-sm text-gray-600">{state}</p>
      {app.review_note && <p className="mt-1 text-sm text-gray-800">{app.review_note}</p>}
      <dl className="mt-3 grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-gray-500">client_id</dt><dd className="break-all font-mono text-gray-900">{app.id}</dd>
        <dt className="text-gray-500">{t('Returns to')}</dt><dd className="break-all text-gray-900">{app.redirect_uris.join(', ')}</dd>
      </dl>
      <p className="mt-3 flex flex-wrap gap-3 text-sm">
        <button type="button" onClick={() => setEditing(e => !e)} className="text-brand-700 underline">{editing ? t('Cancel') : t('Change')}</button>
        {app.confidential && <button type="button" onClick={() => void api.apps.newSecret(app.id).then(r => onSecret(r.client_secret)).catch(() => undefined)} className="text-gray-600 underline">{t('A new secret')}</button>}
      </p>
      {app.state !== 'review' && <AppUsage load={() => api.apps.usage(app.id)} />}
      {editing && <AppForm app={app} onDone={() => { setEditing(false); onChanged(); }} />}
    </li>
  );
}

function AppForm({ app, onDone }: { app?: ClinicApp; onDone: (made: ClinicApp, secret: string | null) => void }) {
  const { t } = useI18n();
  const [name, setName] = useState(app?.name ?? '');
  const [contact, setContact] = useState(app?.contact ?? '');
  const [uris, setUris] = useState((app?.redirect_uris ?? []).join('\n'));
  const [signKey, setSignKey] = useState(app?.sign_key ?? '');
  const [boxKey, setBoxKey] = useState(app?.box_key ?? '');
  const [confidential, setConfidential] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    const fields = { name: name.trim(), contact: contact.trim(), redirect_uris: uris.split('\n').map(u => u.trim()).filter(Boolean), sign_key: signKey.trim(), box_key: boxKey.trim() };
    try {
      if (app) { const r = await api.apps.change(app.id, fields); onDone(r.app, null); }
      else { const r = await api.apps.register({ ...fields, confidential }); onDone(r.app, r.client_secret); }
    } catch { setError(t('Check the fields: a name, one to five https return addresses, and the two public keys in base64url.')); } finally { setBusy(false); }
  };
  const field = 'mt-1 w-full rounded border border-gray-300 px-3 py-2';
  return (
    <form className="mt-6 rounded-lg border border-gray-200 bg-white p-5" onSubmit={e => { e.preventDefault(); void save(); }}>
      <h2 className="font-medium text-gray-900">{app ? t('Change the app') : t('Register an app')}</h2>
      {app && <p className="text-sm text-gray-600">{t('A change waits for a person at Spine before people can sign in again.')}</p>}
      <label className="mt-3 block text-sm text-gray-700">{t('Its name, as patients and doctors know it')}<input value={name} maxLength={80} onChange={e => setName(e.target.value)} className={field} /></label>
      <label className="mt-3 block text-sm text-gray-700">{t('How Spine reaches whoever runs it')}<input value={contact} maxLength={200} onChange={e => setContact(e.target.value)} className={field} /></label>
      <label className="mt-3 block text-sm text-gray-700">{t('Addresses it sends people back to, one a line')}<textarea rows={2} value={uris} onChange={e => setUris(e.target.value)} placeholder="https://" className={`${field} font-mono text-sm`} /></label>
      <label className="mt-3 block text-sm text-gray-700">{t('Its signing key (Ed25519, public, base64url)')}<input value={signKey} onChange={e => setSignKey(e.target.value)} className={`${field} font-mono text-sm`} /></label>
      <label className="mt-3 block text-sm text-gray-700">{t('Its box key (X25519, public, base64url)')}<input value={boxKey} onChange={e => setBoxKey(e.target.value)} className={`${field} font-mono text-sm`} /></label>
      {!app && <label className="mt-3 flex items-center gap-2 text-sm text-gray-800"><input type="checkbox" checked={confidential} onChange={e => setConfidential(e.target.checked)} />{t('It runs on a server and can keep a secret')}</label>}
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      <button type="submit" disabled={busy || !name.trim()} className={`mt-4 ${action()}`}>{app ? t('Save the change') : t('Register')}</button>
    </form>
  );
}
