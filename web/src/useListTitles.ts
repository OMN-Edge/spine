import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type TranslationStop } from './api';
import { startsWithCapital } from './format';
import { screensIn, useI18n } from './i18n';

/** The most titles one request asks for (the core's limit); a longer list is asked for in turns. */
const CHUNK = 60;

/**
 * The titles and summaries of the documents a list shows, in the interface language: what is kept comes at once, and a document not yet translated is
 * translated in the background and asked for again shortly. Only texts that still match their document are given, so one is never translated from
 * different words. A list that shows part of its documents at a time passes the ones on screen.
 * With `warm` false only what is kept is asked for and nothing is started, for a list of every document that is not itself what the reader came to see.
 * `titleOf` and `summaryOf` give what to show for a document: the translation where there is one, else the document's own.
 */
/**
 * Whether a list asks again for titles still being translated, given how many rounds in a row brought none (`idle`) and whether this one brought some:
 * as long as each round brings some, so a long list (a queue of thirty) is translated to its end, and for at most eight rounds, three seconds apart,
 * that bring none. The rounds without news so far, or null to stop.
 */
export const askAgain = (pending: boolean, idle: number, fresh: boolean): number | null => (!pending ? null : fresh ? 0 : idle < 8 ? idle + 1 : null);

export function useListTitles(ids: string[], warm = true) {
  const { lang } = useI18n();
  const [titles, setTitles] = useState<Record<string, string | null>>({});
  const [summaries, setSummaries] = useState<Record<string, string>>({});
  // Whether some of the list is being translated now, and why it stopped if it did: what the list's one line says (`ListTranslationNote`).
  const [translating, setTranslating] = useState(false);
  const [stopped, setStopped] = useState<TranslationStop | null>(null);
  const key = [...new Set(ids)].join(',');
  useEffect(() => { setTitles({}); setSummaries({}); setTranslating(false); setStopped(null); }, [lang]);
  useEffect(() => {
    if (!key) return;
    let live = true;
    let timer: number | undefined;
    let idle = 0;
    const known = new Set<string>();
    const all = key.split(',');
    const load = async () => {
      let pending = false;
      let fresh = false;
      let stop: TranslationStop | null = null;
      for (let i = 0; i < all.length && live; i += CHUNK) {
        const answer = await api.documents.titles(all.slice(i, i + CHUNK), lang, warm).catch(() => null);
        if (!answer || !live) continue;
        pending ||= answer.pending;
        stop ??= answer.stopped ?? null;
        for (const [id, title] of Object.entries(answer.titles)) if (title != null && !known.has(id)) { known.add(id); fresh = true; }
        setTitles(held => ({ ...held, ...answer.titles }));
        setSummaries(held => ({ ...held, ...(answer.summaries ?? {}) }));
      }
      if (!live) return;
      const next = askAgain(pending, idle, fresh);
      const again = next !== null;
      if (again) idle = next;
      setTranslating(warm && again);
      setStopped(warm ? stop : null);
      if (again) timer = window.setTimeout(() => { void load(); }, 3000);
    };
    void load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [key, lang, warm]);
  return {
    translating,
    stopped,
    titleOf: <T extends { id: string; title: string | null }>(doc: T): string | null => titles[doc.id] ?? doc.title,
    summaryOf: <T extends { id: string; ai_summary: string | null }>(doc: T): string | null => summaries[doc.id] ?? doc.ai_summary,
  };
}

/** The specialties a list shows, as one text that changes only when one it did not have appears: what `useTerms` asks again by. */
export const namesListed = (docs: Array<{ specialty?: string | null }>): string => [...new Set(docs.map(d => d.specialty?.trim()).filter((s): s is string => !!s))].sort().join('\u0000');

/**
 * Specialties, test names, tags, episodes' titles and reminders' words in the interface language, for the pages that list them across documents: as kept (one translation for each text, so
 * every doctor and every document with it says the same), and what is not kept yet is translated in the background and asked for again shortly.
 * Each gives the original back where there is nothing to show. `known` is what the page lists of them (`namesListed`): when a new one appears, while uploads are read or the sample
 * arrives, they are asked for again, since the names were asked for before it was there.
 */
export function useTerms(known = '') {
  const { lang } = useI18n();
  const [names, setNames] = useState<{ specialties: Record<string, string>; tests: Record<string, string>; tags: Record<string, string>; episodes: Record<string, string>; reminders: Record<string, string> }>({ specialties: {}, tests: {}, tags: {}, episodes: {}, reminders: {} });
  const asked = useRef(lang);
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let tries = 0;
    if (asked.current !== lang) setNames({ specialties: {}, tests: {}, tags: {}, episodes: {}, reminders: {} });
    asked.current = lang;
    const load = () => api.documents.terms(lang)
      .then(r => { if (!live) return; setNames({ specialties: r.specialties, tests: r.tests, tags: r.tags ?? {}, episodes: r.episodes ?? {}, reminders: r.reminders ?? {} }); if (r.pending && tries++ < 8) timer = window.setTimeout(load, 3000); })
      .catch(() => undefined);
    void load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [lang, known]);
  return useMemo(() => ({
    specialty: (text: string): string => startsWithCapital(names.specialties[text] ?? text, screensIn(lang)),
    test: (text: string): string => names.tests[text] ?? text,
    tag: (text: string): string => names.tags[text] ?? text,
    episode: (text: string): string => names.episodes[text] ?? text,
    reminder: (text: string): string => names.reminders[text] ?? text,
  }), [names]);
}


/**
 * The tags, episode titles and test names of a shared page in the reader's language (`GET /api/share/:link/terms`), asked again while the model is still translating them. The owner's own words are
 * kept as they wrote them wherever there is nothing to show; the tags the app made are the interface's own and are not here.
 */
export function useSharedTerms(shareId: string | undefined, enabled: boolean) {
  const { lang } = useI18n();
  const [names, setNames] = useState<{ specialties: Record<string, string>; tags: Record<string, string>; episodes: Record<string, string>; tests: Record<string, string>; overview: Record<string, string> }>({ specialties: {}, tags: {}, episodes: {}, tests: {}, overview: {} });
  useEffect(() => {
    setNames({ specialties: {}, tags: {}, episodes: {}, tests: {}, overview: {} });
    if (!shareId || !enabled) return;
    let live = true;
    let timer: number | undefined;
    let tries = 0;
    const load = () => api.publicShare.terms(shareId, lang)
      .then(r => { if (!live) return; setNames({ specialties: r.specialties ?? {}, tags: r.tags, episodes: r.episodes, tests: r.tests ?? {}, overview: r.overview ?? {} }); if (r.pending && tries++ < 8) timer = window.setTimeout(load, 3000); })
      .catch(() => undefined);
    void load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [shareId, lang, enabled]);
  return useMemo(() => ({
    specialty: (text: string): string => startsWithCapital(names.specialties[text] ?? text, screensIn(lang)),
    tag: (text: string): string => names.tags[text] ?? text,
    episode: (text: string): string => names.episodes[text] ?? text,
    /** A test's name in the reader's language (T-64); the units stay as printed. */
    test: (text: string): string => names.tests[text] ?? text,
    /** What the patient wrote for the reader, as kept in the reader's language when the link was prepared (T-65). */
    overview: names.overview,
  }), [names, lang]);
}
