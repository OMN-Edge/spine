import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { vaultState } from '../../crypto/vault-state';
import { openPracticeMessage, practiceKeyCode, sealPracticeMessage, type PracticeMessage } from '../../crypto/practice';
import { sodium, toB64 } from '../../crypto/sodium';
import { keyForConnection } from '../../practice';
import { useI18n } from '../../i18n';
import { useFormat } from '../../format';
import { action } from '../buttons';
import { Icon, iconButton, ICONS, OtherMessage, UserBubble, WriteBox } from '@omn-edge/chat-kit';

/**
 * A conversation between a patient and a doctor (SECURITY.md M-60), the same for both sides: each message is sealed on the device that wrote it to
 * the other side's key and opened here with this account's; the server carries the bytes. The other side's key is the one pinned on this
 * account when the two first connected, so a key the server changed later opens nothing and is said. The doctor can ask to see something;
 * the patient answers by sharing (`onShare`), which writes a message of its own.
 */
export interface ThreadConnection { id: string; state: 'open' | 'ended'; pin: string | null; otherKey: string | null; otherName: string }
interface Opened { seq: number; mine: boolean; at: string; message: PracticeMessage | null }

export default function Thread({ connection, side, onShare, onOpenRecords }: {
  connection: ThreadConnection;
  side: 'patient' | 'doctor';
  /** The patient's side: share something with the doctor, in answer to an ask (its number) or not. */
  onShare?: (ask: { seq: number; text: string } | null) => void;
  /** The doctor's side: open what the patient shares now. */
  onOpenRecords?: () => void;
}) {
  const { t } = useI18n();
  const format = useFormat();
  const [messages, setMessages] = useState<Opened[] | null>(null);
  const [text, setText] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const theirs = useRef<Uint8Array | null>(null);
  const last = useRef(0);

  const loading = useRef<Promise<void> | null>(null);
  // The load of this render: the one `load` runs, so it reads the connection as it is now (its pin arrives after the first load), not as it was.
  const latest = useRef<() => Promise<void>>(async () => undefined);
  const load = useCallback(async () => {
    // One load at a time: two that started from the same last message would both add what came after it.
    if (loading.current) { await loading.current; return; }
    loading.current = latest.current().finally(() => { loading.current = null; });
    await loading.current;
  }, []);
  latest.current = async () => {
    const unlocked = vaultState.session()?.unlocked;
    if (!unlocked) return;
    if (!theirs.current) {
      const trusted = await keyForConnection(connection.id, connection.pin, connection.otherKey);
      if (!trusted) { setError(t('This conversation could not be opened on this device.')); return; }
      if (trusted.key === null) { setChanged(true); return; }
      theirs.current = trusted.key;
      const s = await sodium();
      setCode(await practiceKeyCode(toB64(s, unlocked.publicKey)));
    }
    const { messages: rows } = await api.connections.messages(connection.id, last.current);
    if (rows.length === 0) { setMessages(m => m ?? []); return; }
    // A message whose sealed side is not the one the server says wrote it does not open: a box between two keys reads the same for both.
    const other = side === 'patient' ? 'doctor' : 'patient';
    const opened = await Promise.all(rows.map(async r => {
      const message = await openPracticeMessage(unlocked, theirs.current!, r.body);
      return { seq: r.seq, mine: r.mine, at: r.at, message: message && message.by === (r.mine ? side : other) ? message : null };
    }));
    last.current = rows[rows.length - 1].seq;
    setMessages(m => [...(m ?? []).filter(x => !opened.some(o => o.seq === x.seq)), ...opened]);
    void api.connections.seen(connection.id).catch(() => undefined);
  };

  useEffect(() => {
    theirs.current = null; last.current = 0; setMessages(null); setChanged(false);
    void load().catch(() => setError(t('The conversation could not be loaded. Check your connection.')));
    // New messages, while the page is open and in view.
    const every = window.setInterval(() => { if (document.visibilityState === 'visible') void load().catch(() => undefined); }, 30_000);
    return () => window.clearInterval(every);
  }, [connection.id, connection.pin, connection.otherKey, load, t]);

  const send = async (message: PracticeMessage) => {
    const unlocked = vaultState.session()?.unlocked;
    if (!unlocked || !theirs.current) return;
    setBusy(true);
    setError('');
    try {
      await api.connections.write(connection.id, await sealPracticeMessage(unlocked, theirs.current, message));
      setText('');
      setAsking(false);
      await load();
    } catch (err) {
      setError((err as { code?: string }).code === 'day_limit' ? t('That is fifty messages today. You can write again tomorrow.') : t('The message was not sent. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const write = () => { const v = text.trim(); if (v && !busy) void send({ by: side, kind: asking ? 'ask' : 'text', text: v.slice(0, 4000) }); };

  if (changed) {
    return (
      <p role="alert" className="m-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
        {t('The key Spine gives for {name} is not the one this account kept when you connected. Nothing was opened or sent. Ask them in person whether they changed their account; if not, end the connection.', { name: connection.otherName })}
      </p>
    );
  }

  const answered = new Set((messages ?? []).flatMap(m => (m.message?.kind === 'shared' && m.message.ask !== null ? [m.message.ask] : [])));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ol data-chat-scroll className="flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3" aria-live="polite">
        <li className="text-center text-xs leading-relaxed text-gray-500">
          {t('Between you and {name} only, sealed on your device. Not for emergencies: call 112.', { name: connection.otherName })}
        </li>
        {messages === null && <li className="text-sm text-gray-500">{t('Loading…')}</li>}
        {messages?.map(m => (
          <li key={m.seq} className={m.mine ? 'flex flex-col items-end' : 'flex flex-col items-start'}>
            {m.message === null ? (
              <p className="rounded-lg border border-red-200 px-3 py-2 text-sm text-red-700">{t('This message does not open with the key kept for this conversation.')}</p>
            ) : m.message.kind === 'shared' ? (
              <div className={`max-w-[85%] rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm ${m.mine ? 'text-right' : ''}`}>
                <p className="text-gray-900">{m.message.text}</p>
                <p className="mt-1 text-xs text-gray-500">{t('Shared until {when}', { when: format.dateTime(m.message.until) })}</p>
                {!m.mine && side === 'doctor' && onOpenRecords && (
                  <button type="button" onClick={onOpenRecords} className={`mt-2 ${action({ kind: 'outlined', size: 'sm' })}`}>{t('Open records')}</button>
                )}
              </div>
            ) : m.mine ? (
              <UserBubble>
                {m.message.kind === 'ask' && <span className="mb-1 block text-xs text-gray-500">{t('You asked to see')}</span>}
                {m.message.text}
              </UserBubble>
            ) : (
              <div className="w-full">
                <OtherMessage name={connection.otherName} dashed={m.message.kind === 'ask'}>
                  {m.message.kind === 'ask' && <p className="mb-1 text-xs text-gray-600">{t('Asks to see something you have')}</p>}
                  <p className="whitespace-pre-wrap break-words text-gray-900">{m.message.text}</p>
                  {m.message.kind === 'ask' && side === 'patient' && onShare && connection.state === 'open' && !answered.has(m.seq) && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button type="button" onClick={() => onShare({ seq: m.seq, text: m.message!.text })} className={action({ size: 'sm' })}>{t('Choose what to share')}</button>
                    </div>
                  )}
                </OtherMessage>
              </div>
            )}
            <span className="mt-1 text-xs text-gray-500">{format.relative(m.at)}</span>
          </li>
        ))}
      </ol>
      {error && <p role="alert" className="px-4 pb-1 text-sm text-red-600">{error}</p>}
      {connection.state === 'ended' ? (
        <p className="border-t border-gray-100 px-4 py-3 text-sm text-gray-600">{t('This connection has ended. What was written stays here for you to read.')}</p>
      ) : (
        <form className="border-t border-gray-100 px-3 pt-3" onSubmit={e => { e.preventDefault(); write(); }}>
          {side === 'doctor' && (
            <label className="mb-2 flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={asking} onChange={e => setAsking(e.target.checked)} />
              {t('Ask to see something: the patient chooses what to share')}
            </label>
          )}
          <WriteBox
            id={`write-${connection.id}`} value={text} onChange={setText} disabled={busy || !text.trim()} onSend={write} label={t('Message')}
            placeholder={asking ? t('What would you like to see?') : t('Write to {name}…', { name: connection.otherName })}
            before={side === 'patient' && onShare ? (
              <button type="button" onClick={() => onShare(null)} aria-label={t('Share documents with {name}', { name: connection.otherName })} className={iconButton}>
                <Icon d={ICONS.add} />
              </button>
            ) : undefined}
          />
          <p className="py-2 text-xs text-gray-500">{code ? t('Sealed. Your key code: {code}', { code }) : t('Sealed.')}</p>
        </form>
      )}
    </div>
  );
}
