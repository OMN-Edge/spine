import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type AccountView, type DeskKeyView, type DeskRequestRow, type DeskThreadRequest, type StaffJobs, type SupportKind } from '../../api';
import { inScreens, useI18n } from '../../i18n';
import { useFormat } from '../../format';
import { keyCode, keyText, makeSupportKey, openContext, openForAnswerer, openMessage, requestKeyForSupport, sealMessage, type SupportKeyPair } from '../../crypto/support';
import { helpNames } from 'spine-core/help';
import Markdown from '../Markdown';
import { appFetch, reader, readingShare } from '../../core/client';
import { sharePassCheck } from '../../core/share/keys';
import VertebraMark from '../VertebraMark';
import { AccountFacts, useAccountLines } from './AccountPage';
import { offeredKey, openDeskKeys, PasswordPrompt, takeKey, useUnlockedKeys } from './keys';
import type { UnlockedKeys } from '../../crypto/keys';

/**
 * Support › Requests, the desk (DESIGN-10 section 2): who waits, the whole conversation with one person from its first day with the reply written at its
 * foot, and at the right what the server holds about the account. Everything said is opened here with the support key, which this person's device holds
 * sealed under their own account key (section 3). On a phone the list is one page and the conversation the next.
 */
export interface DeskContext { page?: string; device?: string; browser?: string; version?: string; language?: string; records_open?: boolean; help_shown?: string[]; failed?: string | null; question?: string }
export interface OpenedMessage { seq: number; author: 'person' | 'support'; kind: SupportKind; at: string; name: string | null; text: string | null; payload: Record<string, unknown> | null }
export interface OpenedRequest { row: DeskThreadRequest; key: Uint8Array | null; context: DeskContext | null; messages: OpenedMessage[] }

export async function openThreadRequest(row: DeskThreadRequest, pairs: Map<string, SupportKeyPair>): Promise<OpenedRequest> {
  const pair = pairs.get(row.key_id);
  const key = pair ? await requestKeyForSupport(pair, row.wrapped_support) : null;
  const messages = await Promise.all(row.messages.map(async m => {
    const payload = key ? await openMessage<Record<string, unknown>>(key, row.id, m.author, m.kind, m.body) : null;
    return { seq: m.seq, author: m.author, kind: m.kind, at: m.at, name: m.name, text: typeof payload?.text === 'string' ? payload.text : null, payload };
  }));
  return { row, key, context: key ? await openContext<DeskContext>(key, row.id, row.context) : null, messages };
}

export default function Desk({ jobs, email }: { jobs: StaffJobs; email: string | null }) {
  const { t } = useI18n();
  const { unlocked, unlock } = useUnlockedKeys(email);
  const [view, setView] = useState<DeskKeyView | null>(null);
  const [pairs, setPairs] = useState<Map<string, SupportKeyPair> | null>(null);
  const [offered, setOffered] = useState<SupportKeyPair | null>(null);
  const [failed, setFailed] = useState(false);
  const loadKey = useCallback(async () => {
    try {
      const v = await api.desk.key();
      setView(v);
      if (unlocked) { setOffered(await offeredKey(v, unlocked)); setPairs(await openDeskKeys(v, unlocked)); }
    } catch { setFailed(true); }
  }, [unlocked]);
  useEffect(() => { void loadKey(); }, [loadKey]);

  if (failed) return <p className="text-sm text-red-700">{t('Could not load the requests.')}</p>;
  if (!view) return <p className="text-sm text-gray-500">{t('Loading…')}</p>;
  if (!unlocked) return <PasswordPrompt unlock={unlock} text={t('Requests are sealed. Enter your password to read them.')} />;
  if (!view.current) return <NoKeyYet canMake={view.can_make} unlocked={unlocked} onMade={() => void loadKey()} />;
  if (!pairs) return <p className="text-sm text-gray-500">{t('Opening…')}</p>;
  if (!pairs.has(view.current)) return offered ? <TakeKey pair={offered} unlocked={unlocked} onTaken={() => void loadKey()} /> : <WaitingForKey unlocked={unlocked} />;
  return <DeskOpen pairs={pairs} current={pairs.get(view.current)!} jobs={jobs} unlocked={unlocked} />;
}

function NoKeyYet({ canMake, unlocked, onMade }: { canMake: boolean; unlocked: UnlockedKeys; onMade: () => void }) {
  const { t } = useI18n();
  const [error, setError] = useState('');
  const make = async () => {
    setError('');
    try {
      const made = await makeSupportKey(unlocked);
      await api.desk.makeKey({ id: made.pair.id, public_key: made.publicKey, sealed: made.sealed, replacing: null });
      onMade();
    } catch (err) { setError(err instanceof Error ? err.message : t('Could not make the key')); }
  };
  return (
    <div className="max-w-xl rounded-lg border border-gray-200 bg-white p-5 text-sm">
      <h1 className="text-lg font-semibold text-gray-900">{t('Requests')}</h1>
      {canMake ? (
        <>
          <p className="mt-2 text-gray-800">{t('Before anyone can write to support, the desk needs its key. Your browser makes it and keeps it locked with your account’s key, as it keeps your records’ keys. There is nothing to write down: your recovery kit covers it.')}</p>
          {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
          <button type="button" onClick={() => void make()} className="mt-4 rounded bg-brand-600 px-4 py-1.5 font-medium text-white hover:bg-brand-700">{t('Make the support key')}</button>
        </>
      ) : <p className="mt-2 text-gray-800">{t('The support key is not made yet. The administrator makes it the first time they open Requests.')}</p>}
    </div>
  );
}

/** The code of a key this device holds. The server's copy of it is never shown: a server that swapped one would have both sides read the same code (S-117, S-118). */
function useKeyCode(publicKey: Uint8Array, what: 'support' | 'person'): string | null {
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => { void keyText(publicKey).then(k => keyCode(k, what)).then(setCode); }, [publicKey, what]);
  return code;
}

/** A support key came in a box: taken once its code is the one the administrator reads from their own desk. */
function TakeKey({ pair, unlocked, onTaken }: { pair: SupportKeyPair; unlocked: UnlockedKeys; onTaken: () => void }) {
  const { t } = useI18n();
  const code = useKeyCode(pair.publicKey, 'support');
  const [error, setError] = useState('');
  const take = async () => {
    setError('');
    try { await takeKey(unlocked, pair); onTaken(); } catch { setError(t('Could not do it. Try again.')); }
  };
  return (
    <div className="max-w-xl rounded-lg border border-gray-200 bg-white p-5 text-sm">
      <h1 className="text-lg font-semibold text-gray-900">{t('Requests')}</h1>
      <p className="mt-2 text-gray-800">{t('You were given the support key. Ask the administrator for its code, which their Requests page shows, and take the key only if it is this one:')}</p>
      <p className="mt-3 font-mono text-lg tracking-wider text-gray-900">{code ?? '…'}</p>
      {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
      <button type="button" disabled={!code} onClick={() => void take()} className="mt-4 rounded bg-brand-600 px-4 py-1.5 font-medium text-white hover:bg-brand-700 disabled:opacity-40">{t('The codes match')}</button>
    </div>
  );
}

function WaitingForKey({ unlocked }: { unlocked: UnlockedKeys }) {
  const { t } = useI18n();
  const code = useKeyCode(unlocked.publicKey, 'person');
  return (
    <div className="max-w-xl rounded-lg border border-gray-200 bg-white p-5 text-sm">
      <h1 className="text-lg font-semibold text-gray-900">{t('Waiting for the support key')}</h1>
      <p className="mt-2 text-gray-800">{t('The administrator gives it to you from People. Their screen shows a code; read this one to them, and they give the key only if the two are the same.')}</p>
      <p className="mt-3 font-mono text-lg tracking-wider text-gray-900">{code ?? '…'}</p>
      <p className="mt-3 text-gray-600">{t('Then open this page again.')}</p>
    </div>
  );
}

/** The languages the answerer reads without a translation: their screens' language and the ones under My notices. */
function useReadLanguages(lang: string): Set<string> {
  const [named, setNamed] = useState<string[]>([]);
  useEffect(() => { api.admin.notices().then(r => setNamed(r.notices.languages ?? [])).catch(() => undefined); }, []);
  return useMemo(() => new Set([lang, ...named]), [lang, named]);
}

interface ListRow { row: DeskRequestRow; topic: string | null }

/** What the translator said of a person's message this session (the language it is in, and the translation if it is not the answerer's), by message and language. */
type Checked = { answer: string | null; from: string | null };
const CHECKED = new Map<string, Promise<Checked>>();
/** The same, once it came: read without waiting, so a list loaded again does not show the untranslated words for a moment. */
const CAME = new Map<string, Checked>();
function checkMessage(cacheKey: string, text: string, to: string): Promise<Checked> {
  if (!CHECKED.has(cacheKey)) {
    const asked = api.deskAssist({ mode: 'translate', text, to, person_language: null, answerer_language: to, conversation: [], account: [], context: [] })
      .then(a => { const c = { answer: a.answer, from: a.from ?? null }; CAME.set(cacheKey, c); return c; });
    // A failed check is asked again on the next pass, not remembered.
    asked.catch(() => CHECKED.delete(cacheKey));
    CHECKED.set(cacheKey, asked);
  }
  return CHECKED.get(cacheKey)!;
}

/** The first messages of a conversation whose language is checked whatever the account says: one written in another language turns translation on. */
const FIRST_CHECKED = 3;
/** Translation in a conversation: decided by those first messages, or turned on or off by the answerer, which this browser remembers for the person. */
type TranslateMode = 'auto' | 'on' | 'off';
const modeKey = (userId: string) => `spine.desk.translate.${userId}`;
function useTranslateMode(userId: string | undefined): [TranslateMode, (m: TranslateMode) => void] {
  const read = (): TranslateMode => { try { const v = userId ? localStorage.getItem(modeKey(userId)) : null; return v === 'on' || v === 'off' ? v : 'auto'; } catch { return 'auto'; } };
  const [mode, setMode] = useState<TranslateMode>(read);
  useEffect(() => { setMode(read()); }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (m: TranslateMode) => { setMode(m); try { if (userId) localStorage.setItem(modeKey(userId), m); } catch { /* remembered for this page only */ } };
  return [mode, set];
}

function DeskOpen({ pairs, current, jobs, unlocked }: { pairs: Map<string, SupportKeyPair>; current: SupportKeyPair; jobs: StaffJobs; unlocked: UnlockedKeys }) {
  const { t, lang } = useI18n();
  const code = useKeyCode(current.publicKey, 'support');
  const reads = useReadLanguages(lang);
  const format = useFormat();
  const { userId } = useParams();
  const [waiting, setWaiting] = useState<ListRow[] | null>(null);
  const [answered, setAnswered] = useState<ListRow[] | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const topicOf = async (row: DeskRequestRow): Promise<ListRow> => {
      const pair = pairs.get(row.key_id);
      const key = pair ? await requestKeyForSupport(pair, row.wrapped_support) : null;
      const first = key && row.first ? await openMessage(key, row.id, 'person', 'text', row.first) : null;
      const topic = first?.text ?? null;
      const a = CAME.get(`topic:${row.id}:${lang}`);
      return { row, topic: topic && a?.answer && !(a.from && reads.has(a.from)) ? a.answer : topic };
    };
    // What the person asked, in the answerer's language when it is in one they do not read, whatever the account's language; asked once a session for each request.
    const inTheirs = async ({ row, topic }: ListRow): Promise<ListRow> => {
      if (!topic || CAME.has(`topic:${row.id}:${lang}`)) return { row, topic };
      const a = await checkMessage(`topic:${row.id}:${lang}`, topic.slice(0, 300), lang).catch(() => null);
      return { row, topic: a?.answer && !(a.from && reads.has(a.from)) ? a.answer : topic };
    };
    const load = async () => {
      const [w, a] = await Promise.all([api.desk.requests('waiting'), api.desk.requests('answered')]);
      const [wr, ar] = await Promise.all([Promise.all(w.requests.map(topicOf)), Promise.all(a.requests.map(topicOf))]);
      // The list as written first; the translated topics replace them as they come.
      if (live) { setWaiting(wr); setAnswered(ar); }
      const [wt, at] = await Promise.all([Promise.all(wr.map(inTheirs)), Promise.all(ar.map(inTheirs))]);
      if (live) { setWaiting(wt); setAnswered(at); }
    };
    void load().catch(() => undefined);
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load().catch(() => undefined); }, 30_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [pairs, tick, lang, reads]);

  const item = (r: ListRow, state: 'waiting' | 'done') => (
    <li key={r.row.id}>
      <Link to={`/admin/support/requests/${encodeURIComponent(r.row.user_id)}`} className={`flex gap-3 rounded-lg px-3 py-2.5 ${userId === r.row.user_id ? 'bg-white shadow-sm ring-1 ring-gray-200' : 'hover:bg-white'}`}>
        <span className="pt-1"><VertebraMark state={state} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-gray-900">{r.row.name ?? r.row.email ?? t('An erased account')}</span>
          <span className="block truncate text-sm text-gray-700">{r.topic ?? t('Sealed to a key this device does not hold')}</span>
          <span className="block text-xs text-gray-500">{state === 'waiting' ? t('since {when}', { when: format.relative(r.row.last_at) }) : t('answered on {when}', { when: format.date(r.row.last_at) })}</span>
        </span>
      </Link>
    </li>
  );

  const list = (
    <aside className={`${userId ? 'hidden xl:block' : ''} lg:w-72 lg:shrink-0`}>
      <h2 className="flex items-center gap-2 px-3 text-sm font-semibold text-gray-900">{t('Waiting for you')} <span className="rounded-full bg-gray-200 px-2 text-xs">{waiting?.length ?? 0}</span></h2>
      <ul className="mt-2 space-y-1">{waiting?.map(r => item(r, 'waiting'))}</ul>
      {waiting?.length === 0 && <p className="px-3 text-sm text-gray-600">{t('Nobody is waiting.')}</p>}
      <h2 className="mt-6 flex items-center gap-2 px-3 text-sm font-semibold text-gray-900">{t('Waiting for them')} <span className="rounded-full bg-gray-200 px-2 text-xs">{answered?.length ?? 0}</span></h2>
      <ul className="mt-2 space-y-1">{answered?.map(r => item(r, 'done'))}</ul>
      <Link to="/admin/support/accounts" className="mt-6 block px-3 text-sm font-medium text-brand-700 hover:underline">{t('Everyone')}</Link>
      {code && <p className="mt-6 px-3 text-xs text-gray-600">{t('The support key’s code is {code}. Read it to anyone who asks for it.', { code })}</p>}
    </aside>
  );

  return (
    <div className="flex gap-6">
      {list}
      {userId ? <Thread key={userId} userId={userId} pairs={pairs} jobs={jobs} unlocked={unlocked} onChanged={() => setTick(n => n + 1)} />
        : <div className="hidden flex-1 items-center justify-center text-sm text-gray-500 lg:flex">{waiting && waiting.length > 0 ? t('Open the oldest request on the left.') : t('A request opens here when someone writes.')}</div>}
    </div>
  );
}

/** One person's whole conversation, oldest first, each request beginning with its day and ending with its closing line; the reply at the foot. */
function Thread({ userId, pairs, jobs, unlocked, onChanged }: { userId: string; pairs: Map<string, SupportKeyPair>; jobs: StaffJobs; unlocked: UnlockedKeys; onChanged: () => void }) {
  const { t, lang } = useI18n();
  const accountLines = useAccountLines();
  const contextLines = useContextLines();
  const format = useFormat();
  const navigate = useNavigate();
  const [person, setPerson] = useState<{ id: string; email: string; name: string | null; language: string | null } | null>(null);
  const [requests, setRequests] = useState<OpenedRequest[] | null>(null);
  const [account, setAccount] = useState<AccountView | null>(null);
  const [reply, setReply] = useState('');
  const [asking, setAsking] = useState<null | 'close' | 'records'>(null);
  const [error, setError] = useState('');
  const [gone, setGone] = useState(false);
  const load = useCallback(async () => {
    const r = await api.desk.person(userId);
    setPerson(r.person);
    setRequests(await Promise.all(r.requests.map(x => openThreadRequest(x, pairs))));
  }, [userId, pairs]);
  useEffect(() => { void load().catch(() => setError(t('Could not load the conversation.'))); }, [load, t]);
  useEffect(() => { api.admin.account(userId).then(r => setAccount(r.account)).catch(() => setAccount(null)); }, [userId]);
  // A request the person deleted goes from here as well; the page says so when the one open goes.
  useEffect(() => { if (requests && requests.length === 0) setGone(true); }, [requests]);

  const current = useMemo(() => requests?.filter(r => r.row.state !== 'closed').at(-1) ?? null, [requests]);
  const scroller = useRef<HTMLDivElement>(null);
  const last = requests?.at(-1) ?? null;
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!current?.key || !reply.trim()) return;
    setError('');
    try {
      // Written in the answerer's language; it reaches the person in theirs, with the original beside it.
      const typed = reply.trim();
      const into = replyLanguage && replyLanguage !== lang ? replyLanguage : null;
      // The app's own names of its buttons and pages in the person's language, so a reply names them as their screens do.
      const names = into ? helpNames().map(n => [n, inScreens(into as Parameters<typeof inScreens>[0], n)]).filter(([n, s]) => s !== n).map(([n, s]) => `${n} = ${s}`).join('; ') : '';
      const done = into ? await api.deskAssist({ mode: 'translate', text: typed, to: into, names, person_language: null, answerer_language: lang, conversation: [], account: [], context: [] }) : null;
      // Typed already in the person's language: sent as it is.
      const translated = done?.from === into ? null : done?.answer ?? null;
      if (into && !translated && done?.from !== into) { setError(t('Could not translate the reply. Try again.')); return; }
      await api.desk.write(current.row.id, 'text', await sealMessage(current.key, current.row.id, 'support', 'text', into && translated ? { text: translated, original: typed, original_language: lang, language: into } : { text: typed }));
      setReply('');
      // The note on where the draft came from goes with it; no draft is written again until the person writes.
      setDraft('sent');
      await load();
      onChanged();
    } catch (err) { setError(err instanceof Error ? err.message : t('Could not send')); }
  };
  const close = async () => {
    if (!current) return;
    try { await api.desk.close(current.row.id); setAsking(null); await load(); onChanged(); } catch (err) { setError(err instanceof Error ? err.message : t('Could not close')); }
  };
  const askRecords = async () => {
    if (!current?.key) return;
    try {
      await api.desk.write(current.row.id, 'records_ask', await sealMessage(current.key, current.row.id, 'support', 'records_ask', { by: await keyText(unlocked.publicKey), hours: 24 }));
      setAsking(null); await load(); onChanged();
    } catch (err) { setError(err instanceof Error ? err.message : t('Could not ask')); }
  };
  // The records the person let this answerer read: the share's key, boxed to this account's key, opened here; the reader's page in a new tab.
  /** The share the person allowed, and its key boxed to this answerer: null when it was another's, or there is none. */
  const shareOf = async (r: OpenedRequest): Promise<{ link: string; key: string } | null> => {
    // Only the share the server has recorded, which it checked to be this person's own: a grant is the person's words and could name any (S-121).
    const link = r.row.access?.link;
    const grant = [...r.messages].reverse().find(m => m.kind === 'records_grant' && m.payload?.link === link);
    const key = grant && typeof grant.payload!.key_boxed === 'string' ? await openForAnswerer(unlocked, grant.payload!.key_boxed) : null;
    return key && link ? { link, key } : null;
  };
  const openRecords = async (r: OpenedRequest) => {
    const s = await shareOf(r);
    if (!s) { setError(t('These records were opened to someone else who answers.')); return; }
    window.open(`/share/${encodeURIComponent(s.link)}?for=support#${s.key}`, '_blank', 'noopener');
    // From this press on the assistant can read them too: the share opened in this browser's reader core, as a doctor's browser opens it, and noted to the person.
    try {
      await reader.openShare(s.link, s.key);
      readingShare(s.link, await sharePassCheck(s.key, s.link));
      setShared(s);
    } catch { /* the new tab says what is wrong with the link; the assistant goes on without the records */ }
  };
  const [shared, setShared] = useState<{ link: string; key: string } | null>(null);
  useEffect(() => {
    if (shared && !requests?.some(r => r.row.access?.link === shared.link && Date.parse(r.row.access.until) > Date.now())) setShared(null);
  }, [requests, shared]);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const reopen = async (id: string) => {
    try { await api.desk.reopen(id); await load(); onChanged(); } catch (err) { setError(err instanceof Error ? err.message : t('Could not open it again')); }
  };
  const who = person?.name?.split(/\s+/)[0] ?? person?.email ?? '';
  const context = current?.context ?? last?.context ?? null;
  // The languages the answerer reads: their screens' and the ones they named under My notices. A message in one of them is shown as written.
  const reads = useReadLanguages(lang);
  // What the person's account is in, and what came with the request: a first guess at their language, until a message says which it is.
  const personLanguage = person?.language ?? context?.language ?? null;
  // What the translator said of each of the person's messages: the language it is in, and the translation when it is not the answerer's.
  const [checked, setChecked] = useState<Record<string, Checked>>({});
  const [originals, setOriginals] = useState<Set<string>>(new Set());
  const [mode, setMode] = useTranslateMode(userId);
  // The person's messages in order, across the requests.
  const said = useMemo(() => (requests ?? []).flatMap(r => r.messages.filter(m => m.author === 'person' && m.kind === 'text' && m.text).map(m => ({ key: `${r.row.id}:${m.seq}`, text: m.text! }))), [requests]);
  // Translating: turned on by the answerer, or by one of the first messages written in a language they do not read (the account's language is not trusted for it).
  const translating = mode === 'on' || (mode === 'auto' && said.slice(0, FIRST_CHECKED).some(s => { const from = checked[s.key]?.from; return !!from && !reads.has(from); }));
  useEffect(() => {
    if (mode === 'off') return;
    let live = true;
    said.forEach((s, i) => {
      if (checked[s.key] || (i >= FIRST_CHECKED && !translating)) return;
      void checkMessage(`${s.key}:${lang}`, s.text, lang).then(a => { if (live) setChecked(x => ({ ...x, [s.key]: a })); }).catch(() => undefined);
    });
    return () => { live = false; };
  }, [said, mode, translating, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  // A message is shown translated when it is in a language the answerer does not read, or in any other than theirs once they turned translation on.
  const translated = useMemo(() => Object.fromEntries(Object.entries(checked).flatMap(([k, a]) => (a.answer && (mode === 'on' || !(a.from && reads.has(a.from))) ? [[k, a.answer]] : []))), [checked, mode, reads]);
  const translateFrom = (key: string) => {
    setMode('on');
    setOriginals(s => { const n = new Set(s); n.delete(key); return n; });
  };
  // The reply goes in the language the person last wrote in, else their account's; not at all when that is the one the answerer writes in.
  const lastWritten = [...said].reverse().map(s => checked[s.key]?.from).find(Boolean) ?? null;
  const replyLanguage = lastWritten ?? personLanguage;
  // The newest message in view, as a chat opens.
  useEffect(() => { const s = scroller.current; if (s) s.scrollTop = s.scrollHeight; }, [requests, translated]);

  // The reply, already written when a waiting request is opened (D7): the desk's model on this device, from what this page shows and the help texts. Nothing is sent until Send.
  const [draft, setDraft] = useState<'idle' | 'drafting' | 'drafted' | 'none' | 'sent'>('idle');
  const askModel = useCallback(async (mode: 'draft' | 'ask', extra: { question?: string; draft?: string } = {}): Promise<{ answer: string | null; draft: string | null; read?: boolean }> => {
    const body = {
      mode, person_language: person?.language ?? null, answerer_language: lang,
      conversation: (requests ?? []).flatMap(r => r.messages.filter(m => m.kind === 'text' && m.text).map(m => ({ from: m.author, text: m.text!, at: m.at }))).slice(-40),
      account: account ? accountLines(account) : [], context: context ? contextLines(context) : [], ...extra,
    };
    // One assistant: while the records are open to this answerer it runs in this browser's reader core, where the allowed copy is, and can read them too.
    if (shared && mode === 'ask') {
      const res = await appFetch(`/api/share/${encodeURIComponent(shared.link)}/desk-assist`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error('no answer');
      return (await res.json()) as { answer: string | null; draft: string | null; read?: boolean };
    }
    return api.deskAssist(body);
  }, [person, lang, requests, account, context, accountLines, contextLines, shared]);
  useEffect(() => {
    if (draft !== 'idle' || !requests || !person || !current || current.row.state !== 'waiting' || current.row.last_from !== 'person' || reply) return;
    setDraft('drafting');
    // A draft that arrives after the answerer began writing does not replace what they wrote.
    askModel('draft').then(r => { if (r.draft) { setReply(now => (now.trim() ? now : r.draft!)); setDraft('drafted'); } else setDraft('none'); }).catch(() => setDraft('none'));
  }, [draft, requests, person, current, reply, askModel]);

  return (
    <div className="flex min-w-0 flex-1 gap-6">
      <section className="flex h-[calc(100vh-10rem)] min-h-[28rem] min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-gray-200 bg-white">
        <header className="flex flex-wrap items-baseline gap-x-3 border-b border-gray-200 px-5 py-3.5">
          <button type="button" onClick={() => navigate('/admin/support/requests')} className="text-sm text-gray-600 lg:hidden">‹ {t('Requests')}</button>
          <h1 className="text-lg font-semibold text-gray-900">{person?.name ?? person?.email ?? ''}</h1>
          {current && <span className="text-sm text-gray-600">{current.row.state === 'waiting' ? t('Waits since {when}.', { when: format.relative(current.row.last_at) }) : t('Answered. Waits for them.')}</span>}
          <button type="button" onClick={() => setAssistantOpen(true)} className="ml-auto rounded border border-gray-300 px-3 py-1 text-sm text-gray-800 hover:bg-gray-100 lg:hidden">{t('Your assistant')}</button>
        </header>
        <div ref={scroller} className="flex-1 space-y-4 overflow-y-auto overscroll-contain bg-gray-50 px-5 py-5">
          {gone && <p className="text-center text-sm text-gray-600">{t('The person deleted this conversation.')}</p>}
          {requests?.map(r => (
            <div key={r.row.id} className="space-y-3">
              <DayLine>{format.date(r.row.opened_at)}</DayLine>
              {!r.key && <p className="text-center text-sm text-gray-600">{t('Sent under a key that is no longer held. Ask the person to write again.')}</p>}
              {r.messages.map(m => {
                const key = `${r.row.id}:${m.seq}`;
                // The person's words in the answerer's language; a colleague's reply as they wrote it.
                const shown = m.author === 'person' ? translated[key] : typeof m.payload?.original === 'string' ? m.payload.original : null;
                const original = originals.has(key);
                const theirs = m.author === 'person' && m.kind === 'text' && !!m.text;
                // On hover (always on a phone): translation turned on from this message, or off for the ones after it.
                const switcher = theirs
                  ? <button type="button" onClick={() => (translating ? setMode('off') : translateFrom(key))} className="text-gray-600 hover:text-gray-900 hover:underline focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100">{translating ? t('Stop translating') : t('Translate')}</button>
                  : null;
                const toggle = (shown && m.kind === 'text') || switcher ? <>
                  {shown && m.kind === 'text' && <button type="button" onClick={() => setOriginals(s => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; })} className="text-brand-700 hover:underline">{original ? t('Show translation') : t('Show original')}</button>}
                  {theirs && translating && !checked[key] && <span className="text-gray-500">{t('Translating…')}</span>}
                  {switcher}
                </> : undefined;
                return <Bubble key={m.seq} m={shown && !original ? { ...m, text: shown } : m} format={format} who={who} toggle={toggle} />;
              })}
              {r.row.access && Date.parse(r.row.access.until) > Date.now() && (
                <div className="mx-auto max-w-md rounded-xl border border-brand-200 bg-white px-4 py-3 text-sm">
                  <p className="flex items-start gap-2.5 text-gray-800"><VertebraMark state="waiting" />{t('{name} lets you read the records until {when}.', { name: who, when: format.dateTime(r.row.access.until) })}</p>
                  <p className="mt-2"><button type="button" onClick={() => void openRecords(r)} className="font-medium text-brand-700 hover:underline">{t('Open the records')}</button> <span className="text-xs text-gray-600">{t('in a new tab')}</span></p>
                  <p className="mt-1 text-xs text-gray-600">{t('Read only. {name} sees each time you open them. It ends when the request is closed.', { name: who })}</p>
                </div>
              )}
              {r.row.state === 'closed' && r.row.closed_at && (
                <p className="flex items-center justify-center gap-2 text-xs text-gray-600"><VertebraMark />{t('closed on {date}', { date: format.dateTime(r.row.closed_at) })}
                  {r === last && <button type="button" onClick={() => void reopen(r.row.id)} className="font-medium text-brand-700 hover:underline">{t('Open again')}</button>}
                </p>
              )}
            </div>
          ))}
        </div>
        <footer className="border-t border-gray-200 bg-white px-4 pb-4 pt-3">
          {current ? (
            <form onSubmit={e => void send(e)}>
              <div className="rounded-xl border border-gray-200 bg-gray-50/60 px-3.5 py-2 transition focus-within:border-brand-300 focus-within:bg-white focus-within:ring-2 focus-within:ring-brand-100">
                <textarea value={reply} onChange={e => setReply(e.target.value)} rows={4} maxLength={4000} aria-label={t('Write a reply')} placeholder={draft === 'drafting' ? t('The assistant is writing a reply…') : t('Write a reply…')} className="block max-h-60 min-h-[5rem] w-full resize-y bg-transparent text-sm leading-relaxed text-gray-900 placeholder:text-gray-500 focus:outline-none" />
              </div>
              {draft === 'drafting' && <p className="mt-1.5 flex items-center gap-2 px-1 text-xs text-gray-500"><span className="flex gap-1" aria-hidden="true">{[0, 1, 2].map(d => <span key={d} className="h-1.5 w-1.5 animate-pulse rounded-full bg-gray-300" style={{ animationDelay: `${d * 200}ms` }} />)}</span>{t('The assistant is writing a reply…')}</p>}
              {draft === 'drafted' && <p className="mt-1.5 px-1 text-xs text-gray-600">{t('Written by the assistant from the help texts. Read it before you send.')}</p>}
              {draft === 'none' && <p className="mt-1.5 px-1 text-xs text-gray-600">{t('No draft: the assistant did not answer.')}</p>}
              {error && <p role="alert" className="mt-1 text-sm text-red-700">{error}</p>}
              {asking === 'close' ? (
                <div role="alertdialog" aria-labelledby="close-q" className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm">
                  <p id="close-q" className="font-medium text-gray-900">{t('Close this request?')}</p>
                  <p className="mt-1 text-gray-700">{t('{name} sees it as closed. If it is not solved, they write in it again and it opens.', { name: who })}</p>
                  {current.row.access && <p className="mt-1 text-gray-700">{t('Your access to their records ends with it.')}</p>}
                  <div className="mt-3 flex gap-3">
                    <button type="button" onClick={() => void close()} className="rounded bg-brand-600 px-4 py-1.5 font-medium text-white hover:bg-brand-700">{t('Close it')}</button>
                    <button type="button" autoFocus onClick={() => setAsking(null)} className="rounded border border-gray-300 px-4 py-1.5 text-gray-800 hover:bg-gray-100">{t('Keep it open')}</button>
                  </div>
                </div>
              ) : asking === 'records' ? (
                <div role="alertdialog" aria-labelledby="records-q" className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm">
                  <p id="records-q" className="font-medium text-gray-900">{t('Ask {name} to let you read their records?', { name: who })}</p>
                  <p className="mt-1 text-gray-700">{t('They get a card in this conversation, with “Allow for 24 hours” and “No”. Nothing opens unless they allow it.')}</p>
                  <div className="mt-3 flex gap-3">
                    <button type="button" onClick={() => void askRecords()} className="rounded bg-brand-600 px-4 py-1.5 font-medium text-white hover:bg-brand-700">{t('Send the request')}</button>
                    <button type="button" autoFocus onClick={() => setAsking(null)} className="rounded border border-gray-300 px-4 py-1.5 text-gray-800 hover:bg-gray-100">{t('Cancel')}</button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <button type="submit" disabled={!reply.trim() || !current.key} className="rounded bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40">{t('Send')}</button>
                  <button type="button" onClick={() => setAsking('records')} className="rounded border border-gray-300 px-4 py-1.5 text-sm text-gray-800 hover:bg-gray-100">{t('Ask to see the records')}</button>
                  <button type="button" onClick={() => setAsking('close')} className="ml-auto text-sm text-gray-600 hover:text-gray-900">{t('Close the request')}</button>
                </div>
              )}
            </form>
          ) : <p className="text-sm text-gray-600">{t('This request is closed. {name} can open it by writing in it.', { name: who })}</p>}
        </footer>
      </section>
      <aside className={`${assistantOpen ? 'fixed inset-0 z-40 flex bg-gray-50 p-3' : 'hidden'} h-[calc(100vh-10rem)] min-h-[28rem] w-full flex-col gap-4 lg:static lg:z-auto lg:flex lg:w-96 lg:shrink-0 lg:bg-transparent lg:p-0`}>
        {assistantOpen && <button type="button" onClick={() => setAssistantOpen(false)} className="self-start text-sm text-gray-600 lg:hidden">‹ {t('Back to the conversation')}</button>}
        {account && (
          <details className="group shrink-0 rounded-xl border border-gray-200 bg-white p-4">
            <summary className="cursor-pointer list-none">
              <span className="flex items-baseline justify-between gap-2"><span className="font-medium text-gray-900">{account.name ?? account.email}</span><span className="text-xs text-gray-500 group-open:hidden">{t('More')}</span></span>
              <span className="mt-1 block text-sm text-gray-700">{accountLines(account, true).slice(0, 2).join('. ')}.</span>
            </summary>
            <p className="mt-2 text-sm text-gray-600 break-all">{account.email}</p>
            <div className="mt-2"><AccountFacts a={account} compact /></div>
            {context && <ContextLines c={context} />}
            {(jobs.admin || jobs.support) && <Link to={`/admin/support/accounts/${encodeURIComponent(account.id)}`} className="mt-3 inline-block text-sm font-medium text-brand-700 hover:underline">{t('All of it')}</Link>}
          </details>
        )}
        <DeskAssistant key={userId} records={shared} ask={(question) => askModel('ask', { question, draft: reply })} onDraft={text => { setReply(text); setDraft('drafted'); setAssistantOpen(false); }} />
      </aside>
    </div>
  );
}

/**
 * One message, drawn as the chat panel draws the person's side: the person's words at the left in a white bubble, ours at the right in the brand's tint,
 * each with its corner towards its writer, the name of the one who answered and the time under it, and the way to the original beside the time.
 */
function Bubble({ m, format, who, toggle }: { m: OpenedMessage; format: ReturnType<typeof useFormat>; who: string; toggle?: ReactNode }) {
  const { t } = useI18n();
  const mine = m.author === 'support';
  const text: ReactNode = m.text ?? <span className="italic text-gray-500">{t('This message does not open.')}</span>;
  const note = (children: ReactNode, state: 'done' | 'waiting' = 'done') => <p className="flex items-center justify-center gap-2 py-1 text-xs text-gray-600"><VertebraMark state={state} />{children}</p>;
  if (m.kind === 'records_ask') return note(t('{name} asked to see the records at {time}.', { name: m.name ?? t('Support'), time: format.time(m.at) }), 'waiting');
  if (m.kind === 'records_grant') return note(t('{name} allowed it at {time}.', { name: who, time: format.time(m.at) }));
  if (m.kind === 'records_stop') return note(m.payload?.declined ? t('{name} said no.', { name: who }) : t('{name} stopped it at {time}.', { name: who, time: format.time(m.at) }));
  if (m.kind !== 'text') return null;
  return (
    <div className={`group flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
      <div className={`max-w-[78%] whitespace-pre-wrap break-words px-3.5 py-2 text-sm leading-relaxed text-gray-900 ${mine ? 'rounded-xl rounded-br-md bg-brand-50' : 'rounded-xl rounded-bl-md border border-gray-200 bg-white'}`}>{text}</div>
      <p className={`mt-1 flex items-center gap-2 px-1 text-xs text-gray-500 ${mine ? 'flex-row-reverse' : ''}`}>
        {mine && m.name && <span className="flex items-center gap-1.5 font-medium text-gray-600"><VertebraMark className="h-[9px] w-[15px]" />{m.name}</span>}
        <span>{format.time(m.at)}</span>
        {toggle}
      </p>
    </div>
  );
}

/** A day, between two hairlines, as a timeline marks one. */
const DayLine = ({ children }: { children: ReactNode }) => (
  <div className="flex items-center gap-3 py-1 text-xs text-gray-500"><span className="h-px flex-1 bg-gray-200" />{children}<span className="h-px flex-1 bg-gray-200" /></div>
);

/** What came with the request, in lines, for the desk's model. */
function useContextLines(): (c: DeskContext) => string[] {
  return (c: DeskContext) => [
    c.page ? `Wrote from ${c.page}${c.device ? `, on ${c.device}` : ''}` : null,
    c.browser ? `${c.browser}${c.version ? `, Spine ${c.version}` : ''}` : null,
    c.language ? `Reads Spine in ${c.language}` : null,
    c.records_open === undefined ? null : c.records_open ? 'Their records were open' : 'Their records were not open',
    c.help_shown && c.help_shown.length > 0 ? `The assistant had shown them the help on: ${c.help_shown.join(', ')}` : null,
  ].filter((l): l is string => !!l);
}

/** The answerer's own assistant (D20): asked in plain words about this account and conversation, or for another reply, which it puts in the field. Kept nowhere. */
function DeskAssistant({ ask, onDraft, records }: { ask: (question: string) => Promise<{ answer: string | null; draft: string | null; read?: boolean }>; onDraft: (text: string) => void; records: { link: string; key: string } | null }) {
  const { t } = useI18n();
  const [said, setSaid] = useState<Array<{ q: string; a: string; read: boolean }>>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  // As the chat panel does: a question waiting shows its end; an answer that came is read from its question.
  const lastQ = useRef<HTMLDivElement>(null);
  useEffect(() => { if (busy) end.current?.scrollIntoView({ block: 'end' }); else lastQ.current?.scrollIntoView({ block: 'start' }); }, [said, busy]);
  const go = async (e: FormEvent) => {
    e.preventDefault();
    const question = q.trim();
    if (!question) return;
    setBusy(true); setQ('');
    try {
      const r = await ask(question);
      if (r.draft) onDraft(r.draft);
      setSaid(s => [...s, { q: question, a: r.answer ?? (r.draft ? t('The new reply is in the field. Nothing is sent until you press Send.') : t('No answer.')), read: !!r.read }]);
    } catch { setSaid(s => [...s, { q: question, a: t('The assistant did not answer.'), read: false }]); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-gray-200 bg-white text-[0.9375rem]">
      <div className="shrink-0 border-b border-gray-100 px-4 pb-2.5 pt-3">
        <p className="font-medium text-gray-900">{t('Your assistant')}</p>
        <p className="mt-1 text-xs text-gray-500">{records ? t('It reads this account, this conversation and, until the access ends, the records the person let you read.') : t('It reads what the server holds about this account, and this conversation. Never a document.')}</p>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-3">
        {said.length === 0 && !busy && <p className="text-sm text-gray-500">{records ? t('For example: what do the March results say? Or: make the reply shorter.') : t('For example: was this account charged twice this month? Or: make the reply shorter.')}</p>}
        {said.map((x, i) => (
          <div key={i} ref={i === said.length - 1 ? lastQ : undefined} className="scroll-mt-2 space-y-2">
            <div className="flex justify-end"><p className="max-w-[85%] whitespace-pre-wrap rounded-xl rounded-br-md bg-brand-50 px-3 py-1.5 text-gray-900">{x.q}</p></div>
            <div className="leading-relaxed text-gray-800">{x.read && <p className="mb-1 text-xs text-gray-500">{t('From their records')}</p>}<Markdown text={x.a} cite={() => null} /></div>
          </div>
        ))}
        {busy && <p className="flex items-center gap-2 text-gray-500"><span className="flex gap-1" aria-hidden="true">{[0, 1, 2].map(d => <span key={d} className="h-1.5 w-1.5 animate-pulse rounded-full bg-gray-300" style={{ animationDelay: `${d * 200}ms` }} />)}</span>{t('Thinking…')}</p>}
        <div ref={end} />
      </div>
      <form onSubmit={e => void go(e)} className="px-3 pb-3 pt-1">
        <div className="flex items-end gap-2 rounded-xl border border-gray-200 bg-gray-50/60 py-1.5 pl-3.5 pr-1.5 transition focus-within:border-brand-300 focus-within:bg-white focus-within:ring-2 focus-within:ring-brand-100">
          <textarea value={q} onChange={e => setQ(e.target.value)} rows={1} maxLength={1000} aria-label={t('Ask about this account, or for another reply…')} placeholder={t('Ask about this account, or for another reply…')}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void go(e as unknown as FormEvent); } }}
            className="max-h-32 min-h-[2rem] flex-1 resize-none bg-transparent py-1.5 text-sm text-gray-900 placeholder:text-gray-500 focus:outline-none" />
          <button type="submit" disabled={busy || !q.trim()} title={t('Ask')} aria-label={t('Ask')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white transition hover:bg-brand-700 disabled:bg-gray-200 disabled:text-gray-500">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
          </button>
        </div>
      </form>
    </div>
  );
}

/** What came with the request, as the person's device sealed it and listed it to them before they sent it. */
function ContextLines({ c }: { c: DeskContext }) {
  const { t } = useI18n();
  const where = c.page ? t('Wrote from {page}', { page: c.page }) : null;
  const on = c.device ? t('on {device}', { device: c.device }) : null;
  return (
    <div className="mt-3 space-y-1 border-t border-gray-100 pt-3 text-sm text-gray-700">
      {where && <p>{[where, on].filter(Boolean).join(', ')}.</p>}
      {c.browser && <p>{c.browser.replace(/ · /g, ', ')}{c.version ? `, Spine ${c.version}` : ''}</p>}
      {c.failed ? <p>{t('What failed: {what}', { what: c.failed })}</p> : <p>{t('Nothing had failed.')}</p>}
      {c.help_shown && c.help_shown.length > 0 && <p>{t('The assistant had shown: {texts}', { texts: c.help_shown.join(', ') })}</p>}
    </div>
  );
}
