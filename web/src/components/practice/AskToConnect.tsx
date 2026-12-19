import { useEffect, useState } from 'react';
import { api, type OwnPractice } from '../../api';
import { doctorName } from '../../practice';
import { useI18n } from '../../i18n';
import { action } from '../buttons';

/**
 * The reader's practice when the band is offered: an open one, reading a link of a patient it is not connected with. Null for anyone else; a failed
 * question about the connection offers the ask as before, which is harmless (one ask for each link, and the patient answers).
 */
export async function askingPractice(shareId: string, ask: Pick<typeof api.practice, 'mine' | 'linkPatient'> = api.practice): Promise<OwnPractice | null> {
  const mine = await ask.mine().then(r => r.practice, () => null);
  if (mine?.state !== 'open') return null;
  const connected = await ask.linkPatient(shareId).then(r => r.connected, () => false);
  return connected ? null : mine;
}

/**
 * On a link a patient sent, for a reader who is signed in to Spine with an open practice (docs/doctors.md): a band that offers to ask the patient to
 * connect, with a short note. The patient made the first move by sending the link; one ask for each link; the answer is never told, so a doctor
 * cannot tell a "no" from a patient who has not looked yet. Anyone else sees nothing here, nor a doctor the patient is connected with already, and
 * the questions are asked of the server only once.
 */
export default function AskToConnect({ shareId }: { shareId: string }) {
  const { t } = useI18n();
  const [practice, setPractice] = useState<OwnPractice | null>(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'asked' | 'failed'>('idle');
  useEffect(() => { let live = true; void askingPractice(shareId).then(p => { if (live) setPractice(p); }); return () => { live = false; }; }, [shareId]);
  if (!practice) return null;
  const ask = async () => {
    setState('busy');
    try { await api.practice.ask(shareId, note.trim()); setState('asked'); setOpen(false); } catch { setState('failed'); }
  };
  return (
    <div className="bg-band px-4 py-3 text-sm text-band-fg sm:px-6">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1">
          {state === 'asked'
            ? t('You asked to connect. The patient sees your profile and your note, and answers when they choose.')
            : t('You are signed in as {name}. If the patient connects with you, you can write to each other and they can share more later.', { name: doctorName(practice) })}
        </p>
        {state !== 'asked' && !open && <button type="button" onClick={() => setOpen(true)} className={action({ kind: 'onBand', size: 'sm' })}>{t('Ask to connect')}</button>}
      </div>
      {open && (
        <form className="mx-auto mt-3 max-w-3xl" onSubmit={e => { e.preventDefault(); void ask(); }}>
          <label htmlFor="ask-note" className="block text-sm">{t('A note for them (optional)')}</label>
          <textarea id="ask-note" rows={2} maxLength={300} value={note} onChange={e => setNote(e.target.value)} className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-2 text-base text-gray-900" />
          <p className="mt-1 text-xs opacity-80">{t('They see your profile and this note. If they say no, you are not told, and you cannot ask again from this link.')}</p>
          {state === 'failed' && <p role="alert" className="mt-1 text-sm text-red-300">{t('The request was not sent. Check your connection and try again.')}</p>}
          <div className="mt-2 flex gap-2">
            <button type="submit" disabled={state === 'busy'} className={action({ kind: 'onBand', size: 'sm' })}>{t('Send the request')}</button>
            <button type="button" onClick={() => setOpen(false)} className="text-sm underline">{t('Cancel')}</button>
          </div>
        </form>
      )}
    </div>
  );
}
