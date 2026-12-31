import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { askForPassword } from '../reauth';
import { inputClass, Notice } from './AuthCard';
import { action } from './buttons';
import { msg, useI18n } from '../i18n';
import { useBilling } from '../billing';
import { downloadFromDevice } from '../core/client';
import Working from './Working';

type Capabilities = Awaited<ReturnType<typeof api.sourceFiles.capabilities>>;

/**
 * The account's data: every call to a model is visible (which feature sends what, and where), everything can be taken out, and
 * everything can be deleted, here, at once (GDPR Art. 15, 17, 20; the product's "every AI call is visible").
 */
/**
 * What the account page says of page images, for the way this instance reads (the sentence is a key of the dictionaries). It follows what can really be sent:
 * where uploads are read without images but the switch for sending them is on, a photo and "Read page with AI" still send one, and the page says so.
 */
export function imagesLine(caps: { reading: { mode: string; ocr: boolean; images: boolean }; aiReading: { enabled: boolean } }): string {
  if (caps.reading.images) {
    if (caps.reading.mode === 'multimodal') return msg('Every page, and every photo, is sent as an image to the same provider, which reads it.');
    return caps.reading.ocr
      ? msg('A page with no text, a scanned photo too, is read by local OCR first, and sent as an image to the same provider only when OCR cannot read it. A photo uploaded on its own is always sent.')
      : msg('A page with no text, and every photo, is sent as an image to the same provider, because only a model can read it.');
  }
  return caps.aiReading.enabled
    ? msg('A page with no text is not sent anywhere by itself. A photo you add, and a page you ask to have read with AI, is sent as an image to the same provider.')
    : msg('Pages with no text and photos are not sent anywhere: they are not read, because sending images is switched off on this server.');
}

export default function YourData() {
  const { t } = useI18n();
  const billing = useBilling();
  const { email, setAuthenticated } = useAuth();
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [confirm, setConfirm] = useState('');
  const [wipeConfirm, setWipeConfirm] = useState('');
  const [wipeError, setWipeError] = useState('');
  const [busy, setBusy] = useState(false);
  // What the covering screen says while the request runs (the password may be asked for first, and the answer takes a moment).
  const [erasing, setErasing] = useState<'records' | 'account'>('records');
  const [error, setError] = useState('');
  // The archive is made on this device, which for a large one takes minutes: the screen is covered meanwhile, and a failure is said under the button.
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  useEffect(() => { api.sourceFiles.capabilities().then(setCaps).catch(() => undefined); }, []);

  const exportEverything = async () => {
    try {
      const { fresh } = await api.auth.reauthStatus();
      if (!fresh && !(await askForPassword())) return;
    } catch { return; }
    setExportError('');
    setExporting(true);
    try { await downloadFromDevice('/api/export', 'spine-export.zip'); }
    catch { setExportError(t('The export could not be made. Try again; if it fails again, ask for help from the Help page.')); }
    finally { setExporting(false); }
  };

  /** The password, if it has not been typed lately, asked for before anything covers the screen: the erase routes ask for it, and its dialog must be seen. */
  const typedLately = async (): Promise<boolean> => {
    try {
      const { fresh } = await api.auth.reauthStatus();
      return fresh || (await askForPassword());
    } catch { return false; }
  };

  const remove = async () => {
    setError('');
    if (!(await typedLately())) return;
    setErasing('account');
    setBusy(true);
    try { await api.account.remove(confirm); setAuthenticated(false); } catch (err) {
      // A plan that renews is cancelled first (the server refuses, so nobody is charged after leaving): said in the screen's language, not the server's words.
      const code = err instanceof ApiError ? err.code : null;
      setError(code === 'subscription_active' ? t('This account has a paid plan that renews. Cancel it first (on the plan card), then delete the account: otherwise you would go on being charged.')
        : code === 'withdrawal_open' ? t('You have withdrawn from a purchase that has not been paid back yet. The account can be deleted once it has been.')
        : code === 'billing_unreachable' ? t('The payment service does not answer just now, so the account was not deleted. Try again in a moment.')
        : code === 'deletion_unfinished' ? t('The account was deleted only in part: any paid plan has ended, and some of what is kept here could not be removed. Delete it again to finish; if it fails again, write to us.')
        : err instanceof Error ? err.message : t('Something went wrong. Try again.'));
    } finally { setBusy(false); }
  };

  const wipe = async () => {
    setWipeError('');
    if (!(await typedLately())) return;
    setErasing('records');
    setBusy(true);
    // Every device is signed out, this one too; the next sign-in is with the same password, to an empty archive.
    try { await api.account.wipe(wipeConfirm); setAuthenticated(false); } catch (err) { setWipeError(err instanceof Error ? err.message : t('Something went wrong. Try again.')); } finally { setBusy(false); }
  };
  const typed = (value: string) => value.trim().toLowerCase() === email.toLowerCase();

  const where = caps ? `${caps.aiReading.provider}${caps.aiReading.endpoint ? ` (${caps.aiReading.endpoint})` : ''}` : '';
  const flows: string[] = !caps ? [] : caps.aiReading.connected === false ? [
    t('No AI model is set up on this server, so nothing in your records is sent to one.'),
  ] : [
    t('Reading a document: the text of each document is sent to the model provider, {where}, to read out its details and summary.', { where }),
    t(imagesLine(caps)),
    ...(caps.features?.translation ? [t('Translating: the details and your notes for a document are sent to the provider when someone asks for another language, yours or a recipient’s.')] : []),
    ...(caps.features?.chat ? [t('Asking your records: your question, the conversation so far, and the summaries, notes, results, details and doctors of the matching documents are sent to the provider, with the text of a few pages when the assistant reads them. Never a page image.')] : []),
    ...(caps.features?.linking ? [t('Looking for connected documents: a short card of each of up to seven documents at a time (title, type, clinic, date, summary, details, doctors, test names and your notes) is sent to the provider.')] : []),
    ...(caps.similarity?.enabled ? [t('Finding documents by meaning: a short card of each document (title, type, clinic, date, summary, details, doctors and test names) is sent to the embedding provider.')] : []),
  ];

  return (
    <section className="bg-white border border-gray-200 rounded-lg p-5 mt-6" aria-labelledby="your-data">
      <h2 id="your-data" className="font-medium text-gray-900 mb-1">{t('Your data')}</h2>
      <p className="text-xs text-gray-500 mb-4">
        <Link to="/privacy" className="text-brand-600 hover:underline">{t('Privacy notice')}</Link> · <Link to="/terms" className="text-brand-600 hover:underline">{t('Terms of use')}</Link> · <Link to="/purpose" className="text-brand-600 hover:underline">{t('What Spine is for')}</Link>
      </p>

      {flows.length > 0 && (
        <>
          <h3 className="text-sm font-medium text-gray-900 mb-1">{t('Where your records go')}</h3>
          <ul className="list-disc pl-5 space-y-1 text-xs text-gray-600 mb-4">{flows.map((f, i) => <li key={i}>{f}</li>)}</ul>
        </>
      )}

      <h3 className="text-sm font-medium text-gray-900 mb-1">{t('Take everything with you')}</h3>
      <p className="text-xs text-gray-600 mb-2">{t('Every document with what was read from it, in one ZIP that Spine can read back.')}</p>
      <button type="button" onClick={exportEverything} disabled={exporting} className={`text-sm text-brand-600 hover:underline ${exportError ? 'mb-2' : 'mb-5'}`}>{t('Export everything')}</button>
      {exportError && <p role="alert" className="text-sm text-red-700 mb-5">{exportError}</p>}
      {exporting && <Working text={t('Making your export…')} note={t('A large archive can take a few minutes. Keep this page open: the file is saved when it is ready.')} />}

      <h3 className="text-sm font-medium text-gray-900 mb-1">{t('Start over')}</h3>
      <p className="text-xs text-gray-600 mb-2">{t('This erases every record, file and share link of {email}; their copies in the backups are gone within seven days. The account stays as it is: its address, password, recovery kit, two-factor sign-in, passkeys and plan. Every device is signed out, and you sign in again with the same password to an empty archive. An emergency card you printed stops opening. Type your address to confirm.', { email })}</p>
      <p className="text-xs text-gray-600 mb-2">{t('Anyone you let into records, and anyone who let you into theirs, loses that access: they have to be invited again.')}</p>
      <input value={wipeConfirm} onChange={e => setWipeConfirm(e.target.value)} placeholder={email} aria-label={t('Email')} className={inputClass} />
      {wipeError && <Notice kind="error">{wipeError}</Notice>}
      <button type="button" onClick={wipe} disabled={!typed(wipeConfirm) || busy} className={`${action({ kind: 'danger', size: 'lg', full: true })} mb-5`}>{t('Wipe my records')}</button>

      <h3 className="text-sm font-medium text-gray-900 mb-1">{t('Delete the account')}</h3>
      <p className="text-xs text-gray-600 mb-2">{t('This deletes the account {email}, its records and its files at once; their copies in the backups are gone within seven days. Database backups made earlier keep the account’s row, its wrapped keys and a list of its sealed objects, for a few days. Type your address to confirm.', { email })}</p>
      <p className="text-xs text-gray-600 mb-2">{t('If you have let other people into the records of someone you look after, they lose access to them when this account is deleted.')}</p>
      {billing?.enabled && billing.seat === 'organizer' && <p className="text-xs text-gray-600 mb-2">{t('If other accounts hold a seat in your plan, their seats end when this account is deleted.')}</p>}
      <input value={confirm} onChange={e => setConfirm(e.target.value)} placeholder={email} aria-label={t('Email')} className={inputClass} />
      {error && <Notice kind="error">{error}</Notice>}
      <button type="button" onClick={remove} disabled={!typed(confirm) || busy} className={action({ kind: 'danger', size: 'lg', full: true })}>{t('Delete my account')}</button>
      {busy && <Working text={erasing === 'account' ? t('Deleting your account…') : t('Erasing your records…')} />}
    </section>
  );
}
