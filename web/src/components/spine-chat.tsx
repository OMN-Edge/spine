import type { ReactNode } from 'react';
import { BUBBLE_HOME, ChatKit, type BubblePlace } from '@omn-edge/chat-kit';
import { useI18n } from '../i18n';
import VertebraMark from './VertebraMark';

/**
 * Spine's settings for its chats (chat-kit): its words in the person's language, the vertebra beside a person's name in a conversation, and where the
 * button rests on a phone. Its colours are index.css's (`--ck-…` from the palette), so the dark theme follows. Set once, at the app's root.
 */
export function SpineChat({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return <ChatKit words={t} mark={<VertebraMark />} storageKey="spine.chat-bubble" bubbleHome={bubbleHome}>{children}</ChatKit>;
}

/** Where the button rests on a page until it is moved: the plans have their buttons down the right edge ("Choose Family" was under it), so there it starts at the left. */
export const bubbleHome = (pathname: string): BubblePlace => (pathname === '/plans' ? { ...BUBBLE_HOME, side: 'left' } : BUBBLE_HOME);
/** The pages it is not shown on, on a phone: paying is one column of fields with its button at the foot, and nothing there is asked of the records. */
export const bubbleHidden = (pathname: string): boolean => pathname === '/checkout' || pathname.startsWith('/checkout/');

/**
 * Whether the panel's head says which page is open ("Looking at: Timeline"): only where the assistant is, since it is the assistant that reads the page. Under a doctor's
 * name or "Support" the same line read as that person looking at the owner's records (the review of 2026-12-11).
 */
export const saysThePage = (view: string): boolean => view === 'chat';
