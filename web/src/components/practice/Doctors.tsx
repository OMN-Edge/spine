import { useCallback, useEffect, useState } from 'react';
import { api, type ConnectionAsk, type PatientConnection } from '../../api';
import { doctorName } from '../../practice';
import { answersText } from '../../practice-words';
import { useI18n } from '../../i18n';
import { useFormat } from '../../format';
import { action } from '../buttons';
import VertebraMark from '../VertebraMark';
import Thread from './Thread';
import ShareWithDoctor from './ShareWithDoctor';

/**
 * The patient's doctors in the chat panel (docs/doctors.md, SECURITY.md M-60): under the assistant, the doctors this account is connected with and
 * the asks waiting for an answer, each opening a conversation of its own. The assistant is never in one: it is a list of its own above them.
 */
export function useDoctors(active: boolean) {
  const [connections, setConnections] = useState<PatientConnection[] | null>(null);
  const [asks, setAsks] = useState<ConnectionAsk[]>([]);
  const refresh = useCallback(async () => {
    let r = await api.connections.list();
    // A connection that ended (the doctor ended it, or the patient's own ending left a link live) with links still live: this device ends them,
    // and asks again, so what could not be ended stays listed as live and its panel says so.
    if (await endSharesOfEnded(r.connections)) r = await api.connections.list();
    setConnections(r.connections);
    setAsks(r.asks);
  }, []);
  useEffect(() => {
    let live = true;
    const load = () => { if (live && document.visibilityState === 'visible') void refresh().catch(() => undefined); };
    load();
    // Every half a minute while the panel is open, every five otherwise: the dot on the button says a doctor wrote.
    const every = window.setInterval(load, active ? 30_000 : 300_000);
    return () => { live = false; window.clearInterval(every); };
  }, [active, refresh]);
  const unread = (connections ?? []).filter(c => c.unread).length + asks.length;
  return { connections, asks, unread, refresh };
}

/** The doctors in the list of conversations: asks first, then each connection by its last word. */
export function DoctorRows({ connections, asks, current, onOpen, onAsk }: {
  connections: PatientConnection[] | null; asks: ConnectionAsk[]; current: string | null;
  onOpen: (id: string) => void; onAsk: (id: string) => void;
}) {
  const { t } = useI18n();
  const format = useFormat();
  if (!connections || (connections.length === 0 && asks.length === 0)) {
    return <p className="px-3 pb-2 text-xs leading-relaxed text-gray-500">{t('A doctor is listed here after you connect: scan the code at their desk with your phone’s camera, or open their profile’s address.')}</p>;
  }
  return (
    <ul className="space-y-0.5">
      {asks.map(a => (
        <li key={a.id}>
          <button type="button" onClick={() => onAsk(a.id)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-gray-50">
            <VertebraMark state="ahead" />
            <span className="min-w-0 flex-1"><span className="block truncate text-sm text-gray-900">{doctorName(a.doctor)}</span><span className="block truncate text-xs text-gray-500">{t('Asks to connect, after the link you sent')}</span></span>
            <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">{t('Answer')}</span>
          </button>
        </li>
      ))}
      {connections.map(c => (
        <li key={c.id}>
          <button type="button" onClick={() => onOpen(c.id)} aria-current={c.id === current ? 'true' : undefined} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left ${c.id === current ? 'bg-brand-50' : 'hover:bg-gray-50'}`}>
            <VertebraMark state={c.state === 'ended' ? 'ahead' : c.unread ? 'done' : 'waiting'} />
            <span className="min-w-0 flex-1">
              <span className={`block truncate text-sm text-gray-900 ${c.unread ? 'font-semibold' : ''}`}>{doctorName(c.doctor)}</span>
              <span className="block truncate text-xs text-gray-500">
                {c.grants.length > 0 ? t('Sees what you shared until {when}', { when: format.dateTime(c.grants.map(g => g.ends_at).sort().at(-1)!) }) : c.state === 'ended' ? t('No longer connected') : c.last_at ? format.relative(c.last_at) : t('No messages yet')}
              </span>
            </span>
            {c.unread && <span className="h-2 w-2 shrink-0 rounded-full bg-brand-600" aria-label={t('Unread')} />}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Ends each link shared with a doctor, every one tried; false when one could not be ended (it stays live, and the screen must say so). */
export async function endSharesWith(grants: Array<{ share_id: string }>, revoke: (id: string) => Promise<unknown> = id => api.share.revoke(id)): Promise<boolean> {
  let all = true;
  for (const g of grants) await revoke(g.share_id).catch(() => { all = false; });
  return all;
}

/**
 * The links still live with a doctor whose connection has ended, ended from this device: a doctor's ending is learnt here, the next time the patient's
 * Spine asks for its doctors (when it opens, then every few minutes), since only the patient's device may end a link. True when it tried any.
 */
export async function endSharesOfEnded(connections: PatientConnection[], revoke?: (id: string) => Promise<unknown>): Promise<boolean> {
  const left = connections.filter(c => c.state === 'ended' && c.grants.length > 0);
  for (const c of left) await endSharesWith(c.grants, revoke);
  return left.length > 0;
}

/** A doctor's conversation, the sheet to share with them, and ending the connection. */
export function DoctorView({ connection, startSharing, onChanged }: { connection: PatientConnection; startSharing: boolean; onChanged: () => void }) {
  const { t } = useI18n();
  const format = useFormat();
  const [sharing, setSharing] = useState<{ ask: { seq: number; text: string } | null } | null>(startSharing ? { ask: null } : null);
  const [ending, setEnding] = useState(false);
  const [round, setRound] = useState(0);
  const [error, setError] = useState('');
  const name = doctorName(connection.doctor);
  // The links shared with this doctor ended; what could not be ended is said, and stays listed as live once the panel asks again.
  const endShares = async () => {
    if (!(await endSharesWith(connection.grants))) setError(t('Some of what you shared with {name} could not be ended. Check your connection and try again, or end it from Share.', { name }));
  };
  const end = async () => {
    setError('');
    try { await api.connections.end(connection.id); } catch { setError(t('The connection was not ended. Check your connection and try again.')); return; }
    setEnding(false);
    await endShares();
    onChanged();
  };
  const endNow = async () => {
    setError('');
    await endShares();
    onChanged();
  };
  if (sharing) {
    return <ShareWithDoctor connection={{ id: connection.id, pin: connection.pin, doctorKey: connection.doctor.public_key }} doctorName={name} ask={sharing.ask}
      onDone={() => { setSharing(null); setRound(r => r + 1); onChanged(); }} onCancel={() => setSharing(null)} />;
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-gray-100 px-4 py-2 text-xs">
        {/* Two facts, two lines: joined in one they were cut mid-sentence on a phone. */}
        <span className="min-w-0 flex-1 text-gray-600">
          <span className="block truncate">{connection.doctor.practises}</span>
          {connection.doctor.hours && <span className="block truncate">{t('Answers: {when}', { when: answersText(connection.doctor.hours, t) })}</span>}
        </span>
        {connection.state === 'open' && (ending ? (
          <span className="flex items-center gap-2">
            <button type="button" onClick={() => void end()} className="font-medium text-red-600 hover:underline">{t('End the connection')}</button>
            <button type="button" onClick={() => setEnding(false)} className="text-gray-500 hover:underline">{t('Cancel')}</button>
          </span>
        ) : <button type="button" onClick={() => setEnding(true)} className="text-gray-500 hover:underline">{t('Disconnect')}</button>)}
      </div>
      {connection.grants.length > 0 && connection.state === 'open' && (
        <p className="flex items-center gap-2 bg-sky-50 px-4 py-2 text-xs text-sky-900">
          <span className="flex-1">{t('{name} can see what you shared until {when}.', { name, when: format.dateTime(connection.grants.map(g => g.ends_at).sort().at(-1)!) })}</span>
          <button type="button" onClick={() => void endNow()} className="underline">{t('End it now')}</button>
        </p>
      )}
      {/* Ended, and a link this device tried to end is still live (it is tried again each time the panel asks for its doctors). */}
      {connection.grants.length > 0 && connection.state === 'ended' && (
        <p role="alert" className="flex items-center gap-2 px-4 py-2 text-sm text-red-600">
          <span className="flex-1">{t('The connection has ended, but what you shared with {name} could not be ended and stays open to them until {when}. Check your connection and try again, or end it from Share.', { name, when: format.dateTime(connection.grants.map(g => g.ends_at).sort().at(-1)!) })}</span>
          <button type="button" onClick={() => void endNow()} className="underline">{t('Try again')}</button>
        </p>
      )}
      {/* Ended, and every link ended with it: by this device, or by Spine when the practice was closed or its account deleted. */}
      {connection.grants.length === 0 && connection.state === 'ended' && (
        <p className="bg-gray-50 px-4 py-2 text-xs text-gray-600">{t('The connection has ended, and nothing you shared with {name} opens for them any more.', { name })}</p>
      )}
      {error && <p role="alert" className="px-4 py-2 text-sm text-red-600">{error}</p>}
      <Thread key={`${connection.id}-${round}`} side="patient"
        connection={{ id: connection.id, state: connection.state, pin: connection.pin, otherKey: connection.doctor.public_key, otherName: name }}
        onShare={ask => setSharing({ ask })} />
    </div>
  );
}

/** A doctor who read a link asks to connect: who, their note, and three answers. */
export function AskView({ ask, onAnswered }: { ask: ConnectionAsk; onAnswered: (connectionId: string | null) => void }) {
  const { t } = useI18n();
  const format = useFormat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const answer = async (a: 'yes' | 'no' | 'never') => {
    setBusy(true);
    setError('');
    try { const r = await api.connections.answer(ask.id, a); onAnswered(r.connection?.id ?? null); } catch (err) {
      setError((err as { code?: string }).code === 'closed' ? t('This practice is not open now. Answer again once it is.') : (err as { code?: string }).code === 'ended_by_doctor' ? t('This doctor ended the connection with you.') : t('Your answer was not sent. Check your connection and try again.'));
    } finally { setBusy(false); }
  };
  const name = doctorName(ask.doctor);
  return (
    <div className="flex-1 overflow-y-auto px-4 py-4">
      <h3 className="font-display text-xl text-gray-900">{t('{name} asks to connect with you', { name })}</h3>
      <ol className="mt-3 space-y-2 text-sm text-gray-800">
        <li className="flex gap-3"><VertebraMark state="done" className="mt-1 h-[11px] w-[18px]" />{t('You sent a link, and they opened it.')}</li>
        <li className="flex gap-3"><VertebraMark state="done" className="mt-1 h-[11px] w-[18px]" />{t('They asked to connect on {date}. That link is the only way they could reach you.', { date: format.date(ask.created_at) })}</li>
        <li className="flex gap-3"><VertebraMark state="waiting" className="mt-1 h-[11px] w-[18px]" />{t('Your answer. Until you say yes they cannot write to you or see anything more.')}</li>
      </ol>
      <div className="mt-4 rounded-lg border border-gray-200 bg-white p-3">
        <p className="font-medium text-gray-900">{ask.doctor.practises}</p>
        {ask.doctor.places[0] && <p className="text-sm text-gray-600">{ask.doctor.places[0]}</p>}
        {ask.doctor.register?.number && <p className="mt-1 text-xs text-gray-500">{t('{body} {number}, as stated by the doctor.', { body: ask.doctor.register.body.toUpperCase(), number: ask.doctor.register.number })}</p>}
        <a href={`/dr/${ask.doctor.slug}`} target="_blank" rel="noreferrer" className="text-sm text-brand-700 underline">{t('Profile')}</a>
        {ask.note && <p className="mt-3 border-t border-gray-100 pt-3 text-[15px] text-gray-900"><span className="mb-1 block text-xs text-gray-500">{t('Their note')}</span>{ask.note}</p>}
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      <div className="mt-4 flex flex-col gap-2">
        <button type="button" disabled={busy} onClick={() => void answer('yes')} className={action({ full: true })}>{t('Say yes')}</button>
        <button type="button" disabled={busy} onClick={() => void answer('no')} className={action({ kind: 'outlined', full: true })}>{t('Not now')}</button>
        <button type="button" disabled={busy} onClick={() => void answer('never')} className="py-1 text-sm text-brand-700 underline">{t('Do not let them ask again')}</button>
      </div>
      <p className="mt-3 text-xs text-gray-500">{t('Saying yes lets you write to each other. You then choose what they see; nothing is shared until you do.')}</p>
    </div>
  );
}
