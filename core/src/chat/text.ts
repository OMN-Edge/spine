import type { Document } from '../types.js';

/**
 * How a document is written into what a model reads: its headline, its name, the owner's notes, and text cut to a length. One place, so the
 * assistant, the links' judge and the card a document is embedded as (`similarity/card.ts`) say a document the same way. The card is hashed
 * with its vector: what these write must not change, or every document is embedded again.
 */

/** The text, cut to `n` characters with an ellipsis when it was longer. */
export const clip = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n)}…` : text);

/** A document type as words: `lab_result` is "lab result". */
const typeWords = (docType: string): string => docType.replace(/_+/g, ' ');

/** Title, type, provider and date, those it has, between dots; empty when it has none. */
export const headParts = (doc: Pick<Document, 'title' | 'doc_type' | 'provider' | 'doc_date'>): string =>
  [doc.title, doc.doc_type ? typeWords(doc.doc_type) : null, doc.provider, doc.doc_date].filter(Boolean).join(' · ');

/** The headline, for a line about a document: "document" when it has nothing to say. */
export const headline = (doc: Pick<Document, 'title' | 'doc_type' | 'provider' | 'doc_date'>): string => headParts(doc) || 'document';

/** The owner's notes about a document can be long; this much of them goes with it. */
const NOTES_MAX = 600;

/** The owner's notes on one line and cut, as a line of what the model reads; null when there are none. */
export function ownerNotesLine(doc: Pick<Document, 'user_notes'>): string | null {
  const notes = doc.user_notes?.replace(/\s+/g, ' ').trim();
  return notes ? `owner's notes: ${clip(notes, NOTES_MAX)}` : null;
}
