import { useSyncExternalStore } from 'react';

/**
 * What became of the cards the assistant prepared (waiting, confirmed, the link one made), kept outside the panel: closing the panel or leaving its conversation
 * takes the cards off the page, and one that came back as if untouched could be confirmed twice. Gone with the page, and forgotten at sign-out.
 */
const kept = new Map<string, unknown>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(l => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** State of a card by a name of its own (its proposal's id); `initial` must be the same value each time. */
export function useKept<T>(key: string, initial: T): [T, (value: T) => void] {
  const read = () => (kept.has(key) ? kept.get(key) as T : initial);
  return [useSyncExternalStore(subscribe, read, read), value => { kept.set(key, value); changed(); }];
}
export function forgetCards(): void { kept.clear(); changed(); }

/** What an answer had beside its words, which the conversation is not stored with. */
export interface Beside<P> { content: string; proposals?: P; limited?: boolean; offerPerson?: boolean }

/**
 * A conversation read again (the app added to it, or the person came back to it) with what its answers of this visit had beside their words: their cards and the
 * offer of a person. Each is put back on the last answer with those words that has not got one.
 */
export function withBeside<P, T extends { role: string; content: string }>(turns: T[], beside: Beside<P>[]): T[] {
  const out = [...turns];
  const given = new Set<number>();
  for (const b of [...beside].reverse()) {
    let at = out.length - 1;
    while (at >= 0 && !(out[at]!.role === 'assistant' && out[at]!.content === b.content && !given.has(at))) at--;
    if (at < 0) continue;
    given.add(at);
    out[at] = { ...out[at]!, ...b };
  }
  return out;
}
