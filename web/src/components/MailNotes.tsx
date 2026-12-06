import { useEffect, useState } from 'react';
import { api } from '../api';
import { Notice } from './AuthCard';
import { secondaryButtonClass } from './buttons';
import { useI18n } from '../i18n';

/**
 * Spine's notes about using it (the occasional note about adding documents and the summary before a trial ends), which a mail's "Stop these emails" turns
 * off: here they are turned on again, or off without a mail in hand. Mail about the account and the reminders the person set are not among them.
 */
export default function MailNotes() {
  const { t } = useI18n();
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { api.mail.notes().then(r => setOn(r.on)).catch(() => setOn(null)); }, []);

  const change = async () => {
    if (on === null) return;
    setError('');
    setBusy(true);
    try { setOn((await api.mail.setNotes(!on)).on); } catch (err) { setError(err instanceof Error ? err.message : t('Could not change this setting')); } finally { setBusy(false); }
  };

  if (on === null) return null;
  return (
    <section className="bg-white border border-gray-200 rounded-lg p-5 mt-6">
      <h3 className="font-medium text-gray-900 mb-1">{t('Notes from Spine')}</h3>
      <p className="text-sm text-gray-500 mb-3">
        {on
          ? t('Now and then a note about adding the documents of an appointment, and a summary before a trial ends. Mail about your account and the reminders you set come either way.')
          : t('Spine sends you no notes about using it. Mail about your account and the reminders you set still come.')}
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      <button type="button" onClick={change} disabled={busy} className={secondaryButtonClass}>{on ? t('Stop the notes') : t('Send me the notes')}</button>
    </section>
  );
}
