import { useEffect, useRef, useState } from 'react';
import { AskView, DoctorRows, DoctorView, useDoctors } from './practice/Doctors';
import { ClinicRows, ClinicView, useClinicInboxes } from './practice/Clinics';
import { doctorName, inPractice } from '../practice';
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
import { suggestionsFor } from '../chat-suggestions';
import { HELP_TOPICS, START_TOPICS } from 'spine-core/help';
import { askBox, askText, ChatButton, ChatFrame, Icon, iconButton, ICONS, SendButton, sendsOn, STEPPED_ASIDE, Thinking, useChatFrame, UserBubble, useGrowingBox, useSteppedAside } from '@omn-edge/chat-kit';
import { bubbleHidden, saysThePage } from './spine-chat';
import ShowMe from './ShowMe';
import AnswerSources, { alsoRead, chipClass, numbered, numberOf, oneCitationEach, sourceFor, useSourceName } from './AnswerSources';
import { supportContext, useSupport } from './support/useSupport';
import { allowRecordsAccess, stopRecordsAccess } from './support/stop-access';
import { RecordsCards, SupportRow, SupportThread, WriteToPerson } from './support/SupportViews';
import { sealForAnswerer } from '../crypto/support';
import { Loading } from './ui';
import { action } from './buttons';

/** What the app itself says over a card, where the model said nothing (core's `chat/agent.ts`): shown in the person's language. */
const APP_SAID = [msg('I prepared this for you to confirm.'), msg('I prepared this for you to confirm. I was cut off before I finished, so check that nothing is missing.')];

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
  const [view, setView] = useState<'chat' | 'history' | 'write' | 'support' | 'doctor' | 'ask' | 'clinic'>('chat');
  // A doctor's conversation, or a doctor's ask to connect, opened from the list or from a mail's link (`/?talk=`); `sharing` opens the sheet to share with them at once.
  const [doctorId, setDoctorId] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const talkReread = useRef<string | null>(null);
  const [supportId, setSupportId] = useState<string | null>(null);
  // Opened from the mail's link on a request: the panel opens on it, not on the assistant.
  const fromLink = useRef(false);
  const { lang } = useI18n();
  const support = useSupport(chat?.open ?? false);
  const doctors = useDoctors(chat?.open ?? false);
  const clinics = useClinicInboxes(chat?.open ?? false);
  const waitingForYou = doctors.unread + clinics.requests.length;
  const [contact, setContact] = useState<string | null>(null);
  useEffect(() => { api.auth.options().then(o => setContact(o.contact ?? null)).catch(() => undefined); }, []);
  // From the mail that says an answer waits (`/?support=open`): the panel opens on the newest request.
  useEffect(() => {
    if (!new URLSearchParams(location.search).has('support') || !support.requests) return;
    const newest = support.requests[0];
    if (newest) { fromLink.current = true; chat?.setOpen(true); setSupportId(newest.row.id); setView('support'); void support.seen(newest.row.id); void support.loadHours(); }
    navigate({ pathname: location.pathname, search: '' }, { replace: true });
  }, [location.search, support.requests]); // eslint-disable-line react-hooks/exhaustive-deps
  // From a doctor's mail or after connecting (`/?talk=<connection>` or `/?talk=open`): the panel opens on that conversation, or on the list.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const talk = params.get('talk');
    if (!talk || !doctors.connections) return;
    // A connection made a moment ago (connecting from a doctor's profile leads here) is not in the list read before it: read it again, once.
    if (talk !== 'open' && !doctors.connections.some(c => c.id === talk) && talkReread.current !== talk) { talkReread.current = talk; void doctors.refresh(); return; }
    fromLink.current = true;
    chat?.setOpen(true);
    const ask = doctors.asks[0];
    if (talk !== 'open' && doctors.connections.some(c => c.id === talk)) { setDoctorId(talk); setSharing(params.has('share')); setView('doctor'); }
    else if (ask) { setDoctorId(ask.id); setView('ask'); }
    else setView('history');
    navigate({ pathname: location.pathname, search: '' }, { replace: true });
  }, [location.search, doctors.connections]); // eslint-disable-line react-hooks/exhaustive-deps
  // A delete asks again, in place: this is which one is waiting for the yes ('all' for every conversation).
  const [confirming, setConfirming] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const lastQuestion = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // What the person has, for the questions the chat offers outside a document.
  const [tests, setTests] = useState<TrendName[]>([]);
  useEffect(() => { if (chat?.open) void api.trends.names().then(list => setTests(list.filter(n => !n.hidden))).catch(() => undefined); }, [chat?.open]);
  const steppedAside = useSteppedAside();
  useGrowingBox(input, text, view, chat?.open);

  const open = chat?.open ?? false;
  const frame = useChatFrame(open, input, view === 'chat');
  // While an answer is being written, its end is followed; once it is there, the question goes to the top so the answer is read from its first line, not from
  // its list of sources. An empty conversation (the welcome) is read from its top.
  useEffect(() => {
    if (!open || view !== 'chat' || !((chat?.turns.length ?? 0) > 0 || chat?.busy)) return;
    const last = chat?.turns.at(-1);
    if (!chat?.busy && last && last.role !== 'user' && lastQuestion.current) lastQuestion.current.scrollIntoView({ block: 'start' });
    else end.current?.scrollIntoView({ block: 'end' });
  }, [open, view, chat?.turns, chat?.busy, chat?.draft]);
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

  if (!frame.mounted) {
    // The app started a conversation (an upload finished): a note beside the button says so, and opens it.
    const waiting = conversations?.find(c => c.unread) ?? null;
    // A page that offers help (an upload whose grouping waits) says so beside the button, once for that upload, on a phone too: the chat is not
    // opened by itself, since it would cover the page it is about.
    // It wins over the note of an unread report: arriving from an upload, that report is nearly always unread, and the button still counts it.
    const offering = chat.enabled && chat.offer && !putAway.includes(chat.offer) && !offerSeen(chat.offer) ? chat.offer : null;
    const putOfferAway = (key: string) => { markOfferSeen(key); setPutAway(prev => [...prev, key]); };
    // Otherwise, for a person who has not started yet, the welcome is offered the next few times the app is opened, and can be put away. Not in a
    // doctor's practice: its first steps are about the doctor's own records, and read there as if they were about the practice.
    const offerWelcome = !waiting && !offering && guide?.welcome === 'note' && !inPractice(location.pathname);
    // On a phone the button steps aside while the page is read downwards, written in or asked about in place, and the note beside it goes with it (F-11).
    const away = steppedAside || bubbleHidden(location.pathname);
    const aside = away ? STEPPED_ASIDE : '';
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
      {/* One floating thing, not two: what the app has to say (an upload read) is the button's count, and pressing it opens that conversation. */}
      <ChatButton
        aside={away} pathname={location.pathname} label={chat.unread + support.unread + waitingForYou > 0 ? t('Ask your records') + ` (${chat.unread + support.unread + waitingForYou})` : t('Ask your records')}
        onOpen={() => {
          chat.setOpen(true);
          const answered = support.requests?.find(r => r.unread);
          const wrote = doctors.connections?.find(c => c.unread);
          if (doctors.asks[0]) { fromLink.current = true; setDoctorId(doctors.asks[0].id); setView('ask'); } else if (wrote) { fromLink.current = true; setDoctorId(wrote.id); setSharing(false); setView('doctor'); } else if (answered) { setSupportId(answered.row.id); setView('support'); } else if (chat.unread > 0 && waiting) void chat.openConversation(waiting.id);
        }}
      >
        {/* On a phone the note beside the button would cover a card: a dot says there is one, and the button opens it. */}
        {offerWelcome && <span className="sm:hidden absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-brand-600" aria-hidden="true" />}
        {chat.unread + support.unread + waitingForYou > 0 && <span className="max-sm:absolute max-sm:-right-1 max-sm:-top-1 sm:ml-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-600 px-1 text-[10px] font-semibold text-white" aria-hidden="true">{chat.unread + support.unread + waitingForYou}</span>}
      </ChatButton>
      </>
    );
  }

  const icon = (d: string) => <Icon d={d} />;

  return (
    <ChatFrame frame={frame} top="4.25rem" aria-label={t('Ask your records')}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={e => { if (e.dataTransfer.files.length > 0) { e.preventDefault(); addFiles(e.dataTransfer.files); } setDragging(false); }}
    >
      {dragging && <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-brand-400 bg-brand-50/80 text-sm font-medium text-brand-700">{t('Drop files to attach them')}</div>}
      <div className="flex items-start justify-between gap-3 px-4 pb-2 pt-3.5">
        <div className="min-w-0">
          <h2 className="truncate text-[0.95rem] font-medium text-gray-900">{view === 'history' ? t('Conversations') : view === 'write' ? t('Write to a person') : view === 'support' ? t('Support') : view === 'doctor' ? doctorName(doctors.connections?.find(c => c.id === doctorId)?.doctor ?? { title: '', name: '' }) : view === 'ask' ? t('A doctor asks to connect') : view === 'clinic' ? (clinics.inboxes?.find(i => i.id === doctorId)?.label || t('A clinic’s software')) : (chat.origin || turns[0]?.notice || turns[0]?.regroupNotice ? t(chat.title ?? '') : t('Ask your records'))}</h2>
          {/* Two lines, not one cut mid-word: a document's title is often longer than the panel is wide. */}
          {saysThePage(view) && (
            <p className="mt-0.5 line-clamp-2 break-words text-xs text-gray-500">
              <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-emerald-400 align-middle" aria-hidden="true" />
              {t('Looking at: {page}', { page: chat.pageLabel ?? t(pageName(chat.page, location.pathname)) })}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center">
          <button type="button" onClick={() => setView(v => (v === 'history' ? 'chat' : 'history'))} aria-pressed={view === 'history'} title={t('History')} aria-label={t('History')} className={`${iconButton} ${view === 'history' ? 'bg-gray-100 text-gray-900' : ''}`}>
            {icon(ICONS.history)}
          </button>
          <button type="button" onClick={() => { chat.startNew(); setView('chat'); }} title={t('New conversation')} aria-label={t('New conversation')} className={iconButton}>
            {icon(ICONS.add)}
          </button>
          <button type="button" onClick={() => chat.setOpen(false)} title={t('Close')} aria-label={t('Close')} className={iconButton}>
            {icon(ICONS.close)}
          </button>
        </div>
      </div>

      {view === 'doctor' && doctors.connections?.find(c => c.id === doctorId) ? (
        <DoctorView key={doctorId} connection={doctors.connections.find(c => c.id === doctorId)!} startSharing={sharing} onChanged={() => void doctors.refresh()} />
      ) : view === 'ask' && doctors.asks.find(a => a.id === doctorId) ? (
        <AskView ask={doctors.asks.find(a => a.id === doctorId)!} onAnswered={async id => { await doctors.refresh(); if (id) { setDoctorId(id); setSharing(false); setView('doctor'); } else setView('history'); }} />
      ) : view === 'clinic' && clinics.inboxes?.find(i => i.id === doctorId) ? (
        <ClinicView inbox={clinics.inboxes.find(i => i.id === doctorId)!} requests={clinics.requests} onChanged={() => { void clinics.refresh(); setView('history'); }} />
      ) : view === 'history' ? (
        <div data-chat-scroll className="overscroll-contain flex-1 overflow-y-auto px-2 py-2">
          <p className="px-3 pb-1 pt-1 text-xs text-gray-500">{t('Your doctors')}</p>
          <DoctorRows connections={doctors.connections} asks={doctors.asks} current={doctorId}
            onOpen={id => { setDoctorId(id); setSharing(false); setView('doctor'); }} onAsk={id => { setDoctorId(id); setView('ask'); }} />
          {/* A clinic's app is connected from the app itself ("Sign in with Spine"): the group shows once one is. */}
          {((clinics.inboxes ?? []).some(i => i.state === 'open') || clinics.notices.length > 0) && <p className="px-3 pb-1 pt-3 text-xs text-gray-500">{t('Clinic software')}</p>}
          {clinics.notices.length > 0 && (
            <div role="status" className="mx-2 mb-2 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900">
              {clinics.notices.map((n, i) => <p key={i}>{n}</p>)}
              <button type="button" onClick={clinics.dismiss} className="mt-1 underline">{t('Hide')}</button>
            </div>
          )}
          <ClinicRows inboxes={clinics.inboxes} requests={clinics.requests} onOpen={id => { setDoctorId(id); setView('clinic'); }} />
          <p className="px-3 pb-1 pt-3 text-xs text-gray-500">{t('The assistant and support')}</p>
          {(support.requests ?? []).filter(r => r.row.state !== 'closed').length > 0 && (
            <ul className="space-y-0.5">
              {(support.requests ?? []).filter(r => r.row.state !== 'closed').map(r => (
                <SupportRow key={r.row.id} r={r} current={view === 'history' && supportId === r.row.id} onOpen={() => { setSupportId(r.row.id); setView('support'); void support.seen(r.row.id); void support.loadHours(); }} onDelete={() => support.remove(r.row.id)} />
              ))}
            </ul>
          )}
          {conversations === null ? (
            <Loading className="px-2 py-3 text-sm text-gray-500" />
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
          ) : <Loading className="px-4 py-4 text-sm text-gray-500" />;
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
              <UserBubble>{turn.content}</UserBubble>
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
                      {turn.offerPerson && <button type="button" onClick={() => setView('write')} className={`${action({ size: 'sm' })} mt-3`}>{t('Write to a person')}</button>}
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
                  <Thinking />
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
          <div className={askBox}>
            <input ref={picker} type="file" multiple accept=".pdf,.zip,.docx,.txt,.heic,.heif,application/pdf,application/zip,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,image/*" className="hidden" onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
            <button type="button" onClick={() => picker.current?.click()} disabled={busy} title={t('Attach a file')} aria-label={t('Attach a file')} className="-ml-1.5 mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-gray-500 transition hover:bg-gray-100 hover:text-gray-700 disabled:opacity-50">
              <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.5l-8.6 8.6a5 5 0 0 1-7-7l9-9a3.3 3.3 0 0 1 4.7 4.7l-9 9a1.7 1.7 0 0 1-2.4-2.4l8.3-8.3" /></svg>
            </button>
            <textarea
              ref={input} value={text} onChange={e => setText(e.target.value)} rows={1} maxLength={1000}
              onKeyDown={e => { if (sendsOn(e)) { e.preventDefault(); void send(); } }}
              onPaste={e => { if (e.clipboardData.files.length > 0) { e.preventDefault(); addFiles(e.clipboardData.files); } }}
              aria-label={t('Your question')} placeholder={files.length > 0 ? t('Add a message, or just send…') : t('Ask about your records, or paste a file…')}
              className={askText}
            />
            <SendButton busy={busy} disabled={!text.trim() && files.length === 0} onStop={chat.stop} />
          </div>
        </form>
        <p className="px-4 pb-1">
          <button type="button" onClick={() => { const open = support.requests?.find(r => r.row.state !== 'closed'); if (open) { setSupportId(open.row.id); setView('support'); void support.loadHours(); } else setView('write'); }} className="text-sm font-medium text-brand-700 hover:underline">{t('Write to a person')}</button>
        </p>
        <p className="px-4 pb-2 text-[11px] leading-snug text-gray-500">{t('Answers are written by an AI model from your documents and can be wrong: check what matters against the original. It does not say what a result means; ask your doctor.')}</p>
        </>
      )}
    </ChatFrame>
  );
}
