import { useMemo } from 'react';
import type { Episode } from '../api';
import { useFormat } from '../format';
import { useI18n } from '../i18n';
import { DOC_TYPE_NAMES } from '../titles';
import { useListTitles } from '../useListTitles';

type Translate = (english: string, values?: Record<string, string | number>) => string;

/** The kinds of document an untitled episode holds, as words: "Referral, lab result and discharge note", in the screen's language. */
function kindsWords(kinds: readonly string[] | undefined, t: Translate): string {
  const words = (kinds ?? []).slice(0, 4).map((k, i) => { const w = t(DOC_TYPE_NAMES[k] ?? k); return i === 0 ? w : w.toLocaleLowerCase(); });
  if (words.length <= 1) return words[0] ?? '';
  return t('{list} and {last}', { list: words.slice(0, -1).join(', '), last: words[words.length - 1]! });
}

/** Which paper's subject names an episode first: the one that says why the person was there. */
const SUBJECT_ORDER = ['discharge_note', 'consultation_note', 'imaging', 'lab_result', 'prescription', 'vaccination', 'other'];

/**
 * What an episode was about, in its papers' own words: the part of a title after its heading ("Bilet de externare: colică renală stângă"),
 * from the paper that says most of why (a discharge note before a consultation before the rest). Null when no title has one. And whether
 * its papers name more than one place, when the first one's is not the episode's.
 */
export function episodeSubject(docs: ReadonlyArray<{ title?: string | null; doc_type?: string | null; provider?: string | null }>): { subject: string | null; places: number } {
  const rank = (type: string | null | undefined) => { const i = SUBJECT_ORDER.indexOf(type ?? 'other'); return i < 0 ? SUBJECT_ORDER.length : i; };
  const subject = [...docs]
    .sort((a, b) => rank(a.doc_type) - rank(b.doc_type))
    // After the heading's colon, or a dash between spaces ("Urology consultation — painful urination").
    .map(d => /^[^:—]{2,80}?(?::|\s—)\s*(\S.*)$/s.exec(d.title?.trim() ?? '')?.[1]?.trim())
    .find(Boolean) ?? null;
  const places = new Set(docs.map(d => d.provider?.trim().toLowerCase()).filter(Boolean)).size;
  return { subject: subject ? subject.charAt(0).toLocaleUpperCase() + subject.slice(1) : null, places };
}

/**
 * An episode's name: the owner's title, or else what its documents give: what it was about as their titles print it (`episodeSubject`),
 * or the kinds of document it holds and the place (only where they name one place), and the dates. Nothing else is ever written, so no name
 * is a clinical inference (FR-ORG-08): a subject is the papers' own words.
 */
export function episodeName(
  ep: Pick<Episode, 'title' | 'provider' | 'first_date' | 'last_date'> & { kinds?: Episode['kinds'] }, t: Translate, date: (iso: string) => string = iso => iso,
  of?: { subject: string | null; places: number },
): string {
  if (ep.title) return ep.title;
  const dates = ep.first_date && ep.last_date && ep.first_date !== ep.last_date ? `${date(ep.first_date)} – ${date(ep.last_date)}` : ep.first_date ? date(ep.first_date) : '';
  if (of?.subject) return [of.subject, dates].filter(Boolean).join(' · ');
  const place = of && of.places > 1 ? null : ep.provider;
  return [kindsWords(ep.kinds, t), place, dates].filter(Boolean).join(' · ') || t('Episode');
}

/** What an episode is without the owner's own title, which is in the language they wrote it in: the provider and the dates, or just "Episode". */
export function episodeDates(ep: Pick<Episode, 'provider' | 'first_date' | 'last_date'> & { kinds?: Episode['kinds'] }, t: Translate, date?: (iso: string) => string): string {
  return episodeName({ ...ep, title: '' }, t, date);
}

/**
 * Names episodes alike on every screen (the filter, a document, a share's form, Episodes): by their papers' subjects (`episodeSubject`), read from
 * the titles in the screen's language where a translation is kept, else as `episodeName` names an episode with no such title.
 */
export function useEpisodeName(episodes: ReadonlyArray<Pick<Episode, 'papers'>>): (ep: Parameters<typeof episodeName>[0] & Pick<Episode, 'papers'>) => string {
  const { t } = useI18n();
  const format = useFormat();
  const ids = useMemo(() => [...new Set(episodes.flatMap(e => (e.papers ?? []).map(p => p.id)))], [episodes]);
  const { titleOf } = useListTitles(ids);
  return ep => episodeName(ep, t, format.date, ep.papers ? episodeSubject(ep.papers.map(p => ({ ...p, title: titleOf(p) }))) : undefined);
}
