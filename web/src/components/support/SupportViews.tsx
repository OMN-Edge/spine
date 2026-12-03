import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../api';
import { useI18n } from '../../i18n';
import { languageName } from '../../i18n/useTranslation';
import { useFormat } from '../../format';
import ReceiptSpine from '../ReceiptSpine';
import VertebraMark from '../VertebraMark';
import { SupportKeyChanged, type OpenedSupportRequest, type SupportContext } from './useSupport';
import { readingOnly, useProfiles } from '../../profiles';

/**
 * The person's side of a conversation with support, in the chat panel (DESIGN-10 section 4): the form that writes to a person, a request's conversation
 * with the short spine while it waits, and its row in the list of conversations, named by what was asked and marked with the vertebra.
 */

/** "A person reads it today." or the next start, in the reader's own time and words. */
export function useWaitSentence(hours: { now: boolean; next: string | null } | null): string {
  const { t, lang } = useI18n();
  const format = useFormat();
  if (!hours) return t('A person reads it as soon as one can.');
  if (hours.now) return t('A person reads it today.');
  if (!hours.next) return t('A person reads it as soon as one can.');
  const next = new Date(hours.next);
  const day = (d: Date) => d.toLocaleDateString('en-CA');
  const today = new Date();
  const tomorrow = new Date(today.getTime() + 86_400_000);
  const time = format.time(next);
  if (day(next) === day(today)) return t('A person reads it today from {time}.', { time });
  if (day(next) === day(tomorrow)) return t('A person reads it tomorrow from {time}.', { time });
  return t('A person reads it on {day} from {time}.', { day: next.toLocaleDateString(lang, { weekday: 'long' }), time });
}

export function WriteToPerson({ initial, context, onSend, contact, onAcceptKey }: { initial: string; context: SupportContext; onSend: (text: string) => Promise<void>; contact: string | null; onAcceptKey: (publicKey: string) => void }) {
  const { t, lang } = useI18n();
  const [text, setText] = useState(initial);
  const [all, setAll] = useState(false);
  const [state, setState] = useState<'idle' | 'busy' | 'no_key' | 'day' | 'failed'>('idle');
  // The key refused and its code, as they were when the message was not sent: what the person compares is what they accept.
  const [changed, setChanged] = useState<SupportKeyChanged | null>(null);
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setState('busy'); setChanged(null);
    try { await onSend(text.trim()); setState('idle'); } catch (err) {
      if (err instanceof SupportKeyChanged) { setChanged(err); setState('idle'); return; }
      const code = err instanceof ApiError ? err.code : undefined;
      setState(code === 'no_key' ? 'no_key' : code === 'day_limit' ? 'day' : 'failed');
    }
  };
  const lines = [
    t('The page you are on: {page}', { page: t(context.page) }),
    t('Your device: {device}', { device: context.device === 'a phone' ? t('a phone') : t('a computer') }),
    t('Your browser: {browser}', { browser: context.browser || t('not known') }),
    t('Spine’s version: {version}', { version: context.version }),
    // The language by its name in the screen's own ("română", not "ro"), and whether the records were open as a sentence, not a "da" (F-15).
    t('The language of the screens: {language}', { language: languageName(context.language, lang) }),
    context.records_open ? t('Your records were open') : t('Your records were not open'),
    ...(context.help_shown.length > 0 ? [t('The help the assistant showed you: {texts}', { texts: context.help_shown.join(', ') })] : []),
  ];
  return (
    <form onSubmit={e => void send(e)} className="space-y-3 text-sm">
      <label htmlFor="support-text" className="block font-medium text-gray-900">{t('What do you need help with?')}</label>
      <textarea id="support-text" value={text} onChange={e => setText(e.target.value)} rows={5} maxLength={4000} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900" />
      <p className="text-gray-700">{context.device === 'a phone' ? t('Goes with it: the page you are on ({page}), your phone and browser. Nothing from your documents.', { page: t(context.page) }) : t('Goes with it: the page you are on ({page}), your computer and browser. Nothing from your documents.', { page: t(context.page) })}</p>
      {all ? <ul className="list-disc space-y-0.5 pl-5 text-xs text-gray-600">{lines.map(l => <li key={l}>{l}</li>)}</ul>
        : <button type="button" onClick={() => setAll(true)} className="text-sm text-brand-700 hover:underline">{t('See all of it')}</button>}
      {state === 'no_key' && <p role="alert" className="text-red-700">{contact ? t('Nobody answers here yet. Write to {contact}.', { contact }) : t('Nobody answers here yet.')}</p>}
      {changed && (
        <div role="alert" className="space-y-2 text-red-700">
          <p>{t('The key your messages are sealed to has changed since you last wrote. Ask support for its code and send only if it is {code}.', { code: changed.keyCode })}</p>
          <button type="button" onClick={() => { onAcceptKey(changed.publicKey); setChanged(null); }} className="text-brand-700 underline underline-offset-2">{t('The codes match')}</button>
        </div>
      )}
      {state === 'day' && <p role="alert" className="text-red-700">{t('You have written twenty messages today. Write again tomorrow.')}</p>}
      {state === 'failed' && <p role="alert" className="text-red-700">{t('Could not send. Check your connection and try again.')}</p>}
      <button type="submit" disabled={state === 'busy' || !text.trim()} className="rounded bg-brand-600 px-4 py-1.5 font-medium text-white hover:bg-brand-700 disabled:opacity-40">{t('Send')}</button>
      <p className="text-xs text-gray-500">{t('Sealed for Spine’s support. The server cannot read it.')}</p>
    </form>
  );
}

export function SupportThread({ r, code, hours, onReply, children }: { r: OpenedSupportRequest; code: string | null; hours: { now: boolean; next: string | null } | null; onReply: (text: string) => Promise<void>; children?: React.ReactNode }) {
  const { t } = useI18n();
  const format = useFormat();
  const wait = useWaitSentence(hours);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [originals, setOriginals] = useState<Set<number>>(new Set());
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true); setError('');
    try { await onReply(text.trim()); setText(''); } catch { setError(t('Could not send. Check your connection and try again.')); } finally { setBusy(false); }
  };
  const waiting = r.row.state === 'waiting';
  const lastPerson = [...r.messages].reverse().find(m => m.author === 'person' && m.kind === 'text');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div data-chat-scroll className="flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 text-sm">
        {!r.key && <p className="text-gray-600">{t('This conversation was sealed with a key this account no longer has. Support can still read it.')}</p>}
        {r.messages.filter(m => m.kind === 'text').map(m => m.author === 'person' ? (
          <div key={m.seq} className="flex justify-end"><p className="max-w-[85%] whitespace-pre-wrap break-words rounded-xl rounded-br-md bg-brand-50 px-3.5 py-2 text-gray-900">{m.text ?? '…'}</p></div>
        ) : (
          <div key={m.seq}>
            <div className="rounded-lg border border-gray-200 bg-white px-3.5 py-3">
              <p className="mb-1.5 flex items-center gap-2 font-medium text-gray-900"><VertebraMark />{m.name ? t('{name}, Spine', { name: m.name }) : 'Spine'}</p>
              {/* In the person's language; the answerer's own words one press away (the reply was translated when it was sent). */}
              <p className="whitespace-pre-wrap break-words text-gray-900">{(originals.has(m.seq) && typeof m.payload?.original === 'string' ? m.payload.original : m.text) ?? t('This message does not open.')}</p>
            </div>
            <p className="mt-1 text-xs text-gray-500">{format.relative(m.at)}
              {typeof m.payload?.original === 'string' && <> <button type="button" onClick={() => setOriginals(s => { const n = new Set(s); if (n.has(m.seq)) n.delete(m.seq); else n.add(m.seq); return n; })} className="ml-2 text-brand-700 hover:underline">{originals.has(m.seq) ? t('Show translation') : t('Show original')}</button></>}
            </p>
          </div>
        ))}
        {children}
        {waiting && lastPerson && (
          <div className="pt-1">
            <ReceiptSpine facts={[
              { id: 'sent', state: 'done', children: <span className="text-gray-800">{t('Sent {when}', { when: format.relative(lastPerson.at) })}</span> },
              { id: 'read', state: 'waiting', children: <span className="text-gray-800">{wait}</span> },
              { id: 'answer', state: 'ahead', children: <span className="text-gray-800">{t('The answer comes here, and a mail tells you')}</span> },
            ]} />
          </div>
        )}
        {r.row.state === 'closed' && r.row.closed_at && <p className="flex items-center justify-center gap-2 text-xs text-gray-600"><VertebraMark />{t('Closed by support on {date}', { date: format.date(r.row.closed_at) })}</p>}
      </div>
      <form onSubmit={e => void send(e)} className="px-3 pb-3 pt-1">
        <div className="flex items-end gap-2 rounded-xl border border-gray-200 bg-gray-50/60 py-1.5 pl-3.5 pr-1.5 focus-within:border-brand-300 focus-within:bg-white">
          <textarea value={text} onChange={e => setText(e.target.value)} rows={1} maxLength={4000} aria-label={t('Your message')} placeholder={waiting ? t('Add something…') : t('Reply…')} className="max-h-40 min-h-[2rem] flex-1 resize-none bg-transparent py-1.5 text-sm text-gray-900 placeholder:text-gray-500 focus:outline-none" />
          <button type="submit" disabled={busy || !text.trim()} aria-label={t('Send')} title={t('Send')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white hover:bg-brand-700 disabled:bg-gray-200 disabled:text-gray-500">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
          </button>
        </div>
        {error && <p role="alert" className="px-1 pt-1 text-xs text-red-600">{error}</p>}
        {code && <p className="px-1 pt-2 text-[11px] text-gray-500">{t('Sealed. Key code {code}', { code })}</p>}
      </form>
    </div>
  );
}

/** A request in the list of conversations: its topic, the vertebra, and a second line that says support and its state. Its bin asks more, since it deletes for both sides. */
export function SupportRow({ r, current, onOpen, onDelete }: { r: OpenedSupportRequest; current: boolean; onOpen: () => void; onDelete: () => Promise<void> }) {
  const { t } = useI18n();
  const format = useFormat();
  const [asking, setAsking] = useState(false);
  useEffect(() => { if (!current) setAsking(false); }, [current]);
  const state = r.row.state === 'closed' ? t('Closed by support on {date}', { date: format.date(r.row.closed_at ?? r.row.last_at) })
    : r.row.last_from === 'support' ? (r.row.answered_by ? t('{name}, from support, answered {when}', { name: r.row.answered_by, when: format.relative(r.row.last_at) }) : t('Support answered {when}', { when: format.relative(r.row.last_at) }))
    : t('With support: waits for a person');
  return (
    <li>
      <div className={`group flex items-center gap-1 rounded-lg ${current ? 'bg-brand-50' : 'hover:bg-gray-50'}`}>
        <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2 text-left">
          <VertebraMark state={r.row.state === 'waiting' ? 'waiting' : 'done'} />
          <span className="min-w-0 flex-1">
            <span className={`block truncate text-sm text-gray-900 ${r.unread ? 'font-semibold' : ''}`}>{r.unread && <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-brand-600 align-middle" aria-label={t('Unread')} />}{r.topic ?? t('A conversation with support')}</span>
            <span className="block truncate text-xs text-gray-500">{state}</span>
          </span>
        </button>
        <button type="button" onClick={() => setAsking(true)} title={t('Delete this conversation')} aria-label={t('Delete this conversation')} className="mr-1 shrink-0 rounded-lg p-1.5 text-gray-500 opacity-60 transition hover:bg-gray-100 hover:text-gray-700 hover:opacity-100 group-hover:opacity-100">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 7h14M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3" /></svg>
        </button>
      </div>
      {asking && (
        <div role="alertdialog" aria-labelledby={`del-${r.row.id}`} className="mx-1 mb-2 mt-1 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">
          <p id={`del-${r.row.id}`} className="font-medium">{t('Delete this conversation?')}</p>
          <p className="mt-1">{t('Every message in it, yours and ours, is removed; database backups made earlier keep them, sealed, for a few days. When you write to support again, nobody there will be able to look back at it.')}</p>
          {r.row.state === 'waiting' && <p className="mt-1">{t('The question that waits is taken back with it, and nobody will answer it.')}</p>}
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => void onDelete()} className="rounded bg-red-600 px-3 py-1.5 font-medium text-white hover:bg-red-700">{t('Delete for good')}</button>
            <button type="button" autoFocus onClick={() => setAsking(false)} className="rounded border border-gray-300 bg-white px-3 py-1.5 text-gray-800 hover:bg-gray-50">{t('Keep the conversation')}</button>
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * Letting the one who answers read the records (T-174, DESIGN-10 section 4b): the ask, as a card from that person by name, with "Allow for 24 hours" and
 * "No"; once allowed, until when and Stop. Nothing is given before the press. Only the person the open records belong to (or a child's guardian) can
 * give it: someone let in only to view another's records is told so.
 */
export function RecordsCards({ r, onAllow, onNo, onStop }: {
  r: OpenedSupportRequest;
  onAllow: (ask: { by: string; name: string | null; person: string | null; ask: number }) => Promise<void>;
  onNo: () => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const { t } = useI18n();
  const format = useFormat();
  const { people } = useProfiles(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const records = r.messages.filter(m => m.kind !== 'text');
  const lastAsk = [...records].reverse().find(m => m.kind === 'records_ask' && m.payload);
  const after = lastAsk ? records.filter(m => m.seq > lastAsk.seq) : [];
  const answered = after.some(m => m.kind === 'records_grant' || m.kind === 'records_stop');
  const open = people?.profiles.find(p => p.id === people.current) ?? null;
  const viewer = readingOnly(people);
  const access = r.row.access && Date.parse(r.row.access.until) > Date.now() ? r.row.access : null;
  // Each time the one who answers opened them, from the link's own log on this device (the reads of one sitting are one opening).
  const [openings, setOpenings] = useState<string[]>([]);
  useEffect(() => {
    if (!access) { setOpenings([]); return; }
    let live = true;
    const load = () => api.share.detail(access.link).then(d => {
      const times = d.access.recent.map(e => e.accessed_at).sort();
      const sittings: string[] = [];
      for (const at of times) if (!sittings.length || Date.parse(at) - Date.parse(sittings.at(-1)!) > 30 * 60_000) sittings.push(at);
      if (live) setOpenings(sittings.reverse().slice(0, 5));
    }).catch(() => undefined);
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [access?.link]); // eslint-disable-line react-hooks/exhaustive-deps
  const name = lastAsk?.name ?? (access?.by ?? null);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (err) { setError(err instanceof ApiError && err.code === 'nothing_to_share' ? t('There is nothing in these records to show yet.') : t('Could not do it. Try again.')); } finally { setBusy(false); }
  };
  return (
    <>
      {lastAsk && !answered && r.row.state !== 'closed' && (
        <div className="rounded-lg border border-gray-200 bg-white px-3.5 py-3">
          <p className="mb-1.5 flex items-center gap-2 font-medium text-gray-900"><VertebraMark />{name ? t('{name}, Spine', { name }) : 'Spine'}</p>
          <p className="text-gray-900">{t('{name} would like to see your documents, to help with this question.', { name: name ?? 'Spine' })}</p>
          {viewer ? <p className="mt-2 text-gray-700">{t('Only the person these records belong to can let someone read them.')}</p> : (
            <>
              <p className="mt-2 text-gray-900">{open?.name
                ? t('If you allow it, {name} can read {person}’s documents for 24 hours. {name} cannot change anything, and you can stop it at any time.', { name: name ?? 'Spine', person: open.name })
                : t('If you allow it, {name} can read your documents for 24 hours. {name} cannot change anything, and you can stop it at any time.', { name: name ?? 'Spine' })}</p>
              {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
              <div className="mt-3 flex gap-2">
                <button type="button" disabled={busy} onClick={() => void act(() => onAllow({ by: String(lastAsk.payload?.by ?? ''), name, person: open?.name ?? null, ask: lastAsk.seq }))} className="rounded bg-brand-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40">{t('Allow for 24 hours')}</button>
                <button type="button" disabled={busy} onClick={() => void act(onNo)} className="rounded border border-gray-300 px-3.5 py-1.5 text-sm text-gray-800 hover:bg-gray-50 disabled:opacity-40">{t('No')}</button>
              </div>
            </>
          )}
        </div>
      )}
      {lastAsk && answered && (
        <p className="text-xs text-gray-600">{t('{name} asked to see your documents {time}.', { name: name ?? 'Spine', time: format.relative(lastAsk.at) })}{' '}
          {after.find(m => m.kind === 'records_grant') ? t('You allowed it at {time}.', { time: format.time(after.find(m => m.kind === 'records_grant')!.at) }) : ''}</p>
      )}
      {access && (
        <p className="flex items-start gap-2.5 text-gray-800"><VertebraMark state="waiting" />
          <span>{open?.name
            ? t('{name} can read {person}’s documents until {when}.', { name: access.by ?? 'Spine', person: open.name, when: format.dateTime(access.until) })
            : t('{name} can read your documents until {when}.', { name: access.by ?? 'Spine', when: format.dateTime(access.until) })}{' '}
            <button type="button" disabled={busy} onClick={() => void act(onStop)} className="font-medium text-brand-700 hover:underline">{t('Stop')}</button>
          </span>
        </p>
      )}
      {access && error && <p role="alert" className="pl-8 text-sm text-red-700">{error}</p>}
      {access && openings.map(at => <p key={at} className="pl-8 text-xs text-gray-600">{t('{name} opened them {when}.', { name: access.by ?? 'Spine', when: format.relative(at) })}</p>)}
      {!access && after.some(m => m.kind === 'records_stop') && <p className="text-xs text-gray-600">{after.some(m => m.kind === 'records_grant') ? t('You stopped it. Nobody at Spine can read your documents now.') : t('You said no. Nobody at Spine reads your documents.')}</p>}
    </>
  );
}
