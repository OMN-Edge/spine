import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ClinicInbox } from '../../api';
import { device } from '../../core/client';
import { vaultState } from '../../crypto/vault-state';
import { fileOf, inboxAddress, newInbox, openDelivery, openInboxKey, sealReply, type ClinicSaid } from '../../crypto/inbox';
import { useI18n } from '../../i18n';
import { useFormat } from '../../format';
import { action } from '../buttons';
import CardQr from '../CardQr';
import VertebraMark from '../VertebraMark';

/**
 * A clinic's software the patient connected at the desk (docs/integrations.md, SECURITY.md M-60), in the chat panel under the doctors. The device takes
 * in what a clinic sent to the person whose records were open when it was connected (each file as an upload, read as one), keeps a request for a link
 * until the person answers it, and drops what is not signed by the clinic it pinned, saying so.
 */
export interface LinkRequest { inbox: ClinicInbox; delivery: string; clinic: ClinicSaid; hours: number; note: string; at: string }

export function useClinicInboxes(active: boolean) {
  const [inboxes, setInboxes] = useState<ClinicInbox[] | null>(null);
  const [requests, setRequests] = useState<LinkRequest[]>([]);
  const [notices, setNotices] = useState<string[]>([]);
  const busy = useRef(false);
  const { t } = useI18n();
  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const unlocked = vaultState.session()?.unlocked;
      const { inboxes: list } = await api.inboxes.list();
      setInboxes(list);
      if (!unlocked || !device.isOpen()) return;
      const current = (await device.profiles()).current;
      const waiting: LinkRequest[] = [];
      for (const inbox of list.filter(i => i.state === 'open' && i.waiting > 0 && i.profile_id === current)) {
        const key = await openInboxKey(unlocked, inbox.id, inbox.sealed_private_key);
        if (!key) continue;
        let pin = inbox.clinic_pin;
        for (const d of (await api.inboxes.deliveries(inbox.id)).deliveries) try {
          const opened = await openDelivery(unlocked, { id: inbox.id, public_key: inbox.public_key, clinic_pin: pin }, key, d.body);
          if (!opened.ok) {
            // Not from the clinic this inbox was connected to, or not a delivery at all: taken out, and said.
            await api.inboxes.take(inbox.id, d.id);
            setNotices(n => [...n, opened.why === 'malformed'
              ? t('Something sent to “{name}” was not in a form Spine takes, and was not taken in.', { name: inbox.label })
              : t('Something sent to “{name}” was not signed by the clinic you connected, and was not taken in.', { name: inbox.label })]);
            continue;
          }
          if (opened.pinNow) { await api.inboxes.pin(inbox.id, opened.pinNow).catch(() => undefined); pin = opened.pinNow; }
          const e = opened.envelope;
          if (e.kind === 'visit') {
            const files = await Promise.all(e.visit.files.slice(0, 20).map(fileOf));
            if (files.length > 0) await api.sourceFiles.upload(files);
            await api.inboxes.take(inbox.id, d.id);
            setNotices(n => [...n, t('{clinic} sent {n} documents of a visit on {date}. They are being read.', { clinic: e.clinic.name, n: files.length, date: e.visit.date })]);
          } else {
            waiting.push({ inbox, delivery: d.id, clinic: e.clinic, hours: Math.min(720, Math.max(1, Math.round(e.request.hours || 2))), note: (e.request.note ?? '').slice(0, 300), at: e.at });
          }
        } catch {
          // One delivery that fails here (its files did not upload, the connection dropped) is tried again next round; the others go on.
        }
      }
      setRequests(waiting);
    } catch {
      /* The next round tries again; nothing was taken out that was not taken in. */
    } finally {
      busy.current = false;
    }
  }, [t]);
  useEffect(() => {
    const load = () => { if (document.visibilityState === 'visible') void refresh(); };
    load();
    const every = window.setInterval(load, active ? 30_000 : 300_000);
    return () => window.clearInterval(every);
  }, [active, refresh]);
  return { inboxes, requests, notices, dismiss: () => setNotices([]), refresh };
}

/** The connected clinics in the list of conversations, and the way to connect one. */
export function ClinicRows({ inboxes, requests, onOpen, onNew }: { inboxes: ClinicInbox[] | null; requests: LinkRequest[]; onOpen: (id: string) => void; onNew: () => void }) {
  const { t } = useI18n();
  const format = useFormat();
  const open = (inboxes ?? []).filter(i => i.state === 'open');
  return (
    <div>
      {open.length > 0 && (
        <ul className="space-y-0.5">
          {open.map(i => {
            const asks = requests.filter(r => r.inbox.id === i.id).length;
            return (
              <li key={i.id}>
                <button type="button" onClick={() => onOpen(i.id)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-gray-50">
                  <VertebraMark state={asks > 0 ? 'waiting' : 'done'} />
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm text-gray-900">{i.label || t('A clinic’s software')}</span>
                    <span className="block truncate text-xs text-gray-500">{asks > 0 ? t('Asks for a link for the visit') : i.waiting > 0 ? t('Waits for the records it was connected to') : i.last_at ? t('Last sent {when}', { when: format.relative(i.last_at) }) : t('Nothing sent yet')}</span></span>
                  {asks > 0 && <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">{t('Answer')}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <button type="button" onClick={onNew} className="mx-3 mt-1 text-sm text-brand-700 underline">{t('Connect a clinic’s software')}</button>
    </div>
  );
}

/** Making an inbox: a name the person recognises, then the code to show at the desk. */
export function NewClinic({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const [label, setLabel] = useState('');
  const [address, setAddress] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const make = async () => {
    const unlocked = vaultState.session()?.unlocked;
    if (!unlocked) return;
    setBusy(true); setError('');
    try {
      const inbox = await newInbox(unlocked, window.location.origin);
      const profile = (await device.profiles()).current;
      await api.inboxes.create({ id: inbox.id, label: label.trim(), profile_id: profile, public_key: inbox.publicKey, sealed_private_key: inbox.sealedPrivateKey, token_hash: inbox.tokenHash });
      setAddress(await inboxAddress(inbox.code));
    } catch { setError(t('It was not saved. Check your connection and try again.')); } finally { setBusy(false); }
  };
  return (
    <div className="flex-1 overflow-y-auto px-4 py-4">
      <h3 className="font-display text-xl text-gray-900">{t('Connect a clinic’s software')}</h3>
      {address ? (
        <>
          <p className="mt-2 text-sm text-gray-700">{t('Show this code to the clinic’s software at the desk. It can then send each visit’s documents to these records, and ask for a link for the visit, which you answer here.')}</p>
          <CardQr text={address} label={t('The code for the clinic’s software')} className="mx-auto mt-4 h-56 w-56" />
          <p className="mt-3 text-xs text-gray-500">{t('The code lets the clinic send, never read. Anyone who sees it could send too: show it only at the desk. You can disconnect the clinic here at any time.')}</p>
          <button type="button" onClick={onDone} className={`mt-4 ${action({ full: true })}`}>{t('Done')}</button>
        </>
      ) : (
        <form className="mt-3" onSubmit={e => { e.preventDefault(); void make(); }}>
          <label htmlFor="clinic-label" className="block text-sm text-gray-700">{t('Which clinic is it?')}</label>
          <input id="clinic-label" value={label} maxLength={80} onChange={e => setLabel(e.target.value)} placeholder={t('Clinica Albastră')} className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-base" />
          <p className="mt-1 text-xs text-gray-500">{t('Only you see this name. What the clinic sends goes into the records open now.')}</p>
          {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
          <button type="submit" disabled={busy || !label.trim()} className={`mt-4 ${action({ full: true })}`}>{t('Show the code')}</button>
        </form>
      )}
    </div>
  );
}

/** One connected clinic: what it asks now, and disconnecting it. */
export function ClinicView({ inbox, requests, onChanged }: { inbox: ClinicInbox; requests: LinkRequest[]; onChanged: () => void }) {
  const { t } = useI18n();
  const format = useFormat();
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState('');
  const answer = async (r: LinkRequest, yes: boolean) => {
    const unlocked = vaultState.session()?.unlocked;
    if (!unlocked) return;
    setBusy(true);
    setError('');
    try {
      // The link is made of the records open now: only those the clinic was connected to may be given.
      if (yes && (await device.profiles()).current !== inbox.profile_id) { setError(t('Open the records this clinic was connected to first, then give the link.')); return; }
      const key = await openInboxKey(unlocked, inbox.id, inbox.sealed_private_key);
      if (!key) return;
      if (yes) {
        const made = await api.share.create({ label: r.clinic.name, scope: 'all', expires_hours: r.hours, include_scans: true, require_approval: false });
        await api.inboxes.reply(inbox.id, await sealReply(key, r.clinic.box_key, { v: 1, kind: 'link', address: made.url, until: made.expires_at }));
      } else {
        await api.inboxes.reply(inbox.id, await sealReply(key, r.clinic.box_key, { v: 1, kind: 'declined' }));
      }
      await api.inboxes.take(inbox.id, r.delivery);
      onChanged();
    } finally { setBusy(false); }
  };
  const mine = requests.filter(r => r.inbox.id === inbox.id);
  return (
    <div className="flex-1 overflow-y-auto px-4 py-4">
      <h3 className="font-display text-xl text-gray-900">{inbox.label || t('A clinic’s software')}</h3>
      <p className="mt-1 text-sm text-gray-600">{t('Connected on {date}. It sends each visit’s documents to these records.', { date: format.date(inbox.created_at) })}</p>
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      {inbox.waiting > 0 && mine.length === 0 && <p className="mt-3 text-sm text-gray-700">{t('Something waits from this clinic. It is taken in when the records it was connected to are open.')}</p>}
      {mine.map(r => (
        <div key={r.delivery} className="mt-4 rounded-lg border border-dashed border-brand-200 bg-white p-3">
          <p className="text-sm font-medium text-gray-900">{t('{clinic} asks for a link for the visit, for {hours} hours', { clinic: r.clinic.name, hours: r.hours })}</p>
          {r.note && <p className="mt-1 text-sm text-gray-700">{r.note}</p>}
          <p className="mt-1 text-xs text-gray-500">{t('The link holds everything in these records and ends on its own. You can end it sooner from Share.')}</p>
          <div className="mt-3 flex gap-2">
            <button type="button" disabled={busy} onClick={() => void answer(r, true)} className={action({ size: 'sm' })}>{t('Give the link')}</button>
            <button type="button" disabled={busy} onClick={() => void answer(r, false)} className={action({ kind: 'outlined', size: 'sm' })}>{t('No')}</button>
          </div>
        </div>
      ))}
      <div className="mt-6 text-sm">
        {ending ? (
          <span className="flex items-center gap-3">
            <button type="button" onClick={async () => { await api.inboxes.end(inbox.id); onChanged(); }} className="font-medium text-red-600 hover:underline">{t('Disconnect it')}</button>
            <button type="button" onClick={() => setEnding(false)} className="text-gray-500 hover:underline">{t('Cancel')}</button>
          </span>
        ) : <button type="button" onClick={() => setEnding(true)} className="text-gray-500 hover:underline">{t('Disconnect this clinic’s software')}</button>}
      </div>
    </div>
  );
}
