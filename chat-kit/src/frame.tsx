import { useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { lockPage } from './page-lock.js';
import { STEPPED_ASIDE, useBubble, useTuckedWhileReading } from './bubble.js';
import { useChatKit } from './settings.js';

/**
 * What a chat is drawn in: the button that opens it, the panel that comes up over the page and fits above a phone's keyboard, and the box a
 * question is typed in. The look is style.css's classes (`ck-…`) on its CSS variables (`--ck-…`); an app's own classes, passed in `className`, win over them.
 */

/** How long the panel takes to come and go, in milliseconds (style.css's `--ck-motion`). */
export const PANEL_MS = 300;
/** Below this width the panel covers the screen and the button is round and can be dragged (style.css's media queries say the same). */
export const PHONE = '(max-width: 639px)';

const cx = (...names: Array<string | false | null | undefined>) => names.filter(Boolean).join(' ');

/** Whether the focus is on something a person writes in: a text box, a text area or a choice typed into (not a tick, a button or the panel's own box). */
export function isField(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; type?: string; isContentEditable?: boolean; closest?: (s: string) => unknown } | null;
  if (!el?.tagName || el.closest?.('aside')) return false;
  if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
  return el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'image', 'hidden'].includes((el.type ?? 'text').toLowerCase());
}

/** Whether the button is out of the way on a phone: while the page is read downwards, a field of it is written in, or it asks something in place (an alert dialog). */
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

/** The button that opens the chat: round with its icon on a phone, where it can be dragged to where it covers nothing, and a pill with its word on a wide screen. */
export function ChatButton({ label, onOpen, aside, pathname = '', className, children }: { label: string; onOpen: () => void; aside: boolean; pathname?: string; className?: string; children?: ReactNode }) {
  const { words, buttonIcon } = useChatKit();
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(PHONE).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE);
    const change = () => setPhone(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  const bubble = useBubble(phone, pathname);
  return (
    <button type="button" style={bubble.style} {...bubble.handlers} onClick={() => { if (!bubble.wasDrag()) onOpen(); }} aria-label={label} className={cx('ck-button', aside && STEPPED_ASIDE, className)}>
      {buttonIcon}
      <span className="ck-button-label">{words('Ask')}</span>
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
    // the top bar included. Only what is marked `data-chat-scroll` and the text box scroll.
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
  // off the screen, and leaves the view panned, so a drag on the conversation would move the whole panel. (And it is not asked to scroll to it.)
  useEffect(() => {
    if (!open || !writing) return;
    const wait = window.matchMedia(PHONE).matches ? PANEL_MS : 0;
    const id = window.setTimeout(() => input.current?.focus({ preventScroll: true }), wait);
    return () => window.clearTimeout(id);
  }, [open, writing]); // eslint-disable-line react-hooks/exhaustive-deps
  return { panel, mounted: open || mounted, entered, seen };
}

/**
 * The panel over the page. On a phone only what is marked `data-chat-scroll` and the text box scroll in it. `top` is where it starts on a wide screen
 * (a CSS length: under the app's own bar, say); the panel is `role="complementary"`, and the screen reading leaves it out of what it tells.
 */
export function ChatFrame({ frame, top, className, style, children, ...rest }: { frame: ReturnType<typeof useChatFrame>; top?: string; children: ReactNode } & HTMLAttributes<HTMLElement>) {
  const { panel, entered, seen } = frame;
  const place = { ...(top ? { '--ck-panel-top': top } : {}), ...(seen ? { top: seen.top, bottom: 'auto', height: seen.height } : {}), ...style } as CSSProperties;
  return (
    <>
      {/* The panel is the height of what can be seen, which a keyboard changes and can report late: this covers the whole screen behind it, so the page never shows through. */}
      {seen && <div aria-hidden="true" className={cx('ck-backdrop', entered && 'ck-in')} />}
      <aside ref={panel} role="complementary" {...rest} style={place} className={cx('ck-panel', entered && 'ck-in', className)}>
        {children}
      </aside>
    </>
  );
}

export const iconButton = 'ck-icon-button';
export const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" className="ck-icon" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
export const ICONS = { close: 'M6 6l12 12M18 6L6 18', add: 'M12 5v14M5 12h14', history: 'M12 7v5l3 2M21 12a9 9 0 1 1-3-6.7M21 4v4h-4' };

/** The box a question is typed in, and its text area. */
export const askBox = 'ck-ask';
export const askText = 'ck-ask-text';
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

const SEND_ICON = <svg viewBox="0 0 24 24" className="ck-send-icon" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>;

/** The arrow that sends, or the square that stops an answer on its way. */
export function SendButton({ busy, disabled, onStop }: { busy: boolean; disabled: boolean; onStop: () => void }) {
  const { words } = useChatKit();
  return busy ? (
    <button type="button" onClick={onStop} title={words('Stop')} aria-label={words('Stop')} className="ck-stop">
      <span className="ck-stop-mark" aria-hidden="true" />
    </button>
  ) : (
    <button type="submit" disabled={disabled} title={words('Ask')} aria-label={words('Ask')} className="ck-send">
      {SEND_ICON}
    </button>
  );
}

/** What the person asked, at the right in the accent's tint, its corner towards them. */
export function UserBubble({ children }: { children: ReactNode }) {
  return <p className="ck-user">{children}</p>;
}

/**
 * What the other person wrote, in a conversation between people: a card with the app's mark and their name, the same wherever people write to each
 * other. `dashed` marks one that asks for something.
 */
export function OtherMessage({ name, dashed = false, children }: { name: string; dashed?: boolean; children: ReactNode }) {
  const { mark } = useChatKit();
  return (
    <div className={cx('ck-other', dashed && 'ck-other-asks')}>
      <p className="ck-other-name">{mark}{name}</p>
      {children}
    </div>
  );
}

/**
 * The field a person writes to another person in: the chat's box and arrow, growing with what is typed, sent with Enter where there is a keyboard and with
 * the arrow on a touch screen. It is inside the conversation's own `<form>`, whose submit sends. `before` is a button at its start (attach, share).
 */
export function WriteBox({ value, onChange, onSend, disabled, label, placeholder, id, before }: {
  value: string; onChange: (value: string) => void; onSend: () => void; disabled: boolean; label: string; placeholder: string; id?: string; before?: ReactNode;
}) {
  const { words } = useChatKit();
  const input = useRef<HTMLTextAreaElement>(null);
  useGrowingBox(input, value);
  return (
    <div className={cx('ck-ask', before ? 'ck-ask-before' : null)}>
      {before}
      <textarea ref={input} id={id} rows={1} value={value} maxLength={4000} aria-label={label} placeholder={placeholder} onChange={e => onChange(e.target.value)}
        onKeyDown={e => { if (sendsOn(e)) { e.preventDefault(); if (!disabled) onSend(); } }} className="ck-ask-text" />
      <button type="submit" disabled={disabled} title={words('Send')} aria-label={words('Send')} className="ck-send">{SEND_ICON}</button>
    </div>
  );
}

/** Three dots while an answer is on its way. */
export const Thinking = () => (
  <span className="ck-thinking" aria-hidden="true">
    {[0, 1, 2].map(d => <span key={d} className="ck-dot" style={{ animationDelay: `${d * 200}ms` }} />)}
  </span>
);
