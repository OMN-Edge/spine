import type { ChatStep } from '../api';

/**
 * What the assistant is doing, in the person's language, for the line above an answer being written. Used by both chats; on a share
 * (`shared`) the reader is not the patient, so what it looks in is "the shared documents", not "yours" (T-64).
 */
export function stepText(t: (s: string, v?: Record<string, string | number>) => string, step: ChatStep, shared = false): string {
  const what = step.detail ?? '';
  switch (step.kind) {
    // The words a search was given are the model's, often in English whatever the screen's language: the line says what it does, not those words.
    case 'search': return shared ? t('Searching the shared documents') : t('Searching your documents');
    case 'open': return t('Reading “{what}”', { what });
    case 'series': return t('Looking at the values of “{what}”', { what });
    case 'tests': return shared ? t('Checking which tests are shared') : t('Checking which tests you have');
    case 'connections': return t('Following the connections of “{what}”', { what });
    case 'fields': return t('Reading the fields of “{what}”', { what });
    case 'shares': return t('Looking at your share links');
    case 'doctors': return t('Looking at your doctors');
    case 'uploads': return t('Looking at your uploads');
    case 'pages': return t('Reading the text of pages {what}', { what });
    case 'plan': return t('Reading the regrouping plan');
    case 'library': return t('Looking at your tags and providers');
    case 'help': return t('Reading how Spine works');
    case 'propose': return t('Preparing a change for you to confirm');
  }
}

/** The text of an answer still being written: citations are only numbered once the whole reply is in, so none shows half-made. */
export const draftText = (text: string) =>
  text.replace(/\s*\[(?:[DTCS]\d+(?:\.[a-z0-9_]+)?[,;\s]*)+\]/g, '').replace(/\s*\[[^\]]*$/, '');
