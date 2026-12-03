import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';

/** Where the assistant's button rests on a phone: against the left or the right edge, so far up from the bottom (in CSS pixels). */
export interface BubblePlace { side: 'left' | 'right'; bottom: number }

/** Where it rests until it is moved: the right edge, above the phone's bottom bar (the class `bottom-24` it had before it could be moved). */
export const BUBBLE_HOME: BubblePlace = { side: 'right', bottom: 96 };
/** Its gap to the edge it rests on (`right-5`), and the room kept for the page's header at the top. */
const EDGE = 20;
const HEADER = 72;
/** How far a finger moves before a press is a drag, not a tap. */
export const DRAG_SLOP = 6;
const KEY = 'spine.chat-bubble';

/**
 * Where the button goes when it is let go at (x, y), its centre, on a screen this wide and high: to the nearer side, at that height, kept off
 * the header and the bottom edge.
 */
export function snapBubble(x: number, y: number, width: number, height: number, size: number): BubblePlace {
  const bottom = Math.round(height - y - size / 2);
  return { side: x < width / 2 ? 'left' : 'right', bottom: Math.max(16, Math.min(bottom, height - HEADER - size)) };
}

/**
 * Where it rests on a page until it is moved: the plans have their buttons down the right edge ("Choose Family" was under it), so there it
 * starts at the left.
 */
export const bubbleHome = (pathname: string): BubblePlace => (pathname === '/plans' ? { ...BUBBLE_HOME, side: 'left' } : BUBBLE_HOME);
/** The pages it is not shown on, on a phone: paying is one column of fields with its button at the foot, and nothing there is asked of the records. */
export const bubbleHidden = (pathname: string): boolean => pathname === '/checkout' || pathname.startsWith('/checkout/');
/** The classes that put it out of the way on a phone. */
export const STEPPED_ASIDE = 'max-sm:pointer-events-none max-sm:translate-y-24 max-sm:opacity-0';
/** After the page moved from `last` to `y`: whether it steps aside (read downwards, past the top) or comes back (read upwards); null for a move too small to tell. */
export const tuckAfter = (last: number, y: number): boolean | null => (Math.abs(y - last) < 8 ? null : y > last && y > 80);
/** Whether it is out of the way now: it steps aside while the page is read downwards, so it never rests on a card's text, and scrolling up brings it back. */
export function useTuckedWhileReading(): boolean {
  const [tucked, setTucked] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      const next = tuckAfter(last, y);
      if (next === null) return;
      setTucked(next);
      last = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  return tucked;
}

/** The place the person moved it to on this device, if they did (and the store can be read): it holds on every page. */
export function movedBubble(): BubblePlace | null {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as BubblePlace | null;
    if (kept && (kept.side === 'left' || kept.side === 'right') && Number.isFinite(kept.bottom)) return kept;
  } catch { /* the home place */ }
  return null;
}

/**
 * The assistant's button on a phone, moved like a chat bubble: dragged anywhere with a finger, it settles against the nearer edge where it
 * was let go, and stays there on this device. A press that does not move is a tap and opens the panel; one that moved does not.
 */
export function useBubble(phone: boolean, pathname: string) {
  // Where the person put it holds on every page; until they have, each page has its own home.
  const [moved, setMoved] = useState<BubblePlace | null>(movedBubble);
  const place = moved ?? bubbleHome(pathname);
  const [held, setHeld] = useState<{ x: number; y: number } | null>(null);
  const start = useRef<{ x: number; y: number; dragged: boolean } | null>(null);
  const justDragged = useRef(false);

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (!phone) return;
    start.current = { x: e.clientX, y: e.clientY, dragged: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const s = start.current;
    if (!s) return;
    if (!s.dragged && Math.hypot(e.clientX - s.x, e.clientY - s.y) < DRAG_SLOP) return;
    s.dragged = true;
    setHeld({ x: e.clientX, y: e.clientY });
  };
  const onPointerUp = (e: PointerEvent<HTMLElement>) => {
    const s = start.current;
    start.current = null;
    if (!s?.dragged) return;
    justDragged.current = true;
    const size = e.currentTarget.offsetWidth || 44;
    const next = snapBubble(e.clientX, e.clientY, window.innerWidth, window.innerHeight, size);
    setHeld(null);
    setMoved(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* kept for this visit only */ }
  };
  /** Whether the click that follows a drag is to be ignored (it is read once). */
  const wasDrag = () => { const was = justDragged.current; justDragged.current = false; return was; };

  const style: CSSProperties | undefined = !phone ? undefined
    : held ? { left: held.x, top: held.y, right: 'auto', bottom: 'auto', transform: 'translate(-50%, -50%)', transition: 'none', touchAction: 'none' }
    : { [place.side]: EDGE, [place.side === 'left' ? 'right' : 'left']: 'auto', bottom: Math.max(16, Math.min(place.bottom, window.innerHeight - HEADER - 44)), touchAction: 'none' };
  return { style, wasDrag, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: () => { start.current = null; setHeld(null); } } };
}
