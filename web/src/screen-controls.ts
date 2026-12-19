import * as kit from '@omn-edge/chat-kit/screen';
import type { AppWords, ScreenControl, ScreenRules, Seen } from '@omn-edge/chat-kit/screen';

/**
 * Spine's screens as the assistant reads them (@omn-edge/chat-kit/screen does the reading): a link to a document, a doctor, a person, an upload or a share link is
 * told by its kind alone, never by its words; the main button is the brand's filled one; a red control erases.
 */
export const SPINE_SCREEN: ScreenRules = {
  records: [[/^\/documents\//, 'a document card'], [/^\/doctors\/./, 'a doctor'], [/^\/people\/./, 'a person'], [/^\/uploads\/./, 'an upload'], [/^\/share-links\/(?!new$)./, 'a share link']],
  isMain: e => /\bbg-brand-600\b|\bbg-accent\b/.test(e.className),
  erases: e => /\b(?:bg|text)-red-[5-9]00\b/.test(e.className),
};

export { appWords, asksToErase, controlsToShow, describeControls, pickControl, quotedWords, showControl, type AppWords, type ScreenControl, type Seen } from '@omn-edge/chat-kit/screen';
export const controlsFrom = <E,>(seen: Array<Seen<E>>, app: AppWords, screenHeight: number): Array<ScreenControl<E>> => kit.controlsFrom(seen, app, screenHeight, SPINE_SCREEN);
export const readControls = (app: AppWords, root?: ParentNode): ScreenControl[] => kit.readControls(app, SPINE_SCREEN, root);
export const findControl = (words: string, app: AppWords): HTMLElement | null => kit.findControl(words, app, SPINE_SCREEN);
