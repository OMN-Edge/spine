import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api, ApiError, type AttachmentData, type ChatSource, type ChatStep, type ConversationSummary, type HelpData, type Proposal, type RegroupNotice, type UploadNotice } from '../api';
import { useOnDataChanged } from '../dataChanged';
import { inScreens, msg, screenWords, useI18n } from '../i18n';
import { helpNames } from 'spine-core/help';
import { describeControls, readControls } from '../screen-controls';
import { forgetCards, withBeside, type Beside } from './card-state';

/**
 * The chat is one conversation for the whole app: it lives here, above the pages, so it follows the person from page to page
 * and is gone when the tab is closed (the server keeps nothing). Each question carries a description of what the person is
 * looking at, as *pointers* (which page, which document, which ids are listed, what is typed or selected), never text: the
 * server looks those up itself. A page adds detail with `useScreen`; the address supplies the rest.
 */
export interface ScreenInfo {
  page?: string;
  documentId?: string;
  uploadId?: string;
  doctorId?: string;
  documentIds?: string[];
  query?: string;
  filters?: Record<string, string>;
  test?: string;
  selectedId?: string;
  editing?: boolean;
  /** The page of the file that is open on a document page. */
  pageNumber?: number;
  support?: string;
  controls?: string;
  plans?: boolean;
  names?: string;
}

export interface Turn {
  role: 'user' | 'assistant';
  content: string;
  sources?: ChatSource[];
  /** A message the app wrote (an upload finished), drawn from its data. */
  notice?: UploadNotice;
  regroupNotice?: RegroupNotice;
  /** Files the person attached: what became of each. */
  attachment?: AttachmentData;
  /** A question about Spine (the person's) or its fixed answer (the app's), drawn from core's help.ts. */
  help?: HelpData;
  /** Changes the assistant prepared, waiting for the person. Not stored with the conversation: kept until the page is loaded again. */
  proposals?: Proposal[];
  /** Answered without tools, because the assistant could not use them just now: it could not prepare a change. Not kept. */
  limited?: boolean;
  /** A reply with nothing to say: nothing matched, it was switched off, or it failed; `plans`: a question about the records on a plan without answers from them; `refused`: a limit said in its own words (T-165). */
  note?: 'none' | 'failed' | 'off' | 'full' | 'stopped' | 'empty' | 'plans' | 'refused';
  /** Which limit refused it: the relay's code (`help_rests`, `fair_use`, `allowance_used`, `plan_required`), the day's (`limit`) or the model's absence (`unavailable`). */
  refusal?: string;
  /** The assistant offered a person to write to: a button under the answer. */
  offerPerson?: boolean;
}

/** An answer on its way: what the agent has looked at so far, and the text written so far. */
export interface Draft { steps: ChatStep[]; text: string }

/** What the address alone says about the page. */
export function screenFromPath(pathname: string): ScreenInfo {
  const part = pathname.split('/').filter(Boolean);
  switch (part[0]) {
    case undefined: return { page: 'timeline' };
    case 'upload': return { page: 'upload' };
    case 'uploads': return { page: 'upload_pages', uploadId: part[1] };
    case 'review': return { page: 'review' };
    case 'documents': return { page: 'document', documentId: part[1] };
    case 'search': return { page: 'search' };
    case 'trends': return { page: 'trends' };
    case 'doctors': return part[1] ? { page: 'doctor', doctorId: part[1] } : { page: 'doctors' };
    case 'library': return { page: 'library' };
    case 'share': return { page: 'share' };
    case 'share-links': return { page: 'share_link' };
    case 'share-requests': return { page: 'share_request' };
    case 'episodes': return { page: 'episodes' };
    case 'reminders': return { page: 'reminders' };
    case 'emergency': return { page: 'card' };
    case 'profiles': return { page: 'people' };
    case 'people': return { page: 'person' };
    case 'plans': return { page: 'plans' };
    case 'scan': return { page: 'scan' };
    case 'account': return part[1] === 'invoices' ? { page: 'invoices' } : { page: 'account' };
    default: return { page: 'other' };
  }
}

/** Titles of the conversations the app starts, so their translations are found (the title is stored in English). */
export const NOTICE_TITLES = [msg('Upload finished'), msg('Documents read'), msg('Upload failed'), msg('Regrouping suggestions'), msg('Nothing to regroup'), msg('Activity'), msg('Getting started')];

/** Names of pages for the panel's "Looking at" line. */
export const PAGE_NAMES: Record<string, string> = {
  timeline: msg('Timeline'), upload: msg('Upload'), upload_pages: msg('Pages and grouping'), review: msg('Review'),
  document: msg('A document'), search: msg('Search'), trends: msg('Trends'), doctors: msg('Doctors'), doctor: msg('Doctors'),
  library: msg('Library'), share: msg('Share links'), share_link: msg('Share links'), share_request: msg('Share links'), episodes: msg('Episodes'), reminders: msg('Reminders'),
  card: msg('Emergency card'), people: msg('People'), person: msg('People'), plans: msg('Plans'), invoices: msg('Invoices'), scan: msg('Scan'), account: msg('Account'), other: msg('Spine'),
};

/** What the "Looking at" line calls the page: its screen's name, the app's own for a page the assistant knows only as "other". */
export function pageName(page: string, _pathname?: string): string {
  return PAGE_NAMES[page] ?? PAGE_NAMES.other;
}

interface ChatApi {
  /** Null until the server has said; false hides the chat. */
  enabled: boolean | null;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The conversation on show, and the person's conversations (null until loaded). */
  turns: Turn[];
  title: string | null;
  /** Who started the conversation on show: null the person, else the app (its title is then translated). */
  origin: ConversationSummary['origin'];
  currentId: string | null;
  conversations: ConversationSummary[] | null;
  busy: boolean;
  /** The answer being written, while `busy`. */
  draft: Draft | null;
  send: (question: string, screenExtra?: ScreenInfo) => Promise<void>;
  /** Attach files (pasted, dropped or chosen), with a question if there is one. They are uploaded as usual and the conversation hears what becomes of them. */
  attach: (files: File[], question?: string) => Promise<void>;
  /** A question about Spine itself, answered with the fixed text and no model, in this conversation or in Getting started. */
  help: (topic: string, options?: { fresh?: boolean }) => Promise<void>;
  /** Read the conversation on show again from the server: the app added something to it. */
  reload: () => Promise<void>;
  /** Set when attaching failed, in words. */
  attachError: string;
  /** Give up on the question being answered; nothing of it is kept. */
  stop: () => void;
  /** Start a fresh conversation; the one on show stays in the history. */
  startNew: () => void;
  openConversation: (id: string) => Promise<void>;
  loadConversations: () => Promise<void>;
  removeConversation: (id: string) => Promise<void>;
  removeAll: () => Promise<void>;
  /** Conversations the app started that have not been opened (an upload finished). */
  unread: number;
  /** What the current page is, for display. */
  page: string;
  /** What the open page shows, in the reader's words, for the "Looking at" line only (a document's title and date); never sent with a question. */
  pageLabel: string | null;
  setPageLabel: (label: string | null) => void;
  register: (info: ScreenInfo | null) => void;
  /** A page offers the assistant's help for something on it (an upload whose grouping waits): the note beside the button, once for that key. */
  offer: string | null;
  setOffer: (key: string | null) => void;
}

/** The refusals the panel says in their own words (T-165): the relay's codes, the day's count and a model that does not answer. */
const REFUSALS = new Set(['help_rests', 'fair_use', 'allowance_used', 'plan_required', 'limit', 'unavailable']);

const ChatContext = createContext<ChatApi | null>(null);
export const useChat = (): ChatApi | null => useContext(ChatContext);

/** The conversation open when the page was left, kept in this browser so a reload picks it up again. */
const REMEMBER = 'spine.chat.current';
const remembered = (): string | null => { try { return localStorage.getItem(REMEMBER); } catch { return null; } };
const remember = (id: string | null) => { try { if (id) localStorage.setItem(REMEMBER, id); else localStorage.removeItem(REMEMBER); } catch { /* it works without */ } };

const toTurn = (m: { role: 'user' | 'assistant'; content: string; sources: ChatSource[]; note: 'none' | 'failed' | 'off' | 'empty' | 'plans' | null; kind?: 'upload' | 'regroup' | 'attachment' | 'help' | null; data?: UploadNotice | RegroupNotice | AttachmentData | HelpData | null }): Turn =>
  ({ role: m.role, content: m.content, sources: m.sources, ...(m.note ? { note: m.note } : {}), ...(m.kind === 'upload' && m.data ? { notice: m.data as UploadNotice } : {}), ...(m.kind === 'regroup' && m.data ? { regroupNotice: m.data as RegroupNotice } : {}), ...(m.kind === 'attachment' && m.data ? { attachment: m.data as AttachmentData } : {}), ...(m.kind === 'help' && m.data ? { help: m.data as HelpData } : {}) });

export function ChatProvider({ authenticated, children }: { authenticated: boolean; children: React.ReactNode }) {
  const location = useLocation();
  // The language the person reads in goes with each question, so an answer follows it and not the language of the records.
  const { lang } = useI18n();
  const languageRef = useRef(lang);
  languageRef.current = lang;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [title, setTitle] = useState<string | null>(null);
  const [origin, setOrigin] = useState<ConversationSummary['origin']>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [unread, setUnread] = useState(0);
  const asking = useRef<AbortController | null>(null);
  // What this visit's answers had beside their words, by conversation (card-state.ts).
  const beside = useRef(new Map<string, Beside<Proposal[]>[]>());
  const registered = useRef<ScreenInfo | null>(null);
  const path = useRef(location.pathname);
  path.current = location.pathname;

  // A question in flight is let go without a word when the conversation it belongs to is left.
  const drop = useCallback(() => { const going = asking.current; asking.current = null; going?.abort(); }, []);

  const loadConversations = useCallback(async () => {
    try { setConversations(await api.chat.conversations()); } catch { setConversations([]); }
  }, []);

  const openConversation = useCallback(async (id: string) => {
    drop();
    try {
      const c = await api.chat.conversation(id);
      setTurns(withBeside(c.messages.map(toTurn), beside.current.get(id) ?? [])); setTitle(c.title); setOrigin(c.origin); setCurrentId(c.id); remember(c.id);
      // Opening a conversation the app started is reading it.
      if (c.unread) { void api.chat.markRead(c.id).catch(() => undefined); setUnread(n => Math.max(0, n - 1)); }
    } catch {
      // Gone (deleted elsewhere): nothing to show, and not to try again.
      remember(null); setTurns([]); setTitle(null); setOrigin(null); setCurrentId(null);
    }
  }, [drop]);

  useEffect(() => {
    if (!authenticated) { drop(); beside.current.clear(); forgetCards(); setEnabled(null); setTurns([]); setTitle(null); setOrigin(null); setCurrentId(null); setConversations(null); setOpen(false); return; }
    api.chat.status().then(s => {
      setEnabled(s.enabled);
      const id = remembered();
      if (s.enabled && id) void openConversation(id);
    }).catch(() => setEnabled(false));
  }, [authenticated, openConversation, drop]);

  // Conversations the app starts (an upload finished) are looked for now, when the page comes back to the front, and every half
  // minute: cheap, and the owner is usually somewhere else when one is written. A change made here (a confirm) looks again at once.
  const refreshUnread = useCallback(() => { void api.chat.unread().then(r => setUnread(r.count)).catch(() => undefined); }, []);
  useEffect(() => {
    if (!authenticated || !enabled) { setUnread(0); return; }
    refreshUnread();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') refreshUnread(); }, 30_000);
    const onVisible = () => { if (document.visibilityState === 'visible') refreshUnread(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [authenticated, enabled, refreshUnread]);
  useOnDataChanged(refreshUnread);
  // The conversation on show is read again when the app adds to it (an upload it is waiting for has been read, a grouping confirmed
  // here has been read): the app marks it unread, which is looked for every few seconds while the panel is open. Not while a question is
  // being answered, which reading it again would drop.
  useEffect(() => {
    if (!open || !currentId || busy) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void api.chat.conversations().then(list => {
        setConversations(list);
        if (list.find(c => c.id === currentId)?.unread) void openConversation(currentId);
      }).catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [open, currentId, busy, openConversation]);
  // A new conversation shows in the history as soon as the badge says there is one.
  useEffect(() => { if (unread > 0) void loadConversations(); }, [unread, loadConversations]);

  const register = useCallback((info: ScreenInfo | null) => { registered.current = info; }, []);
  const [offer, setOffer] = useState<string | null>(null);
  const [pageLabel, setPageLabel] = useState<string | null>(null);

  // The address to write to the people who run Spine, which the assistant gives someone who asks for a person.
  const support = useRef<string | null>(null);
  // Whether this Spine sells plans: where it does not, the assistant's help says nothing of plans.
  const plans = useRef<boolean | null>(null);
  useEffect(() => { api.auth.options().then(o => { support.current = o.contact ?? null; plans.current = o.billing; }).catch(() => undefined); }, []);

  const send = useCallback(async (text: string, screenExtra?: ScreenInfo) => {
    const question = text.trim();
    if (!question) return;
    // The address says which page; a page that registered adds what only it knows.
    // What is on the screen to press, in the screens' own words only (screen-controls.ts), so an answer can say which button and "Show me" can find it.
    const controls = describeControls(readControls(screenWords(languageRef.current)));
    // The buttons and pages the help texts name in English, as this person's screens show them, so one on another page is named rightly.
    const names = helpNames().map(n => [n, inScreens(languageRef.current, n)]).filter(([n, s]) => s !== n).map(([n, s]) => `${n} = ${s}`).join('; ');
    const screen = { ...screenFromPath(path.current), ...(registered.current ?? {}), ...(screenExtra ?? {}), ...(support.current ? { support: support.current } : {}), ...(controls ? { controls } : {}), ...(plans.current !== null ? { plans: plans.current } : {}), ...(names ? { names } : {}) };
    setTurns(prev => [...prev, { role: 'user', content: question }]);
    setBusy(true);
    setDraft({ steps: [], text: '' });
    const controller = new AbortController();
    asking.current = controller;
    try {
      const reply = await api.chat.ask(question, currentId, screen, {
        step: step => setDraft(d => d && { ...d, steps: [...d.steps, step] }),
        delta: text => setDraft(d => d && { ...d, text: d.text + text }),
        reset: () => setDraft(d => d && { ...d, text: '' }),
      }, controller.signal, languageRef.current);
      setCurrentId(reply.conversation.id); setTitle(reply.conversation.title); remember(reply.conversation.id);
      if (reply.conversation.id !== currentId) setOrigin(null);
      if (reply.answer !== null && (reply.proposals?.length || reply.limited || reply.offerPerson)) {
        const had = beside.current.get(reply.conversation.id) ?? [];
        beside.current.set(reply.conversation.id, [...had, { content: reply.answer, proposals: reply.proposals, ...(reply.limited ? { limited: true } : {}), ...(reply.offerPerson ? { offerPerson: true } : {}) }]);
      }
      setTurns(prev => [...prev, reply.answer === null
        ? { role: 'assistant', content: '', note: reply.empty ? 'empty' : reply.plans ? 'plans' : 'none' }
        : { role: 'assistant', content: reply.answer, sources: reply.sources, proposals: reply.proposals, ...(reply.limited ? { limited: true } : {}), ...(reply.offerPerson ? { offerPerson: true } : {}) }]);
      void loadConversations();
    } catch (err) {
      // Dropped because the conversation was left (see `drop`): there is nothing to say in this one any more.
      if (controller.signal.aborted && asking.current !== controller) return;
      const message = err instanceof ApiError ? err.message : '';
      // A limit is said in its own words, with a person to write to, never as "try again" when trying again cannot help (T-165).
      const refusal = err instanceof ApiError && err.code && REFUSALS.has(err.code) ? err.code : null;
      setTurns(prev => [...prev, {
        role: 'assistant', content: '',
        note: controller.signal.aborted ? 'stopped' : refusal ? 'refused' : err instanceof ApiError && err.status === 409 ? (/full/.test(message) ? 'full' : 'off') : 'failed',
        ...(refusal ? { refusal } : {}),
      }]);
    } finally {
      // Unless a later question has taken over (this one was dropped), the page is free again.
      if (asking.current === controller || asking.current === null) { asking.current = null; setBusy(false); setDraft(null); }
    }
  }, [currentId, loadConversations]);

  const [attachError, setAttachError] = useState('');
  const attach = useCallback(async (files: File[], text?: string) => {
    if (files.length === 0) return;
    setAttachError('');
    setBusy(true);
    try {
      const made = await api.chat.attach(files, currentId);
      if (made.conversation.id !== currentId) setOrigin(null);
      setCurrentId(made.conversation.id); setTitle(made.conversation.title); remember(made.conversation.id);
      setTurns(prev => [...prev, { role: 'user', content: '', attachment: { files: made.files } }]);
      void loadConversations();
      setBusy(false);
      // A question that came with them is asked about the upload that was just started.
      const reading = made.files.find(f => f.upload_id && f.state === 'reading');
      if (text?.trim()) await send(text, reading ? { uploadId: reading.upload_id! } : undefined);
    } catch (err) {
      setAttachError(err instanceof ApiError ? err.message : msg('The files could not be attached.'));
    } finally {
      setBusy(false);
    }
  // `send` reads the current conversation itself.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, loadConversations, send]);
  const reload = useCallback(async () => { if (currentId) await openConversation(currentId); }, [currentId, openConversation]);

  // `fresh`: not in the conversation on show (a tip asked, from wherever the person was), so in Getting started.
  const help = useCallback(async (topic: string, options?: { fresh?: boolean }) => {
    if (busy) return;
    const here = options?.fresh ? null : currentId;
    try {
      const made = await api.chat.help(topic, here);
      // In the conversation on show it is two more messages; in Getting started, that conversation is opened with what it already held.
      if (here && made.conversation.id === here) setTurns(prev => [...prev, { role: 'user', content: '', help: { topic } }, { role: 'assistant', content: '', help: { topic } }]);
      else await openConversation(made.conversation.id);
      void loadConversations();
    } catch {
      setTurns(prev => [...prev, { role: 'assistant', content: '', note: 'failed' }]);
    }
  }, [busy, currentId, loadConversations, openConversation]);

  const stop = useCallback(() => asking.current?.abort(), []);

  const startNew = useCallback(() => { drop(); setTurns([]); setTitle(null); setOrigin(null); setCurrentId(null); remember(null); }, [drop]);

  const removeConversation = useCallback(async (id: string) => {
    try { await api.chat.deleteConversation(id); } catch { /* listed again below */ }
    if (id === currentId) startNew();
    await loadConversations();
  }, [currentId, startNew, loadConversations]);

  const removeAll = useCallback(async () => {
    try { await api.chat.deleteAllConversations(); } catch { /* listed again below */ }
    startNew();
    await loadConversations();
  }, [startNew, loadConversations]);

  const value = useMemo<ChatApi>(() => ({
    enabled, open, setOpen, turns, title, origin, currentId, conversations, busy, draft, send, attach, help, reload, attachError, stop, startNew, openConversation, loadConversations,
    removeConversation, removeAll, unread, page: screenFromPath(location.pathname).page ?? 'other', pageLabel, setPageLabel, register, offer, setOffer,
  }), [enabled, open, turns, title, origin, currentId, conversations, busy, draft, unread, send, attach, help, reload, attachError, stop, startNew, openConversation, loadConversations, removeConversation, removeAll, location.pathname, pageLabel, register, offer]);

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

/** A page offers the assistant's help while `key` is set (an upload's id while its grouping waits); cleared when the page goes. */
export function useHelpOffer(key: string | null) {
  const setOffer = useChat()?.setOffer;
  useEffect(() => {
    setOffer?.(key);
    return () => setOffer?.(null);
  }, [key, setOffer]);
}

const OFFERS_SEEN = 'spine:help-offers-seen';
/** The offers put away or taken on this device: each is made once. Kept in the browser, a convenience, so a failure only shows it again. */
export function offerSeen(key: string): boolean {
  try { return (JSON.parse(localStorage.getItem(OFFERS_SEEN) ?? '[]') as string[]).includes(key); } catch { return false; }
}
export function markOfferSeen(key: string): void {
  try { localStorage.setItem(OFFERS_SEEN, JSON.stringify([...(JSON.parse(localStorage.getItem(OFFERS_SEEN) ?? '[]') as string[]), key].slice(-50))); } catch { /* shown again next time */ }
}

/** A page tells the chat what it is showing beyond what the address says. Cleared when the page goes. */
/** What the "Looking at" line calls the open page, in the reader's words (a document's shown title). Shown only, never sent with a question. */
export function useScreenLabel(label: string | null) {
  const set = useChat()?.setPageLabel;
  useEffect(() => {
    set?.(label);
    return () => set?.(null);
  }, [label, set]);
}

export function useScreen(info: ScreenInfo | null) {
  const chat = useChat();
  const register = chat?.register;
  const key = JSON.stringify(info);
  useEffect(() => {
    register?.(info);
    return () => register?.(null);
    // `key` is the content of `info`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, register]);
}
