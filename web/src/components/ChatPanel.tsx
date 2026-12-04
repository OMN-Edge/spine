import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { api, type ChatSource, type ChatStep, type TrendName } from '../api';
import { useFormat } from '../format';
import { msg, useI18n } from '../i18n';
import { markOfferSeen, offerSeen, pageName, useChat } from './ChatProvider';
import Markdown from './Markdown';
import ProposalCard from './ProposalCard';
import { draftText, stepText } from './chatSteps';
import UploadNoticeMessage, { RegroupNoticeMessage } from './UploadNoticeMessage';
import AttachmentMessage from './AttachmentMessage';
import { ChatWelcome, HelpMessage } from './ChatWelcome';
import { routeFiles } from '../scan/route';
import { useGuide } from '../guide';
import { lockPage } from '../page-lock';
import { suggestionsFor } from '../chat-suggestions';
import { HELP_TOPICS, START_TOPICS } from 'spine-core/help';
import { bubbleHidden, STEPPED_ASIDE, useBubble, useTuckedWhileReading } from './chat-bubble';
import ShowMe from './ShowMe';
import AnswerSources, { alsoRead, chipClass, numbered, numberOf, oneCitationEach, sourceFor, useSourceName } from './AnswerSources';
import { supportContext, useSupport } from './support/useSupport';
import { allowRecordsAccess, stopRecordsAccess } from './support/stop-access';
import { RecordsCards, SupportRow, SupportThread, WriteToPerson } from './support/SupportViews';
import { sealForAnswerer } from '../crypto/support';

/** What the app itself says over a card, where the model said nothing (core's `chat/agent.ts`): shown in the person's language. */
const APP_SAID = [msg('I prepared this for you to confirm.'), msg('I prepared this for you to confirm. I was cut off before I finished, so check that nothing is missing.')];

/** How long the panel takes to come and go, in milliseconds (the class `duration-300`). */
const PANEL_MS = 300;

/** Whether the focus is on something a person writes in: a text box, a text area or a choice typed into (not a tick, a button or the panel's own box). */
export function isField(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; type?: string; isContentEditable?: boolean; closest?: (s: string) => unknown } | null;
  if (!el?.tagName || el.closest?.('aside')) return false;
  if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
  return el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'image', 'hidden'].includes((el.type ?? 'text').toLowerCase());
}

const hrefOf = (s: ChatSource) => `/documents/${s.id}${s.section ? `?section=${s.section}` : ''}`;

/**
 * The chat, on every page: a button in the corner that opens a panel beside the page. It knows what page the person is on
 * and what they have open, so "what does this mean?" has something to mean, and an answer can point at a part of the
 * document they are looking at.
 */
export default function ChatPanel() {
  const { t, tn } = useI18n();
  const format = useFormat();
  const nameOf = useSourceName();
  const chat = useChat();
  const navigate = useNavigate();
  const location = useLocation();
  const { demo } = useAuth();
  const guide = useGuide();
  const [text, setText] = useState('');
  // Files waiting to be sent with the next message: pasted, dropped or chosen.
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  // The offers of help put away in this visit (they are remembered on the device too, `offerSeen`).
  const [putAway, setPutAway] = useState<string[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  // The conversation, or the list of them, or writing to a person, or a request to support (stage 10). Not remembered: the panel opens on the conversation.
  const [view, setView] = useState<'chat' | 'history' | 'write' | 'support'>('chat');
  const [supportId, setSupportId] = useState<string | null>(null);
  // Opened from the mail's link on a request: the panel opens on it, not on the assistant.
  const fromLink = useRef(false);
  const { lang } = useI18n();
  const support = useSupport(chat?.open ?? false);
  const [contact, setContact] = useState<string | null>(null);
  useEffect(() => { api.auth.options().then(o => setContact(o.contact ?? null)).catch(() => undefined); }, []);
  // From the mail that says an answer waits (`/?support=open`): the panel opens on the newest request.
  useEffect(() => {
    if (!new URLSearchParams(location.search).has('support') || !support.requests) return;
    const newest = support.requests[0];
    if (newest) { fromLink.current = true; chat?.setOpen(true); setSupportId(newest.row.id); setView('support'); void support.seen(newest.row.id); void support.loadHours(); }
    navigate({ pathname: location.pathname, search: '' }, { replace: true });
  }, [location.search, support.requests]); // eslint-disable-line react-hooks/exhaustive-deps
  // A delete asks again, in place: this is which one is waiting for the yes ('all' for every conversation).
  const [confirming, setConfirming] = useState<string | null>(null);
  // The panel eases in rather than appearing.
  const [entered, setEntered] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const lastQuestion = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);
  // What the person has, for the questions the chat offers outside a document.
  const [tests, setTests] = useState<TrendName[]>([]);
  useEffect(() => { if (chat?.open) void api.trends.names().then(setTests).catch(() => undefined); }, [chat?.open]);
  // On a phone the button is a round icon that steps aside while the page is read downwards (chat-bubble.ts).
  const tucked = useTuckedWhileReading();
  // And while a field of the page is being written in: on a phone the button would sit on it (the profile's Allergies box, T-57).
  const [writing, setWriting] = useState(false);
  // And while the page asks something in place (End access, Leave, Delete: a role of alertdialog), whose buttons it would sit on (T-100).
  const [asking, setAsking] = useState(false);
  // On a phone the button can be dragged to where it covers nothing, like a chat bubble (chat-bubble.ts).
  const [phone, setPhone] = useState(() => window.matchMedia('(max-width: 639px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 639px)');
    const change = () => setPhone(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  const bubble = useBubble(phone, location.pathname);
  useEffect(() => {
    const look = () => setAsking([...document.querySelectorAll('[role=alertdialog]')].some(e => !e.closest('aside')));
    const watch = new MutationObserver(look);
    watch.observe(document.body, { childList: true, subtree: true });
    look();
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    // What gets the focus, or, as it leaves one, what it goes to.
    const onIn = (e: FocusEvent) => setWriting(isField(e.target));
    const onOut = (e: FocusEvent) => setWriting(isField(e.relatedTarget));
    document.addEventListener('focusin', onIn);
    document.addEventListener('focusout', onOut);
    return () => { document.removeEventListener('focusin', onIn); document.removeEventListener('focusout', onOut); };
  }, []);

  // The box grows with what is typed (up to a limit, then it scrolls) and shrinks back once the message is sent.
  useEffect(() => {
    const box = input.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 192)}px`;
  }, [text, view, chat?.open]);

  const open = chat?.open ?? false;
  // The panel slides up from the bottom of a phone's screen (and eases in beside the page on a wide one), and goes the same way: it stays drawn for the length of the move before it is taken away.
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) { setMounted(true); const frame = requestAnimationFrame(() => setEntered(true)); return () => cancelAnimationFrame(frame); }
    setEntered(false);
    const gone = setTimeout(() => setMounted(false), PANEL_MS);
    return () => clearTimeout(gone);
  }, [open]);
  // On a phone the panel is the height of what can be seen, not of the page: with the keyboard up the box stays at the keyboard's edge, and the page behind does not move under it.
  const [seen, setSeen] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    if (!open) return;
    const view = window.visualViewport;
    const phone = window.matchMedia('(max-width: 639px)');
    const sync = () => setSeen(phone.matches && view ? { top: view.offsetTop, height: view.height } : null);
    sync();
    // The keyboard's own bar (the arrows and the tick over it) is added to what covers the screen a moment after the keyboard comes up, and a phone's browser says so
    // to no one: the box is measured again as the keyboard settles, or it ends above the bar and the page shows through under it.
    const settle = () => { for (const ms of [50, 150, 300, 600, 1000]) timers.push(window.setTimeout(sync, ms)); };
    const timers: number[] = [];
    settle();
    const box0 = panel.current;
    box0?.addEventListener('focusin', settle);
    box0?.addEventListener('focusout', settle);
    view?.addEventListener('resize', sync);
    view?.addEventListener('scroll', sync);
    phone.addEventListener('change', sync);
    // The page behind is held still, and put back exactly when the chat closes, so the top bar is where it was.
    const locked = phone.matches;
    const unlock = locked ? lockPage() : null;
    // A drag that starts on the panel's own chrome (the heading, the notice under the box) is not for scrolling anything, and a phone's browser would move the visible area with it,
    // the top bar included. Only the conversation, the list of conversations and the text box scroll.
    const box = panel.current;
    const hold = (e: TouchEvent) => { if (!(e.target instanceof Element) || !e.target.closest('[data-chat-scroll], textarea')) e.preventDefault(); };
    if (locked) box?.addEventListener('touchmove', hold, { passive: false });
    return () => {
      timers.forEach(id => window.clearTimeout(id));
      box0?.removeEventListener('focusin', settle);
      box0?.removeEventListener('focusout', settle);
      box?.removeEventListener('touchmove', hold);
      view?.removeEventListener('resize', sync);
      view?.removeEventListener('scroll', sync);
      phone.removeEventListener('change', sync);
      unlock?.();
      setSeen(null);
    };
  }, [open]);
  // While an answer is being written, its end is followed; once it is there, the question goes to the top so the answer is read from its first line, not from
  // its list of sources. An empty conversation (the welcome) is read from its top.
  useEffect(() => {
    if (!open || view !== 'chat' || !((chat?.turns.length ?? 0) > 0 || chat?.busy)) return;
    const last = chat?.turns.at(-1);
    if (!chat?.busy && last && last.role !== 'user' && lastQuestion.current) lastQuestion.current.scrollIntoView({ block: 'start' });
    else end.current?.scrollIntoView({ block: 'end' });
  }, [open, view, chat?.turns, chat?.busy, chat?.draft]);
  // The box takes focus once the panel is in place, not while it is still sliding up from below the screen: a phone's browser scrolls to show a box it is given focus while it is
  // off the screen, and leaves the view panned, so the first time the keyboard came up a drag on the conversation moved the whole panel. (And it is not asked to scroll to it.)
  useEffect(() => {
    if (!open || view !== 'chat') return;
    const wait = window.matchMedia('(max-width: 639px)').matches ? PANEL_MS : 0;
    const id = window.setTimeout(() => input.current?.focus({ preventScroll: true }), wait);
    return () => window.clearTimeout(id);
  }, [open, view]);
  useEffect(() => { if (open && !fromLink.current) setView('chat'); fromLink.current = false; }, [open]);
  useEffect(() => { if (view === 'history') { setConfirming(null); void chat?.loadConversations(); } }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { if (view !== 'chat') setView('chat'); else chat?.setOpen(false); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, view, chat]);

  if (!chat || !chat.enabled) return null;
  const { turns, busy, conversations, draft } = chat;
  // The last question asked: where an answer that has arrived is read from.
  const lastAsked = turns.map(turn => turn.role === 'user' && !turn.help && !turn.attachment && !turn.notice).lastIndexOf(true);
  const stepLine = (step: ChatStep) => stepText(t, step);
  // On a phone the panel covers the page, so following a citation closes it.
  const follow = () => { if (window.matchMedia('(max-width: 767px)').matches) chat.setOpen(false); };

  const send = async () => {
    const question = text.trim();
    if ((!question && files.length === 0) || busy) return;
    // A question asked from the welcome is something done from it.
    if (turns.length === 0) guide?.done('welcome');
    const attached = files;
    setText(''); setFiles([]);
    if (attached.length > 0) await chat.attach(attached, question);
    else await chat.send(question);
  };
  // Pasting a file (a screenshot or a document copied in Finder or Files), dropping one, or choosing one all add it to the message.
  // A picture is scanned first (pages/Scan.tsx: the page found, its corners moved if need be), as on the Upload page, so it goes there and not into the message;
  // one this browser cannot draw (HEIC in Chrome) stays attached (scan/route.ts).
  const addFiles = async (list: FileList | File[] | null | undefined) => {
    const chosen = Array.from(list ?? []).filter(f => f.size > 0);
    const routed = demo ? { scan: [], upload: chosen } : await routeFiles(chosen);
    const photos = routed.scan;
    const added = routed.upload;
    if (added.length > 0) setFiles(prev => [...prev, ...added].slice(0, 20));
    if (photos.length > 0) { chat?.setOpen(false); navigate('/scan', { state: { files: photos, conversationId: chat?.currentId ?? null, fromChat: true } }); }
  };

  if (!open && !mounted) {
    // The app started a conversation (an upload finished): a note beside the button says so, and opens it.
    const waiting = conversations?.find(c => c.unread) ?? null;
    // A page that offers help (an upload whose grouping waits) says so beside the button, once for that upload, on a phone too: the chat is not
    // opened by itself, since it would cover the page it is about.
    // It wins over the note of an unread report: arriving from an upload, that report is nearly always unread, and the button still counts it.
    const offering = chat.enabled && chat.offer && !putAway.includes(chat.offer) && !offerSeen(chat.offer) ? chat.offer : null;
    const putOfferAway = (key: string) => { markOfferSeen(key); setPutAway(prev => [...prev, key]); };
    // Otherwise, for a person who has not started yet, the welcome is offered the next few times the app is opened, and can be put away.
    const offerWelcome = !waiting && !offering && guide?.welcome === 'note';
    // On a phone the button steps aside while the page is read downwards, written in or asked about in place, and the note beside it goes with it (F-11).
    const aside = tucked || writing || asking || bubbleHidden(location.pathname) ? STEPPED_ASIDE : '';
    return (
      <>
      {offering && (
        <div className={`[body[data-nav-open]_&]:hidden fixed bottom-40 right-5 z-30 flex max-w-[16rem] items-start gap-1 sm:bottom-16 rounded-xl rounded-br-md border border-brand-200 bg-white py-2 pl-3.5 pr-1.5 text-sm text-gray-800 shadow-md transition ${aside}`}>
          <button type="button" onClick={() => { putOfferAway(offering); chat.startNew(); chat.setOpen(true); }} className="text-left">
            {t('Not sure what you are looking at?')} <span className="text-brand-600">{t('Ask the assistant')}</span>
          </button>
          <button type="button" onClick={() => putOfferAway(offering)} aria-label={t('Not now')} title={t('Not now')} className="shrink-0 rounded-full px-1.5 text-gray-500 hover:text-gray-700">×</button>
        </div>
      )}
      {offerWelcome && (
        <div className="[body[data-nav-open]_&]:hidden fixed bottom-40 right-5 z-30 hidden max-w-[16rem] items-start gap-1 sm:bottom-16 sm:flex rounded-xl rounded-br-md border border-brand-200 bg-white py-2 pl-3.5 pr-1.5 text-sm text-gray-800 shadow-md">
          <button type="button" onClick={() => { chat.startNew(); chat.setOpen(true); }} className="text-left">
            {t('Getting started')}
          </button>
          <button type="button" onClick={() => guide?.done('welcome')} aria-label={t('Not now')} title={t('Not now')} className="shrink-0 rounded-full px-1.5 text-gray-500 hover:text-gray-700">×</button>
        </div>
      )}
      <button
        // One floating thing, not two: what the app has to say (an upload read) is the button's count, and pressing it opens that conversation.
        type="button" style={bubble.style} {...bubble.handlers} onClick={() => {
          if (bubble.wasDrag()) return;
          chat.setOpen(true);
          const answered = support.requests?.find(r => r.unread);
          if (answered) { setSupportId(answered.row.id); setView('support'); } else if (chat.unread > 0 && waiting) void chat.openConversation(waiting.id);
        }} aria-label={chat.unread + support.unread > 0 ? t('Ask your records') + ` (${chat.unread + support.unread})` : t('Ask your records')}
        className={`[body[data-nav-open]_&]:hidden fixed bottom-24 right-5 z-30 flex items-center sm:bottom-5 gap-2 rounded-full border border-gray-200 bg-white/95 p-3 sm:py-2.5 sm:pl-3.5 sm:pr-4 text-sm text-gray-700 shadow-md backdrop-blur transition hover:shadow-lg hover:text-gray-900 ${aside}`}
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4 text-brand-600" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3zM18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8L18 15z" />
        </svg>
        <span className="hidden sm:inline">{t('Ask')}</span>
        {/* On a phone the note beside the button would cover a card: a dot says there is one, and the button opens it. */}
        {offerWelcome && <span className="sm:hidden absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-brand-600" aria-hidden="true" />}
        {chat.unread + support.unread > 0 && <span className="max-sm:absolute max-sm:-right-1 max-sm:-top-1 sm:ml-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-600 px-1 text-[10px] font-semibold text-white" aria-hidden="true">{chat.unread + support.unread}</span>}
      </button>
      </>
    );
  }

  const iconButton = 'rounded-lg p-1.5 text-gray-500 transition hover:bg-gray-100 hover:text-gray-700';
  const icon = (d: string) => (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
  );

  return (
    <>
    {/* On a phone the panel is the height of what can be seen, which a keyboard changes and can report late: this covers the whole screen behind it, so the page never shows through. */}
    {seen && <div aria-hidden="true" className={`fixed inset-0 z-[39] bg-white transition-opacity duration-300 motion-reduce:transition-none sm:hidden ${entered ? 'opacity-100' : 'opacity-0'}`} />}
    <aside ref={panel}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={e => { if (e.dataTransfer.files.length > 0) { e.preventDefault(); addFiles(e.dataTransfer.files); } setDragging(false); }}
      role="complementary" aria-label={t('Ask your records')}
      style={seen ? { top: seen.top, bottom: 'auto', height: seen.height } : undefined}
      className={`fixed inset-0 z-40 flex flex-col overscroll-contain bg-white transition-[transform,opacity] duration-300 ease-out motion-reduce:transition-none sm:inset-auto sm:bottom-3 sm:right-3 sm:top-[4.25rem] sm:w-[25rem] sm:rounded-xl sm:border sm:border-gray-200 sm:shadow-[0_10px_40px_-12px_rgba(15,23,42,0.2)] ${entered ? 'translate-y-0 opacity-100' : 'translate-y-full opacity-0 sm:translate-y-2'}`}
    >
      {dragging && <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-brand-400 bg-brand-50/80 text-sm font-medium text-brand-700">{t('Drop files to attach them')}</div>}
      <div className="flex items-start justify-between gap-3 px-4 pb-2 pt-3.5">
        <div className="min-w-0">
          <h2 className="truncate text-[0.95rem] font-medium text-gray-900">{view === 'history' ? t('Conversations') : view === 'write' ? t('Write to a person') : view === 'support' ? t('Support') : (chat.origin || turns[0]?.notice || turns[0]?.regroupNotice ? t(chat.title ?? '') : t('Ask your records'))}</h2>
          {/* Two lines, not one cut mid-word: a document's title is often longer than the panel is wide. */}
          <p className="mt-0.5 line-clamp-2 break-words text-xs text-gray-500">
            <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-emerald-400 align-middle" aria-hidden="true" />
            {t('Looking at: {page}', { page: chat.pageLabel ?? t(pageName(chat.page, location.pathname)) })}
          </p>
        </div>
        <div className="flex shrink-0 items-center">
          <button type="button" onClick={() => setView(v => (v === 'history' ? 'chat' : 'history'))} aria-pressed={view === 'history'} title={t('History')} aria-label={t('History')} className={`${iconButton} ${view === 'history' ? 'bg-gray-100 text-gray-900' : ''}`}>
            {icon('M12 7v5l3 2M21 12a9 9 0 1 1-3-6.7M21 4v4h-4')}
          </button>
          <button type="button" onClick={() => { chat.startNew(); setView('chat'); }} title={t('New conversation')} aria-label={t('New conversation')} className={iconButton}>
            {icon('M12 5v14M5 12h14')}
          </button>
          <button type="button" onClick={() => chat.setOpen(false)} title={t('Close')} aria-label={t('Close')} className={iconButton}>
            {icon('M6 6l12 12M18 6L6 18')}
          </button>
        </div>
      </div>

      {view === 'history' ? (
        <div data-chat-scroll className="overscroll-contain flex-1 overflow-y-auto px-2 py-2">
          {(support.requests ?? []).filter(r => r.row.state !== 'closed').length > 0 && (
            <ul className="space-y-0.5">
              {(support.requests ?? []).filter(r => r.row.state !== 'closed').map(r => (
                <SupportRow key={r.row.id} r={r} current={view === 'history' && supportId === r.row.id} onOpen={() => { setSupportId(r.row.id); setView('support'); void support.seen(r.row.id); void support.loadHours(); }} onDelete={() => support.remove(r.row.id)} />
              ))}
            </ul>
          )}
          {conversations === null ? (
            <p className="px-2 py-3 text-sm text-gray-500">{t('Loading…')}</p>
          ) : conversations.length === 0 && !(support.requests ?? []).some(r => r.row.state === 'closed') ? (
            (support.requests ?? []).length === 0 && <p className="px-2 py-3 text-sm text-gray-500">{t('No conversations yet.')}</p>
          ) : (
            <>
              <ul className="space-y-0.5">
                {[...conversations.map(c => ({ at: c.updated_at, c, r: null })), ...(support.requests ?? []).filter(r => r.row.state === 'closed').map(r => ({ at: r.row.last_at, c: null, r }))]
                  .sort((a, b) => (a.at < b.at ? 1 : -1))
                  .map(({ c, r }) => r ? (
                  <SupportRow key={r.row.id} r={r} current={false} onOpen={() => { setSupportId(r.row.id); setView('support'); void support.seen(r.row.id); }} onDelete={() => support.remove(r.row.id)} />
                ) : c && (
                  <li key={c.id} className={`group flex items-center gap-1 rounded-lg ${c.id === chat.currentId ? 'bg-brand-50' : 'hover:bg-gray-50'}`}>
                    <button type="button" onClick={async () => { await chat.openConversation(c.id); setView('chat'); }} className="min-w-0 flex-1 px-3 py-2 text-left">
                      <span className={`block truncate text-sm text-gray-900 ${c.unread ? 'font-semibold' : ''}`}>{c.unread && <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-brand-600 align-middle" aria-label={t('Unread')} />}{c.origin ? t(c.title) : c.title}</span>
                      <span className="block text-xs text-gray-500">{t('{date}, {count}', { date: format.date(c.updated_at), count: tn(c.message_count, '{n} message', '{n} messages') })}</span>
                    </button>
                    {confirming === c.id ? (
                      <span className="flex shrink-0 items-center gap-2 pr-2 text-xs">
                        <button type="button" onClick={async () => { setConfirming(null); await chat.removeConversation(c.id); }} className="font-medium text-red-600 hover:underline">{t('Delete')}</button>
                        <button type="button" onClick={() => setConfirming(null)} className="text-gray-500 hover:underline">{t('Cancel')}</button>
                      </span>
                    ) : (
                      <button type="button" onClick={() => setConfirming(c.id)} title={t('Delete this conversation')} aria-label={t('Delete this conversation')} className={`${iconButton} mr-1 shrink-0 opacity-60 hover:opacity-100 group-hover:opacity-100`}>
                        {icon('M5 7h14M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <div className="px-3 pb-2 pt-4 text-xs">
                {confirming === 'all' ? (
                  <span className="flex items-center gap-3">
                    <span className="text-gray-600">{t('Delete every conversation with the assistant? This cannot be undone.')}</span>
                    <button type="button" onClick={async () => { setConfirming(null); await chat.removeAll(); }} className="font-medium text-red-600 hover:underline">{t('Delete')}</button>
                    <button type="button" onClick={() => setConfirming(null)} className="text-gray-500 hover:underline">{t('Cancel')}</button>
                  </span>
                ) : (
                  <button type="button" onClick={() => setConfirming('all')} className="text-gray-500 hover:text-red-600 hover:underline">{t('Delete all conversations with the assistant')}</button>
                )}
              </div>
            </>
          )}
        </div>
      ) : view === 'write' ? (
        <div data-chat-scroll className="overscroll-contain flex-1 overflow-y-auto px-4 py-4">
          <WriteToPerson
            initial={[...turns].reverse().find(x => x.role === 'user' && !x.help && !x.attachment && !x.notice)?.content ?? ''}
            context={supportContext(pageName(chat.page, location.pathname), lang, turns.flatMap(x => (x.help && x.role !== 'user' ? [x.help.topic] : [])))}
            contact={contact}
            onAcceptKey={support.acceptKey}
            onSend={async text => { const id = await support.write(text, supportContext(pageName(chat.page, location.pathname), lang, turns.flatMap(x => (x.help && x.role !== 'user' ? [x.help.topic] : [])))); setSupportId(id); setView('support'); void support.loadHours(); }}
          />
        </div>
      ) : view === 'support' ? (
        (() => {
          const r = support.requests?.find(x => x.row.id === supportId);
          return r ? (
            <SupportThread r={r} code={support.code} hours={support.hours} onReply={text => support.answer(r, 'text', { text })}>
              <RecordsCards r={r}
                onAllow={async ({ by, name, person, ask }) => {
                  // A share of the open person's records with their pages, for a day, sealed to the one who asked (T-174): made here, the key boxed to them.
                  await allowRecordsAccess({
                    share: () => api.share.create({ label: t('Spine support: {name}', { name: name ?? 'Spine' }), scope: 'all', expires_hours: 24, include_scans: true, allow_chat: true, require_approval: false, ...(person ? { overview: { by: person } as never } : {}) }),
                    record: made => api.support.access(r.row.id, made.id, made.expires_at, name, ask),
                    grant: async made => support.answer(r, 'records_grant', { link: made.id, key_boxed: await sealForAnswerer(made.url.split('#')[1] ?? '', by), until: made.expires_at }),
                    endAccess: () => api.support.endAccess(r.row.id),
                    revoke: link => api.share.revoke(link),
                  });
                  await support.refresh();
                }}
                onNo={() => support.answer(r, 'records_stop', { declined: true })}
                onStop={() => stopRecordsAccess(r.row.access?.link ?? null, {
                  revoke: link => api.share.revoke(link),
                  endAccess: () => api.support.endAccess(r.row.id),
                  say: () => support.answer(r, 'records_stop', {}),
                })}
              />
            </SupportThread>
          ) : <p className="px-4 py-4 text-sm text-gray-500">{t('Loading…')}</p>;
        })()
      ) : (
        <div data-chat-scroll className="overscroll-contain flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {turns.length === 0 && !busy && (
            <ChatWelcome suggestions={suggestionsFor(chat.page, t, tests)} busy={busy} onAsk={q => void chat.send(q)} onHelp={topic => void chat.help(topic)} onLeave={follow} />
          )}
          {turns.map((turn, i) => turn.help ? (
            <HelpMessage key={i} topic={turn.help.topic} role={turn.role} />
          ) : turn.attachment ? (
            <AttachmentMessage key={i} files={turn.attachment.files} onSettled={() => void chat.reload()} />
          ) : turn.regroupNotice ? (
            <div key={i}><RegroupNoticeMessage notice={turn.regroupNotice} onLeave={follow} /></div>
          ) : turn.notice ? (
            <div key={i}><UploadNoticeMessage notice={turn.notice} busy={busy} onAsk={q => void chat.send(q)} onLeave={() => chat.setOpen(false)} /></div>
          ) : turn.role === 'user' ? (
            <div key={i} ref={i === lastAsked ? lastQuestion : undefined} className="flex justify-end scroll-mt-2">
              <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-xl rounded-br-md bg-brand-50 px-3.5 py-2 text-sm text-gray-900">{turn.content}</p>
            </div>
          ) : (
            <div key={i} className="text-sm">
              {turn.note ? (
                turn.note === 'empty' ? (
                  // Answered by the app: no model was asked. A question about Spine itself has its answers here, which need no model either.
                  <div className="space-y-2 text-gray-700">
                    <p>
                      {t('There is nothing in your archive yet. Add a document and ask again.')}{' '}
                      <Link to="/upload" onClick={follow} className="text-brand-700 underline">{t('Add a document')}</Link>
                    </p>
                    <p className="text-xs text-gray-500">{t('If your question was about Spine, one of these may answer it:')}</p>
                    <ul className="space-y-1">
                      {HELP_TOPICS.filter(topic => START_TOPICS.includes(topic.id)).slice(0, 4).map(topic => (
                        <li key={topic.id}><button type="button" disabled={busy} onClick={() => void chat.help(topic.id)} className="text-left text-sm text-brand-700 hover:underline">{t(topic.question)}</button></li>
                      ))}
                    </ul>
                    <button type="button" onClick={() => setView('write')} className="text-sm font-medium text-brand-700 hover:underline">{t('Write to a person')}</button>
                  </div>
                ) : turn.note === 'plans' ? (
                  // A question about the records on a plan without answers from them: said at the moment of the need, with the plans one press away (D19).
                  <div className="space-y-2 text-gray-800">
                    <p>{t('Answers from your documents come with Essential or Premium. I can still help you find your way around Spine.')}</p>
                    <Link to="/plans" onClick={follow} className="font-medium text-brand-700 hover:underline">{t('See the plans')}</Link>
                  </div>
                ) : turn.note === 'refused' ? (
                  <div className="space-y-2 text-gray-800">
                    <p>{turn.refusal === 'help_rests' ? t('The assistant has answered a great many questions this month and rests until {date}. A person can still help.', { date: format.date(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1)) })
                      : turn.refusal === 'fair_use' ? t('This account has used what the assistant gives in a month. It answers again on {date}. A person can still help.', { date: format.date(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1)) })
                      : turn.refusal === 'allowance_used' ? t('The questions your plan includes are used. A plan with more lifts it, and a person can still help.')
                      : turn.refusal === 'plan_required' ? t('Answers from your documents come with Essential or Premium. I can still help you find your way around Spine.')
                      : turn.refusal === 'limit' ? t('The assistant has answered as many questions as it can today. It answers again tomorrow, and a person can help now.')
                      : t('The assistant does not answer just now. Try again in a few minutes, or write to a person.')}</p>
                    <div className="flex flex-wrap gap-4">
                      <button type="button" onClick={() => setView('write')} className="font-medium text-brand-700 hover:underline">{t('Write to a person')}</button>
                      {(turn.refusal === 'allowance_used' || turn.refusal === 'plan_required') && <Link to="/plans" onClick={follow} className="font-medium text-brand-700 hover:underline">{t('See the plans')}</Link>}
                    </div>
                  </div>
                ) :
                <p className={turn.note === 'none' || turn.note === 'stopped' ? 'text-gray-500' : 'text-red-600'}>
                  {turn.note === 'none' ? t('No document in your archive matches this. Try other words.')
                    : turn.note === 'stopped' ? t('Stopped.')
                    : turn.note === 'off' ? t('Asking questions is switched off on this server.')
                    : turn.note === 'full' ? t('This conversation is full. Start a new one.')
                    : t('Could not answer just now. Try again.')}
                </p>
              ) : (
                (() => {
                  const sources = numbered(turn.content, turn.sources ?? []);
                  // A citation becomes its number, as a link to the document or to the part of it; one that cannot be tied to a source is dropped.
                  const cite = (label: string) => {
                    const source = sourceFor(label, turn.sources ?? []);
                    return source ? (
                      <Link
                        to={hrefOf(source)} onClick={follow} title={nameOf(source)}
                        className={`mx-0.5 align-text-top hover:bg-brand-100 ${chipClass}`}
                      >{numberOf(sources, source)}</Link>
                    ) : null;
                  };
                  return (
                    <>
                      <div className="text-gray-900"><Markdown text={APP_SAID.includes(turn.content) ? t(turn.content) : oneCitationEach(turn.content, turn.sources ?? [])} cite={cite} /></div>
                      <ShowMe answer={turn.content} question={turns.slice(0, i).reverse().find(x => x.role === 'user')?.content ?? ''} onLeave={() => { const phone = window.matchMedia('(max-width: 767px)').matches; if (phone) chat.setOpen(false); return phone; }} />
                      <AnswerSources sources={sources} also={alsoRead(turn.content, turn.sources ?? [])} hrefOf={hrefOf} onFollow={follow} owner />
                      {(turn.proposals ?? []).map(p => <ProposalCard key={p.id} proposal={p} />)}
                      {turn.offerPerson && <button type="button" onClick={() => setView('write')} className="mt-3 rounded bg-brand-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-brand-700">{t('Write to a person')}</button>}
                      {turn.limited && <p className="mt-2 text-xs text-amber-700">{t('I could not use my tools just now, so I answered from your documents only and could not prepare any change. Try again in a moment.')}</p>}
                    </>
                  );
                })()
              )}
            </div>
          ))}
          {busy && draft && (
            <div className="text-sm" role="status" aria-live="polite">
              {draft.steps.length > 0 && (
                <ul className="mb-2 space-y-0.5 text-xs text-gray-500">
                  {draft.steps.slice(-3).map((step, n, shown) => (
                    <li key={draft.steps.length - shown.length + n} className={`truncate ${n === shown.length - 1 && !draft.text ? 'text-gray-500' : ''}`}>{stepLine(step)}</li>
                  ))}
                </ul>
              )}
              {draft.text ? (
                <div className="text-gray-900"><Markdown text={draftText(draft.text)} cite={() => null} /></div>
              ) : (
                <p className="flex items-center gap-2 text-gray-500">
                  <span className="flex gap-1" aria-hidden="true">
                    {[0, 1, 2].map(d => <span key={d} className="h-1.5 w-1.5 animate-pulse rounded-full bg-gray-300" style={{ animationDelay: `${d * 200}ms` }} />)}
                  </span>
                  {draft.steps.length === 0 && t('Reading your documents…')}
                </p>
              )}
            </div>
          )}
          <div ref={end} />
        </div>
      )}

      {view === 'chat' && (
        <>
        <form onSubmit={e => { e.preventDefault(); void send(); }} className="px-3 pb-3 pt-1">
          {chat.attachError && <p className="px-1 pb-1 text-xs text-red-600" role="alert">{t(chat.attachError)}</p>}
          {files.length > 0 && (
            <ul className="mb-1.5 flex flex-wrap gap-1.5" aria-label={t('Files to send')}>
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="flex max-w-full items-center gap-1 rounded-full border border-gray-200 bg-white py-0.5 pl-2.5 pr-1 text-xs text-gray-700">
                  <span className="truncate">{f.name}</span>
                  <button type="button" onClick={() => setFiles(prev => prev.filter((_, n) => n !== i))} aria-label={t('Remove this file')} title={t('Remove this file')} className="rounded-full px-1.5 text-gray-500 hover:text-red-600">×</button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-end gap-2 rounded-xl border border-gray-200 bg-gray-50/60 py-1.5 pl-3.5 pr-1.5 transition focus-within:border-brand-300 focus-within:bg-white focus-within:ring-2 focus-within:ring-brand-100">
            <input ref={picker} type="file" multiple accept=".pdf,.zip,.docx,.txt,.heic,.heif,application/pdf,application/zip,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,image/*" className="hidden" onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
            <button type="button" onClick={() => picker.current?.click()} disabled={busy} title={t('Attach a file')} aria-label={t('Attach a file')} className="-ml-1.5 mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-gray-500 transition hover:bg-gray-100 hover:text-gray-700 disabled:opacity-50">
              <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.5l-8.6 8.6a5 5 0 0 1-7-7l9-9a3.3 3.3 0 0 1 4.7 4.7l-9 9a1.7 1.7 0 0 1-2.4-2.4l8.3-8.3" /></svg>
            </button>
            <textarea
              ref={input} value={text} onChange={e => setText(e.target.value)} rows={1} maxLength={1000}
              // A keyboard sends on Enter (Shift+Enter is a new line); a touch screen has no Shift, so there Enter is a new line and the arrow sends.
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia('(pointer: coarse)').matches) { e.preventDefault(); void send(); } }}
              onPaste={e => { if (e.clipboardData.files.length > 0) { e.preventDefault(); addFiles(e.clipboardData.files); } }}
              aria-label={t('Your question')} placeholder={files.length > 0 ? t('Add a message, or just send…') : t('Ask about your records, or paste a file…')}
              className="max-h-48 min-h-[2rem] flex-1 resize-none overflow-y-auto bg-transparent py-1.5 text-sm text-gray-900 placeholder:text-gray-500 focus:outline-none"
            />
            {busy ? (
              <button type="button" onClick={chat.stop} title={t('Stop')} aria-label={t('Stop')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-800 text-white transition hover:bg-gray-700">
                <span className="h-2.5 w-2.5 rounded-sm bg-white" aria-hidden="true" />
              </button>
            ) : (
              <button type="submit" disabled={!text.trim() && files.length === 0} title={t('Ask')} aria-label={t('Ask')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white transition hover:bg-brand-700 disabled:bg-gray-200 disabled:text-gray-500">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
              </button>
            )}
          </div>
        </form>
        <p className="px-4 pb-1">
          <button type="button" onClick={() => { const open = support.requests?.find(r => r.row.state !== 'closed'); if (open) { setSupportId(open.row.id); setView('support'); void support.loadHours(); } else setView('write'); }} className="text-sm font-medium text-brand-700 hover:underline">{t('Write to a person')}</button>
        </p>
        <p className="px-4 pb-2 text-[11px] leading-snug text-gray-500">{t('Answers are written by an AI model from your documents and can be wrong: check what matters against the original. It does not say what a result means; ask your doctor.')}</p>
        </>
      )}
    </aside>
    </>
  );
}
