import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type ClinicApp } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { action } from '../components/buttons';
import { Loading } from '../components/ui';
import AppUsage from '../components/AppUsage';
import { keyFileText, newAppKeys, openKeyFile, sealKeyFile, type AppKeyFile } from '../crypto/apps';
import { vaultState } from '../crypto/vault-state';
import { saveBlob } from '../save-blob';
import { APP_STATE } from '../components/ClinicAppsCard';

/**
 * Registering a clinic's app with Spine (docs/integrations.md, SECURITY.md **M-61**): its name, the addresses it sends people back to, and its keys,
 * made here on the owner's device. Spine is sent only their public halves; the owner saves the key file, and may keep a copy sealed under their
 * account key (with a second step at sign-in), which Spine cannot open. A person at Spine looks at the app before anyone can sign in to it; a change
 * sends it back to them. Keys are never edited: they are replaced, on their own, and everyone who allowed the app signs in to it again.
 */
export default function ClinicApps() {
  const { t } = useI18n();
  const [apps, setApps] = useState<ClinicApp[] | null>(null);
  const [secret, setSecret] = useState<{ id: string; value: string } | null>(null);
  const [warning, setWarning] = useState('');
  const [secondStep, setSecondStep] = useState(false);
  // A new form after each registration, so what was just sent is not left in it.
  const [round, setRound] = useState(0);
  // Someone who has an app came to change it: the empty form waits behind a button (the review of 2026-12-11).
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => { void api.apps.mine().then(r => setApps(r.apps)).catch(() => setApps([])); }, []);
  useEffect(load, [load]);
  useEffect(() => { api.auth.me().then(me => setSecondStep(!!me.second_factor)).catch(() => setSecondStep(false)); }, []);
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
      {warning && <p role="alert" className="mt-4 text-sm text-red-600">{warning}</p>}
      {apps === null ? <Loading className="mt-6" /> : (
        <ul className="mt-6 space-y-4">{apps.map(a => <AppCard key={a.id} app={a} secondStep={secondStep} onChanged={load} onSecret={value => setSecret({ id: a.id, value })} />)}</ul>
      )}
      {apps !== null && apps.length < 5 && (formOpen(apps.length, adding)
        ? <AppForm key={round} secondStep={secondStep} onDone={(made, s, w) => { if (s) setSecret({ id: made.id, value: s }); setWarning(w ?? ''); setRound(r => r + 1); setAdding(false); load(); }} />
        : <button type="button" onClick={() => setAdding(true)} className={`mt-6 ${action({ kind: 'outlined' })}`}>{t('Register another app')}</button>)}
    </div>
  );
}

/** Whether the registration form is open: always for someone with no app yet, and once asked for otherwise. */
export const formOpen = (apps: number, asked: boolean): boolean => apps === 0 || asked;

/** The key file saved, and the copy kept here or not: what registering or replacing the keys waits for. */
interface KeysReady { file: AppKeyFile; keepCopy: boolean }

/**
 * The app's two key pairs, made on this device: the file to save (with the app's name as it is when saved), and a sealed copy here for an account with a
 * second step. `onReady` is called with them once the owner says the file is saved, and with null while it is not.
 */
function KeyMaker({ appName, secondStep, onReady }: { appName: string; secondStep: boolean; onReady: (ready: KeysReady | null) => void }) {
  const { t } = useI18n();
  const [file, setFile] = useState<AppKeyFile | null>(null);
  const [saved, setSaved] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [keepCopy, setKeepCopy] = useState(false);
  const canKeep = secondStep && !!vaultState.session()?.unlocked;
  useEffect(() => { void newAppKeys(window.location.origin, '').then(setFile); }, []);
  useEffect(() => { onReady(file && saved ? { file: { ...file, app: appName }, keepCopy: keepCopy && canKeep } : null); }, [file, saved, keepCopy, canKeep, appName, onReady]);
  const download = () => {
    if (!file) return;
    const slug = appName.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
    saveBlob(keyFileText({ ...file, app: appName }), `spine-app-keys-${slug}.json`, 'application/json');
    setDownloaded(true);
  };
  return (
    <fieldset className="mt-4 rounded border border-gray-200 p-3">
      <legend className="px-1 text-sm font-medium text-gray-900">{t('The app’s keys')}</legend>
      <p className="text-sm text-gray-700">{t('They are made here, on this device. Spine is sent only their public halves; the private halves are in the key file, for the app’s server.')}</p>
      <p className="mt-1 text-sm text-gray-600">{t('Anyone who has the file can sign as the app. If it is lost, replace the keys: everyone who allowed the app then signs in to it again.')}</p>
      <button type="button" disabled={!file} onClick={download} className={`mt-3 ${action({ kind: 'outlined', size: 'sm' })}`}>{t('Save the key file')}</button>
      <label className="mt-3 flex items-start gap-2 text-sm text-gray-800"><input type="checkbox" className="mt-1" disabled={!downloaded} checked={saved} onChange={e => setSaved(e.target.checked)} />{t('I saved the key file where the app keeps its other secrets')}</label>
      <label className={`mt-2 flex items-start gap-2 text-sm ${canKeep ? 'text-gray-800' : 'text-gray-500'}`}><input type="checkbox" className="mt-1" disabled={!canKeep} checked={keepCopy && canKeep} onChange={e => setKeepCopy(e.target.checked)} />{t('Also keep a copy in my Spine, sealed so only I can open it')}</label>
      {!secondStep && <p className="ml-6 text-xs text-gray-500">{t('For this, turn on a second step at sign-in first, under Account.')}</p>}
    </fieldset>
  );
}

/** Keeps the sealed copy of a key file for an app; a failure is said, and the app stays as it is. */
async function keepCopyOf(appId: string, file: AppKeyFile): Promise<boolean> {
  const unlocked = vaultState.session()?.unlocked;
  if (!unlocked) return false;
  try { await api.apps.keepSealedKeys(appId, await sealKeyFile(unlocked, appId, file)); return true; } catch { return false; }
}

function AppCard({ app, secondStep, onChanged, onSecret }: { app: ClinicApp; secondStep: boolean; onChanged: () => void; onSecret: (s: string) => void }) {
  const { t } = useI18n();
  const format = useFormat();
  const [open, setOpen] = useState<'change' | 'keys' | 'addresses' | null>(null);
  const [error, setError] = useState('');
  const state = t(APP_STATE[app.state]);
  const downloadCopy = async () => {
    setError('');
    const unlocked = vaultState.session()?.unlocked;
    try {
      const file = unlocked ? await openKeyFile(unlocked, app.id, (await api.apps.sealedKeys(app.id)).sealed) : null;
      // A copy of keys this app no longer has (an older file) is not handed out as its keys.
      if (!file || file.sign.public !== app.sign_key || file.box.public !== app.box_key) throw new Error('not this app’s keys');
      saveBlob(keyFileText(file), `spine-app-keys-${app.id}.json`, 'application/json');
    } catch { setError(t('The copy could not be opened. Sign in again and try once more.')); }
  };
  return (
    <li className="rounded-lg border border-gray-200 bg-white p-4">
      <p className="font-medium text-gray-900">{app.name}</p>
      <p className="text-sm text-gray-600">{state}</p>
      {app.review_note && <p className="mt-1 text-sm text-gray-800">{app.review_note}</p>}
      <dl className="mt-3 grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-gray-500">client_id</dt><dd className="break-all font-mono text-gray-900">{app.id}</dd>
        <dt className="text-gray-500">{t('Returns to')}</dt><dd className="break-all text-gray-900">{app.redirect_uris.join(', ')}</dd>
        {app.keys_changed_at && <><dt className="text-gray-500">{t('Keys replaced')}</dt><dd className="text-gray-900">{format.dateTime(app.keys_changed_at)}</dd></>}
        <dt className="text-gray-500">{t('Server addresses')}</dt><dd className="break-all font-mono text-gray-900">{app.share_from.length ? app.share_from.join(', ') : <span className="font-sans">{t('Any (none named)')}</span>}</dd>
      </dl>
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm">
        <button type="button" aria-expanded={open === 'change'} onClick={() => setOpen(o => (o === 'change' ? null : 'change'))} className="text-brand-700 underline">{open === 'change' ? t('Cancel') : t('Change')}</button>
        {app.confidential && <button type="button" onClick={() => void api.apps.newSecret(app.id).then(r => onSecret(r.client_secret)).catch(() => setError(t('It was not saved. Check your connection and try again.')))} className="text-gray-600 underline">{t('A new secret')}</button>}
        {app.has_sealed_keys && <button type="button" onClick={() => void downloadCopy()} className="text-gray-600 underline">{t('Save the key file again')}</button>}
        <button type="button" aria-expanded={open === 'addresses'} onClick={() => setOpen(o => (o === 'addresses' ? null : 'addresses'))} className="text-gray-600 underline">{open === 'addresses' ? t('Cancel') : t('Set the server’s addresses')}</button>
        <button type="button" aria-expanded={open === 'keys'} onClick={() => setOpen(o => (o === 'keys' ? null : 'keys'))} className="text-gray-600 underline">{open === 'keys' ? t('Cancel') : t('Replace the keys')}</button>
      </p>
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      {app.state !== 'review' && <AppUsage load={() => api.apps.usage(app.id)} />}
      {open === 'change' && <AppForm app={app} secondStep={secondStep} onDone={() => { setOpen(null); onChanged(); }} />}
      {open === 'keys' && <ReplaceKeys app={app} secondStep={secondStep} onDone={() => { setOpen(null); onChanged(); }} />}
      {open === 'addresses' && <ServerAddresses app={app} onDone={() => { setOpen(null); onChanged(); }} />}
    </li>
  );
}

/**
 * The addresses the app's server asks for patients' key shares from (docs/clinic-backbone.md, step 11): Spine answers only those, so the app's key file
 * copied off its server is of no use for that. Saved at once: it only narrows what the key can do.
 */
function ServerAddresses({ app, onDone }: { app: ClinicApp; onDone: () => void }) {
  const { t } = useI18n();
  const [text, setText] = useState(app.share_from.join('\n'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    try { await api.apps.shareFrom(app.id, text.split('\n').map(a => a.trim()).filter(Boolean)); onDone(); } catch { setError(t('Check the addresses: one IP address a line, ten at most.')); } finally { setBusy(false); }
  };
  return (
    <form className="mt-4 rounded-lg border border-gray-200 p-4" onSubmit={e => { e.preventDefault(); void save(); }}>
      <h2 className="font-medium text-gray-900">{t('The server’s addresses')}</h2>
      <p className="mt-1 text-sm text-gray-700">{t('Spine gives patients’ keys only to requests from these addresses, so a copy of the app’s key file is of no use anywhere else. One IP address a line, ten at most; leave it empty to allow any.')}</p>
      <label className="mt-3 block text-sm text-gray-700">{t('Server addresses')}<textarea rows={2} value={text} onChange={e => setText(e.target.value)} placeholder="203.0.113.7" className="mt-1 w-full rounded border border-gray-300 px-3 py-2 font-mono text-sm" /></label>
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      <button type="submit" disabled={busy} className={`mt-4 ${action()}`}>{t('Save the change')}</button>
    </form>
  );
}

function ReplaceKeys({ app, secondStep, onDone }: { app: ClinicApp; secondStep: boolean; onDone: () => void }) {
  const { t } = useI18n();
  const [ready, setReady] = useState<KeysReady | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const replace = async () => {
    if (!ready) return;
    setBusy(true); setError('');
    try {
      await api.apps.replaceKeys(app.id, { sign_key: ready.file.sign.public, box_key: ready.file.box.public });
      if (ready.keepCopy && !(await keepCopyOf(app.id, ready.file))) { setError(t('The keys are replaced, but the copy was not kept here. Keep the file you saved.')); return; }
      onDone();
    } catch { setError(t('It was not saved. Check your connection and try again.')); } finally { setBusy(false); }
  };
  return (
    <div className="mt-4 rounded-lg border border-gray-200 p-4">
      <h2 className="font-medium text-gray-900">{t('Replace the app’s keys')}</h2>
      <p className="mt-1 text-sm text-gray-700">{t('Do this when the key file is lost or someone else may have it. Everyone who allowed the app must sign in to it again, and it waits for a person at Spine before anyone can.')}</p>
      <KeyMaker appName={app.name} secondStep={secondStep} onReady={setReady} />
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      <button type="button" disabled={busy || !ready} onClick={() => void replace()} className={`mt-4 ${action({ kind: 'danger' })}`}>{t('Replace the keys')}</button>
    </div>
  );
}

function AppForm({ app, secondStep, onDone }: { app?: ClinicApp; secondStep: boolean; onDone: (made: ClinicApp, secret: string | null, warning?: string) => void }) {
  const { t } = useI18n();
  const [name, setName] = useState(app?.name ?? '');
  const [contact, setContact] = useState(app?.contact ?? '');
  const [uris, setUris] = useState((app?.redirect_uris ?? []).join('\n'));
  const [confidential, setConfidential] = useState(true);
  const [keys, setKeys] = useState<KeysReady | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    const fields = { name: name.trim(), contact: contact.trim(), redirect_uris: uris.split('\n').map(u => u.trim()).filter(Boolean) };
    try {
      if (app) { const r = await api.apps.change(app.id, fields); onDone(r.app, null); return; }
      if (!keys) return;
      const r = await api.apps.register({ ...fields, sign_key: keys.file.sign.public, box_key: keys.file.box.public, confidential });
      const kept = !keys.keepCopy || await keepCopyOf(r.app.id, { ...keys.file, app: fields.name });
      onDone(r.app, r.client_secret, kept ? undefined : t('The app is registered, but the copy was not kept here. Keep the file you saved.'));
    } catch { setError(t('Check the fields: a name and one to five https return addresses.')); } finally { setBusy(false); }
  };
  const field = 'mt-1 w-full rounded border border-gray-300 px-3 py-2';
  return (
    <form className="mt-6 rounded-lg border border-gray-200 bg-white p-5" onSubmit={e => { e.preventDefault(); void save(); }}>
      <h2 className="font-medium text-gray-900">{app ? t('Change the app') : t('Register an app')}</h2>
      {app && <p className="text-sm text-gray-600">{t('A change waits for a person at Spine before people can sign in again.')}</p>}
      <label className="mt-3 block text-sm text-gray-700">{t('Its name, as patients and doctors know it')}<input value={name} maxLength={80} onChange={e => setName(e.target.value)} className={field} /></label>
      <label className="mt-3 block text-sm text-gray-700">{t('How Spine reaches whoever runs it')}<input value={contact} maxLength={200} onChange={e => setContact(e.target.value)} className={field} /></label>
      <label className="mt-3 block text-sm text-gray-700">{t('Addresses it sends people back to, one a line')}<textarea rows={2} value={uris} onChange={e => setUris(e.target.value)} placeholder="https://" className={`${field} font-mono text-sm`} /></label>
      {!app && <label className="mt-3 flex items-center gap-2 text-sm text-gray-800"><input type="checkbox" checked={confidential} onChange={e => setConfidential(e.target.checked)} />{t('It runs on a server and can keep a secret')}</label>}
      {!app && <KeyMaker appName={name.trim()} secondStep={secondStep} onReady={setKeys} />}
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      <button type="submit" disabled={busy || !name.trim() || (!app && !keys)} className={`mt-4 ${action()}`}>{app ? t('Save the change') : t('Register')}</button>
    </form>
  );
}
