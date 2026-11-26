import type { Episode } from '../api';
import { DOC_TYPE_NAMES } from '../titles';

type Translate = (english: string, values?: Record<string, string | number>) => string;

/** The kinds of document an untitled episode holds, as words: "Referral, lab result and discharge note", in the screen's language. */
function kindsWords(kinds: readonly string[] | undefined, t: Translate): string {
  const words = (kinds ?? []).slice(0, 4).map((k, i) => { const w = t(DOC_TYPE_NAMES[k] ?? k); return i === 0 ? w : w.toLocaleLowerCase(); });
  if (words.length <= 1) return words[0] ?? '';
  return t('{list} and {last}', { list: words.slice(0, -1).join(', '), last: words[words.length - 1]! });
}

/**
 * An episode's name: the owner's title, or else what its documents give: the kinds of document it holds, the place (a stay's, where it holds
 * one) and the dates. Nothing else is ever written, so no name is a clinical inference (FR-ORG-08).
 */
export function episodeName(ep: Pick<Episode, 'title' | 'provider' | 'first_date' | 'last_date'> & { kinds?: Episode['kinds'] }, t: Translate, date: (iso: string) => string = iso => iso): string {
  if (ep.title) return ep.title;
  const dates = ep.first_date && ep.last_date && ep.first_date !== ep.last_date ? `${date(ep.first_date)} – ${date(ep.last_date)}` : ep.first_date ? date(ep.first_date) : '';
  return [kindsWords(ep.kinds, t), ep.provider, dates].filter(Boolean).join(' · ') || t('Episode');
}

/** What an episode is without the owner's own title, which is in the language they wrote it in: the provider and the dates, or just "Episode". */
export function episodeDates(ep: Pick<Episode, 'provider' | 'first_date' | 'last_date'> & { kinds?: Episode['kinds'] }, t: Translate, date?: (iso: string) => string): string {
  return episodeName({ ...ep, title: '' }, t, date);
}
