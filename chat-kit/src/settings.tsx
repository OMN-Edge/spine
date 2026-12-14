import { createContext, useContext, type ReactNode } from 'react';

/**
 * What an app tells the chat about itself. Every field has a default, so `<ChatKit>` can be left out entirely: the words are then English, the button
 * carries a star, and its place on a phone is kept under `chat-kit.bubble`.
 */
export interface ChatKitSettings {
  /**
   * The chat's own words, in the app's language: called with the English text and its values ("Show me “{control}”", { control }), as an app's
   * translation function is. The default fills the values into the English.
   */
  words: (english: string, values?: Record<string, string | number>) => string;
  /** The mark beside another person's name in a conversation between people (`OtherMessage`): the app's logo, say. */
  mark: ReactNode;
  /** Drawn in the round button that opens the chat. */
  buttonIcon: ReactNode;
  /** The key the place a person dragged the button to on a phone is kept under (localStorage). */
  storageKey: string;
  /** Where the button rests on a page until it is moved: an app with buttons along the right edge of one page puts it at the left there. */
  bubbleHome: (pathname: string) => BubblePlace;
}

/** Where the chat's button rests on a phone: against the left or the right edge, so far up from the bottom (in CSS pixels). */
export interface BubblePlace { side: 'left' | 'right'; bottom: number }

/** Where it rests until it is moved: the right edge, above a phone's bottom bar. */
export const BUBBLE_HOME: BubblePlace = { side: 'right', bottom: 96 };

/** Fills `{name}` in a text with its value: what the words are when an app gives none. */
export const fillIn = (text: string, values?: Record<string, string | number>): string =>
  values ? text.replace(/\{(\w+)\}/g, (all, name: string) => (name in values ? String(values[name]) : all)) : text;

const STAR = (
  <svg viewBox="0 0 24 24" className="ck-star" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3zM18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8L18 15z" />
  </svg>
);

export const DEFAULTS: ChatKitSettings = { words: fillIn, mark: null, buttonIcon: STAR, storageKey: 'chat-kit.bubble', bubbleHome: () => BUBBLE_HOME };

const Settings = createContext<ChatKitSettings>(DEFAULTS);

/** The settings for every chat part inside it; what is not given keeps its default. */
export function ChatKit({ children, ...given }: Partial<ChatKitSettings> & { children: ReactNode }) {
  const parent = useContext(Settings);
  const defined = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) as Partial<ChatKitSettings>;
  return <Settings.Provider value={{ ...parent, ...defined }}>{children}</Settings.Provider>;
}

export const useChatKit = (): ChatKitSettings => useContext(Settings);
