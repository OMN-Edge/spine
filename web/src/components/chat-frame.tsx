import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { useI18n } from '../i18n';
import { lockPage } from '../page-lock';
import VertebraMark from './VertebraMark';
import { STEPPED_ASIDE, useBubble, useTuckedWhileReading } from './chat-bubble';

/**
 * What the owner's chat (`ChatPanel`) and the one on a share (`SharedChat`) are drawn in: the button that opens it, the panel that comes up over the page and fits above a phone's
 * keyboard, and the box a question is typed in. One place, since the share's was apart and had none of what was put right on a phone.
 */

/** How long the panel takes to come and go, in milliseconds (the class `duration-300`). */
export const PANEL_MS = 300;
const PHONE = '(max-width: 639px)';

/** Whether the focus is on something a person writes in: a text box, a text area or a choice typed into (not a tick, a button or the panel's own box). */
export function isField(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; type?: string; isContentEditable?: boolean; closest?: (s: string) => unknown } | null;
  if (!el?.tagName || el.closest?.('aside')) return false;
  if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
  return el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'image', 'hidden'].includes((el.type ?? 'text').toLowerCase());
}

/** Whether the button is out of the way on a phone: while the page is read downwards (chat-bubble.ts), a field of it is written in (T-57), or it asks something in place (T-100). */
export function useSteppedAside(): boolean {
  const tucked = useTuckedWhileReading();
  const [writing, setWriting] = useState(false);
  const [asking, setAsking] = useState(false);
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
  return tucked || writing || asking;
}

/** The button that opens the chat: round with its star on a phone, where it can be dragged to where it covers nothing, and a pill with its word on a wide screen. */
export function ChatButton({ label, onOpen, aside, pathname = '', children }: { label: string; onOpen: () => void; aside: boolean; pathname?: string; children?: ReactNode }) {
  const { t } = useI18n();
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(PHONE).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE);
    const change = () => setPhone(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  const bubble = useBubble(phone, pathname);
  return (
    <button
      type="button" style={bubble.style} {...bubble.handlers} onClick={() => { if (!bubble.wasDrag()) onOpen(); }} aria-label={label}
      className={`[body[data-nav-open]_&]:hidden fixed bottom-24 right-5 z-30 flex items-center sm:bottom-5 gap-2 rounded-full border border-gray-200 bg-white/95 p-3 sm:py-2.5 sm:pl-3.5 sm:pr-4 text-sm text-gray-700 shadow-md backdrop-blur transition hover:shadow-lg hover:text-gray-900 ${aside ? STEPPED_ASIDE : ''}`}
    >
      <svg viewBox="0 0 24 24" className="h-4 w-4 text-brand-600" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3zM18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8L18 15z" />
      </svg>
      <span className="hidden sm:inline">{t('Ask')}</span>
      {children}
    </button>
  );
}

/**
 * The panel as it comes, stays and goes: the element, whether it is drawn (it stays for the length of its move before it is taken away), and how much of a phone's screen it fits.
 * `input` is given the focus once the panel is in place, while `writing` (the panel may show something other than the box).
 */
export function useChatFrame(open: boolean, input: RefObject<HTMLTextAreaElement | null>, writing = true) {
  const panel = useRef<HTMLElement>(null);
  const [entered, setEntered] = useState(false);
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
    const phone = window.matchMedia(PHONE);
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
  // The box takes focus once the panel is in place, not while it is still sliding up from below the screen: a phone's browser scrolls to show a box it is given focus while it is
  // off the screen, and leaves the view panned, so the first time the keyboard came up a drag on the conversation moved the whole panel. (And it is not asked to scroll to it.)
  useEffect(() => {
    if (!open || !writing) return;
    const wait = window.matchMedia(PHONE).matches ? PANEL_MS : 0;
    const id = window.setTimeout(() => input.current?.focus({ preventScroll: true }), wait);
    return () => window.clearTimeout(id);
  }, [open, writing]); // eslint-disable-line react-hooks/exhaustive-deps
  return { panel, mounted: open || mounted, entered, seen };
}

/** The panel over the page. On a phone only what is marked `data-chat-scroll` and the text box scroll in it. */
export function ChatFrame({ frame, top = 'sm:top-3', children, ...rest }: { frame: ReturnType<typeof useChatFrame>; /** Where it starts on a wide screen: under the app's bar, or at the top. */ top?: string; children: ReactNode } & HTMLAttributes<HTMLElement>) {
  const { panel, entered, seen } = frame;
  return (
    <>
      {/* The panel is the height of what can be seen, which a keyboard changes and can report late: this covers the whole screen behind it, so the page never shows through. */}
      {seen && <div aria-hidden="true" className={`fixed inset-0 z-[39] bg-white transition-opacity duration-300 motion-reduce:transition-none sm:hidden ${entered ? 'opacity-100' : 'opacity-0'}`} />}
      <aside ref={panel} role="complementary" {...rest}
        style={seen ? { top: seen.top, bottom: 'auto', height: seen.height } : undefined}
        className={`fixed inset-0 z-40 flex flex-col overscroll-contain bg-white transition-[transform,opacity] duration-300 ease-out motion-reduce:transition-none sm:inset-auto sm:bottom-3 sm:right-3 ${top} sm:w-[25rem] sm:rounded-xl sm:border sm:border-gray-200 sm:shadow-[0_10px_40px_-12px_rgba(15,23,42,0.2)] ${entered ? 'translate-y-0 opacity-100' : 'translate-y-full opacity-0 sm:translate-y-2'}`}
      >
        {children}
      </aside>
    </>
  );
}

/**
 * Whether the panel's head says which page is open ("Looking at: Timeline"): only where the assistant is, since it is the assistant that reads the page. Under a doctor's
 * name or "Support" the same line read as that person looking at the owner's records (the review of 2026-12-11).
 */
export const saysThePage = (view: string): boolean => view === 'chat';

export const iconButton = 'rounded-lg p-1.5 text-gray-500 transition hover:bg-gray-100 hover:text-gray-700';
export const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
export const ICONS = { close: 'M6 6l12 12M18 6L6 18', add: 'M12 5v14M5 12h14', history: 'M12 7v5l3 2M21 12a9 9 0 1 1-3-6.7M21 4v4h-4' };

export const askBox = 'flex items-end gap-2 rounded-xl border border-gray-200 bg-gray-50/60 py-1.5 pl-3.5 pr-1.5 transition focus-within:border-brand-300 focus-within:bg-white focus-within:ring-2 focus-within:ring-brand-100';
export const askText = 'max-h-48 min-h-[2rem] flex-1 resize-none overflow-y-auto bg-transparent py-1.5 text-sm text-gray-900 placeholder:text-gray-500 focus:outline-none';
/** A keyboard sends on Enter (Shift+Enter is a new line); a touch screen has no Shift, so there Enter is a new line and the arrow sends. */
export const sendsOn = (e: { key: string; shiftKey: boolean; nativeEvent: { isComposing: boolean } }): boolean =>
  e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia('(pointer: coarse)').matches;

/** The box grows with what is typed (up to a limit, then it scrolls) and shrinks back once the message is sent. */
export function useGrowingBox(input: RefObject<HTMLTextAreaElement | null>, ...when: unknown[]): void {
  useEffect(() => {
    const box = input.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 192)}px`;
  }, when); // eslint-disable-line react-hooks/exhaustive-deps
}

const sendArrow = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white transition hover:bg-brand-700 disabled:bg-gray-200 disabled:text-gray-500';
const SEND_ICON = <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>;

/** The arrow that sends, or the square that stops an answer on its way. */
export function SendButton({ busy, disabled, onStop }: { busy: boolean; disabled: boolean; onStop: () => void }) {
  const { t } = useI18n();
  return busy ? (
    <button type="button" onClick={onStop} title={t('Stop')} aria-label={t('Stop')} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-800 text-white transition hover:bg-gray-700">
      <span className="h-2.5 w-2.5 rounded-sm bg-white" aria-hidden="true" />
    </button>
  ) : (
    <button type="submit" disabled={disabled} title={t('Ask')} aria-label={t('Ask')} className={sendArrow}>
      {SEND_ICON}
    </button>
  );
}

/** What the person asked, at the right in the brand's tint, its corner towards them: the owner's chat, a link's, the support conversation and the desk's assistant alike. */
export function UserBubble({ children }: { children: ReactNode }) {
  return <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-xl rounded-br-md bg-brand-50 px-3.5 py-2 text-sm text-gray-900">{children}</p>;
}

/**
 * What the other person wrote, in a conversation between people (a doctor and a patient, a person and support): a card with the vertebra and their name, the
 * same wherever people write to each other. `dashed` marks one that asks for something.
 */
export function OtherMessage({ name, dashed = false, children }: { name: string; dashed?: boolean; children: ReactNode }) {
  return (
    <div className={`rounded-lg border bg-white px-3.5 py-3 text-sm ${dashed ? 'border-dashed border-brand-200' : 'border-gray-200'}`}>
      <p className="mb-1.5 flex items-center gap-2 font-medium text-gray-900"><VertebraMark />{name}</p>
      {children}
    </div>
  );
}

/**
 * The field a person writes to another person in: the chats' box and arrow, growing with what is typed, sent with Enter where there is a keyboard and with
 * the arrow on a touch screen. It is inside the conversation's own `<form>`, whose submit sends. `before` is a button at its start (attach, share).
 */
export function WriteBox({ value, onChange, onSend, disabled, label, placeholder, id, before }: {
  value: string; onChange: (value: string) => void; onSend: () => void; disabled: boolean; label: string; placeholder: string; id?: string; before?: ReactNode;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLTextAreaElement>(null);
  useGrowingBox(input, value);
  return (
    <div className={`${askBox} ${before ? '!pl-1.5' : ''}`}>
      {before}
      <textarea ref={input} id={id} rows={1} value={value} maxLength={4000} aria-label={label} placeholder={placeholder} onChange={e => onChange(e.target.value)}
        onKeyDown={e => { if (sendsOn(e)) { e.preventDefault(); if (!disabled) onSend(); } }} className={askText} />
      <button type="submit" disabled={disabled} title={t('Send')} aria-label={t('Send')} className={sendArrow}>{SEND_ICON}</button>
    </div>
  );
}

export const Thinking = () => (
  <span className="flex gap-1" aria-hidden="true">
    {[0, 1, 2].map(d => <span key={d} className="h-1.5 w-1.5 animate-pulse rounded-full bg-gray-300" style={{ animationDelay: `${d * 200}ms` }} />)}
  </span>
);
