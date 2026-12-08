import { useEffect, useLayoutEffect, useState } from 'react';
import type { TranslatedDocument } from '../api';
import { LANGUAGES, useI18n } from './index';

/**
 * A language's name for a person. Given the interface language, it is named in that language ("aus dem Rumänischen" reads "Rumänisch", not "Română"), as a sentence needs;
 * without it, by its own name where the interface knows it (a list of languages to choose from), else the code.
 */
export const languageName = (code: string | null | undefined, inLanguage?: string): string => {
  if (code && inLanguage) {
    try { const name = new Intl.DisplayNames([inLanguage], { type: 'language' }).of(code); if (name && name !== code) return name; } catch { /* the name below */ }
  }
  return LANGUAGES.find(l => l.code === code)?.name ?? (code ? code.toUpperCase() : '');
};

/** A country's name in the interface language, from its ISO code ("RO" is "Romania"); null when there is none. */
export const countryName = (code: string | null | undefined, lang: string): string | null => {
  if (!code) return null;
  try { return new Intl.DisplayNames([lang], { type: 'region' }).of(code) ?? code; } catch { return code; }
};

// How many pages are looking for or making a translation now. The page's root says so (`data-translating`), as it says whether
// everything is saved: what is on screen is still to change, in up to two steps, and the app check waits for it before it presses
// something there, as a person sees the page settle.
let busy = 0;
const markBusy = (step: number) => { busy += step; document.documentElement.dataset.translating = busy > 0 ? 'yes' : 'no'; };

/**
 * A document in the reader's language, in two steps: the title, summary, notes and specialties first (`head`, one short
 * model call), then the fields and results (`full`). `translation` is null until it is ready (or when none applies);
 * what to show meanwhile is the original, so the page is never empty and never waits.
 *
 * `status: same` means the document is already in the reader's language, and `off` that translating is switched
 * off on this server, and `unavailable` that it could not be translated a moment ago: none changes anything on screen, so `active` is false for them.
 */
export function useTranslation(
  key: string | null,
  load: (lang: string, part: 'head' | 'full') => Promise<TranslatedDocument>,
  /** What is already kept, if anything, without making one: given, the page shows that it is waiting only when there is nothing kept. */
  kept?: (lang: string) => Promise<TranslatedDocument | null>,
) {
  const { lang } = useI18n();
  const [translation, setTranslation] = useState<TranslatedDocument | null>(null);
  const [state, setState] = useState<'idle' | 'working' | 'failed' | 'partial'>('idle');
  const [showOriginal, setShowOriginal] = useState(false);
  // Which key and language the kept translation has been looked for: until then `ready` is false, so a page opening a document
  // can wait that moment and draw it in the reader's language at once, instead of the original replaced a moment later.
  const [checked, setChecked] = useState<string | null>(null);
  const ready = !kept || !key || checked === `${lang}|${key}`;

  useEffect(() => {
    setShowOriginal(false);
    // With a kept translation to look for, what is on screen stays until that answers (a fraction of a second): cleared at once, the
    // original showed between the two whenever the key changed under a page already drawn, and moved everything under it.
    if (!key || !kept) setTranslation(null);
    if (!key) { setState('idle'); return; }
    let live = true;
    // The short parts first, so the page is in the reader's language after one quick call; the fields and results
    // replace them when the rest is ready. A failure of the second leaves the first on screen.
    const make = () => {
      setState('working');
      let delivered = false;
      load(lang, 'head')
        .then(result => { if (live) { delivered = true; setTranslation(current => (current?.part === 'full' ? current : result)); } })
        .catch(() => {});
      load(lang, 'full')
        .then(result => { if (live) { setTranslation(result); setState('idle'); } })
        .catch(() => { if (live) setState(delivered ? 'partial' : 'failed'); });
    };
    if (!kept) { make(); return () => { live = false; }; }
    setState('idle');
    const looked = () => setChecked(`${lang}|${key}`);
    kept(lang)
      .then(found => { if (!live) return; looked(); setTranslation(found); if (!found) make(); })
      .catch(() => { if (live) { looked(); setTranslation(null); make(); } });
    return () => { live = false; };
    // `load` is a new function each render; what identifies the request is the document and the language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, lang]);

  // Before the paint, so nothing that reads the page sees it settled between the key changing and the work starting.
  const pending = !ready || state === 'working';
  useLayoutEffect(() => { if (!pending) return; markBusy(1); return () => markBusy(-1); }, [pending]);

  const active = !!translation && translation.status !== 'same' && translation.status !== 'off' && translation.status !== 'unavailable';
  return {
    translation,
    /** The translation is what to show now. */
    showing: active && !showOriginal,
    /** A translation exists to show or hide. */
    active,
    translating: state === 'working',
    /** The kept translation has been looked for (or there is no such thing to look for): what is drawn now is what to draw. */
    ready,
    failed: state === 'failed',
    /** The title and summary were translated but the fields and results could not be. */
    partial: state === 'partial',
    showOriginal,
    setShowOriginal,
  };
}
