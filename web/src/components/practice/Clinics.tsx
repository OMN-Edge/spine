import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ClinicInbox } from '../../api';
import { device } from '../../core/client';
import { vaultState } from '../../crypto/vault-state';
import { clinicDropbox, inboxTrust, openInboxKey, sealReply, sealToClinic } from '../../crypto/inbox';
import { takeInWaiting, type LinkRequest } from '../../inbox-intake';
import { makeMissingEntries } from '../../kept-files';
import { handOver, LinkLeftLive } from '../../practice';
import { useI18n } from '../../i18n';
import { useFormat } from '../../format';
import { action } from '../buttons';
import VertebraMark from '../VertebraMark';

/**
 * A clinic's software the patient connected at the desk (docs/integrations.md, SECURITY.md M-60), in the chat panel under the doctors. The device takes
 * in what a clinic sent to the person whose records were open when it was connected (each file as an upload, read as one), keeps a request for a link
 * until the person answers it, and drops what is not signed by the clinic it pinned, saying so.
 */
export type { LinkRequest };

/**
 * Requests this device answered whose delivery the server has not yet marked taken (that call failed after the answer went). Kept in this browser so
 * the request is not shown again, and a second "Give the link" cannot make a second link; best effort, storage may be off.
 */
const ANSWERED = 'spine.inbox-answered';
function answeredHere(): string[] {
  try { return JSON.parse(localStorage.getItem(ANSWERED) ?? '[]') as string[]; } catch { return []; }
}
function keepAnswered(list: string[]): void {
  try { localStorage.setItem(ANSWERED, JSON.stringify(list.slice(-200))); } catch { /* storage off: the request shows again until it is taken */ }
}
export function rememberAnswered(delivery: string): void {
  const held = answeredHere();
  if (!held.includes(delivery)) keepAnswered([...held, delivery]);
}

/** The requests still to answer: one answered here is left out, and its delivery is marked taken again; once the server takes it, it is forgotten. */
export async function unanswered(requests: LinkRequest[], take: (inbox: string, delivery: string) => Promise<unknown> = (inbox, delivery) => api.inboxes.take(inbox, delivery)): Promise<LinkRequest[]> {
  const held = answeredHere();
  const taken: string[] = [];
  for (const r of requests) if (held.includes(r.delivery)) await take(r.inbox.id, r.delivery).then(() => { taken.push(r.delivery); }, () => undefined);
  if (taken.length > 0) keepAnswered(answeredHere().filter(d => !taken.includes(d)));
  return requests.filter(r => !held.includes(r.delivery));
}

export function useClinicInboxes(active: boolean) {
  const [inboxes, setInboxes] = useState<ClinicInbox[] | null>(null);
  const [requests, setRequests] = useState<LinkRequest[]>([]);
  const [notices, setNotices] = useState<string[]>([]);
  const busy = useRef(false);
  const { t, tn } = useI18n();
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
        const done = await takeInWaiting(unlocked, inbox, text => setNotices(n => [...n, text]), { t, tn });
        waiting.push(...done.requests);
      }
      setRequests(await unanswered(waiting));
      // Scans of the open person's kept before each was an entry among the documents.
      await makeMissingEntries(t);
    } catch {
      /* The next round tries again; nothing was taken out that was not taken in. */
    } finally {
      busy.current = false;
    }
  }, [t, tn]);
  useEffect(() => {
    const load = () => { if (document.visibilityState === 'visible') void refresh(); };
    load();
    const every = window.setInterval(load, active ? 30_000 : 300_000);
    return () => window.clearInterval(every);
  }, [active, refresh]);
  return { inboxes, requests, notices, dismiss: () => setNotices([]), refresh };
}

/** The connected clinics in the list of conversations; a clinic is connected from its own app, with "Sign in with Spine". */
export function ClinicRows({ inboxes, requests, onOpen }: { inboxes: ClinicInbox[] | null; requests: LinkRequest[]; onOpen: (id: string) => void }) {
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
    </div>
  );
}

/** One connected clinic: what it asks now, and disconnecting it. */
export function ClinicView({ inbox, requests, onChanged }: { inbox: ClinicInbox; requests: LinkRequest[]; onChanged: () => void }) {
  const { t, tn } = useI18n();
  const format = useFormat();
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const answer = async (r: LinkRequest, yes: boolean) => {
    const unlocked = vaultState.session()?.unlocked;
    if (!unlocked) return;
    setBusy(true);
    setError('');
    setNote('');
    // Whether the answer reached the clinic's inbox: after that, a failure only leaves the delivery unmarked, and the answer is not given twice.
    let sent = false;
    try {
      // The link is made of the records open now: only those the clinic was connected to may be given.
      if (yes && (await device.profiles()).current !== inbox.profile_id) { setError(t('Open the records this clinic was connected to first, then give the link.')); return; }
      const key = await openInboxKey(unlocked, inbox.id, inbox.sealed_private_key);
      if (!key) { setError(t('This clinic’s connection could not be opened on this device. Nothing was sent.')); return; }
      // Whom the inbox is pinned to, as this device holds it: an app's inbox the server shows with no pin, or as no app's when this browser knows it is one, gives nothing.
      const trust = yes ? await inboxTrust(unlocked, inbox) : null;
      if (trust?.kind === 'changed') { setError(t('This clinic’s connection has changed since you made it, so nothing was shared. Connect it again, or answer No.')); return; }
      if (trust?.kind === 'app') {
        // An app's inbox (SECURITY.md M-61): the link is for one of the app's clinics, and its address goes sealed to that clinic's drop box, so the app's server
        // carries it and cannot open it. A request that names no clinic of the app, or one whose drop box takes nothing now, is not given a link.
        const clinicId = r.clinicId;
        const found = clinicId ? await api.apps.clinic(trust.app, clinicId).catch(() => null) : null;
        if (!clinicId || !found?.dropbox || found.clinic.id !== clinicId) { setError(t('This clinic cannot take a link now. Nothing was shared. Tell the clinic, or answer No.')); return; }
        // Sealed only to a key the app's signing key, as pinned for this inbox when the person allowed the app, vouched for this clinic (M-62).
        const dropbox = await clinicDropbox(trust.key, { app: trust.app, clinic: clinicId }, found);
        if (!dropbox) { setError(t('The app has not vouched for the key this clinic opens links with, so nothing was shared. Tell the clinic, or answer No.')); return; }
        const made = await api.share.create({ label: found.clinic.name, scope: 'all', expires_hours: r.hours, include_scans: true, require_approval: false });
        // The link is live once made: if the clinic is not sent it, it is ended again.
        await handOver(made.id, async () => {
          const sealedAddress = await sealToClinic(made.url, dropbox);
          await api.inboxes.reply(inbox.id, await sealReply(key, r.clinic.box_key, { v: 2, kind: 'link', clinic: clinicId, dropbox_version: dropbox.version, sealed_address: sealedAddress, until: made.expires_at }));
        });
        sent = true;
      } else if (yes) {
        const made = await api.share.create({ label: r.clinic.name, scope: 'all', expires_hours: r.hours, include_scans: true, require_approval: false });
        await handOver(made.id, async () => { await api.inboxes.reply(inbox.id, await sealReply(key, r.clinic.box_key, { v: 1, kind: 'link', address: made.url, until: made.expires_at })); });
        sent = true;
      } else {
        await api.inboxes.reply(inbox.id, await sealReply(key, r.clinic.box_key, { v: 1, kind: 'declined' }));
        sent = true;
      }
      await api.inboxes.take(inbox.id, r.delivery);
      onChanged();
    } catch (err) {
      if (sent) {
        rememberAnswered(r.delivery);
        setNote(t('Your answer was sent. The request goes from this list once Spine has it marked as answered.'));
        onChanged();
        return;
      }
      setError(err instanceof LinkLeftLive ? t('It was not shared, but the link made for it is still open. End it from Share.') : t('Your answer was not sent. Check your connection and try again.'));
    } finally { setBusy(false); }
  };
  const disconnect = async () => {
    setError('');
    try { await api.inboxes.end(inbox.id); onChanged(); } catch { setError(t('It was not disconnected. Check your connection and try again.')); }
  };
  // One answered here leaves at once, before the list is asked again: pressed twice, it would be answered twice.
  const held = answeredHere();
  const mine = requests.filter(r => r.inbox.id === inbox.id && !held.includes(r.delivery));
  // For an app's inbox, the name of the clinic each request is for, as Spine has it: the person sees who will open the link.
  const [clinicNames, setClinicNames] = useState<Record<string, string>>({});
  const wanted = inbox.app_id ? [...new Set(mine.map(r => r.clinicId).filter((id): id is string => !!id))].join(',') : '';
  useEffect(() => {
    if (!wanted || !inbox.app_id) return;
    let live = true;
    void Promise.all(wanted.split(',').map(async id => [id, (await api.apps.clinic(inbox.app_id!, id).catch(() => null))?.clinic.name] as const))
      .then(pairs => { if (live) setClinicNames(Object.fromEntries(pairs.filter((p): p is readonly [string, string] => !!p[1]))); });
    return () => { live = false; };
  }, [wanted, inbox.app_id]);
  return (
    <div className="flex-1 overflow-y-auto px-4 py-4">
      <h3 className="font-display text-xl text-gray-900">{inbox.label || t('A clinic’s software')}</h3>
      <p className="mt-1 text-sm text-gray-600">{t('Connected on {date}. It sends each visit’s documents to these records.', { date: format.date(inbox.created_at) })}</p>
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      {note && <p role="status" className="mt-3 text-sm text-gray-700">{note}</p>}
      {inbox.waiting > 0 && mine.length === 0 && <p className="mt-3 text-sm text-gray-700">{t('Something waits from this clinic. It is taken in when the records it was connected to are open.')}</p>}
      {mine.map(r => (
        <div key={r.delivery} className="mt-4 rounded-lg border border-dashed border-brand-200 bg-white p-3">
          <p className="text-sm font-medium text-gray-900">{tn(r.hours, '{clinic} asks for a link for the visit, for {n} hour', '{clinic} asks for a link for the visit, for {n} hours', { clinic: (r.clinicId && clinicNames[r.clinicId]) || r.clinic.name })}</p>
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
            <button type="button" onClick={() => void disconnect()} className="font-medium text-red-600 hover:underline">{t('Disconnect it')}</button>
            <button type="button" onClick={() => setEnding(false)} className="text-gray-500 hover:underline">{t('Cancel')}</button>
          </span>
        ) : <button type="button" onClick={() => setEnding(true)} className="text-gray-500 hover:underline">{t('Disconnect this clinic’s software')}</button>}
      </div>
    </div>
  );
}
