/**
 * What an assistant is told of the open screen so it can direct a person as someone beside them would ("press the green „New link”, at the top"):
 * the screen's headings and controls in reading order, each with its own words and where it is. Measured against the page's whole text and its
 * markup: this named the real control in every answer, was the shortest, and was right about a phone's menu.
 *
 * Only the app's own words are ever said: a control's words are told when they are one of the app's strings in the reader's language (or a
 * pattern of one, "Show documents (2)"), and otherwise the control is told by its kind alone ("a link", "a button", or a kind the app names for
 * its records' links), so a record's title, a person's name or a value never leaves this way. The chat's own panel is not part of the screen.
 *
 * The same words find a control again on the screen, for "Show me" (`findControl`, `showControl`). No framework: plain DOM.
 */
export interface AppWords { strings: Set<string>; patterns: RegExp[] }

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The screens' strings in the language they are written in: English from the dictionary's keys, another language from its values. */
export function appWords(dictionary: Record<string, string>, english: boolean): AppWords {
  const all = english ? Object.keys(dictionary) : Object.values(dictionary);
  const strings = new Set<string>();
  const patterns: RegExp[] = [];
  for (const s of all) {
    // A plural keeps its forms joined by "|"; each form is a string of its own.
    for (const form of s.split('|')) {
      if (form.length > 80) continue;
      if (/\{\w+\}/.test(form)) patterns.push(new RegExp(`^${escape(form).replace(/\\\{\w+\\\}/g, '[^]{1,20}')}$`, 'u'));
      else strings.add(form);
    }
  }
  return { strings, patterns };
}

/** What the page shows of one element, read from it once: the rules below work on this alone, so they are the same in a test. */
export interface Seen<E = HTMLElement> {
  el: E; tag: string; label: string | null; text: string; placeholder: string | null; title: string | null; href: string | null;
  className: string; type: string | null; inBar: boolean; top: number;
}

/**
 * What an app tells the reading about its own screens. `records`: links to one of its records, told by their kind alone ("a document card"), never by
 * their words. `isMain`: the screen's main button, said as such. `erases`: a control that deletes, said as such and shown only to a question about
 * deleting. `selector`: which elements may be controls. The defaults read the classes `chat-main` and `chat-erases`.
 */
export interface ScreenRules { records?: Array<[RegExp, string]>; isMain?: (e: Seen<unknown>) => boolean; erases?: (e: Seen<unknown>) => boolean; selector?: string }

export const SELECTOR = 'header a, header button, nav a, nav button, main h1, main h2, main a, main button, main input:not([type=hidden]), main select, main textarea, main summary, body > div > button[aria-label]';
const DEFAULT_RULES: Required<ScreenRules> = { records: [], isMain: e => /\bchat-main\b/.test(e.className), erases: e => /\bchat-erases\b/.test(e.className), selector: SELECTOR };
const visible = (e: Element): e is HTMLElement => e instanceof HTMLElement && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';

/** The page's elements that may be controls, as they are now; the chat's own panel is not part of the screen. */
function seenOnPage(root: ParentNode, selector: string): Seen[] {
  return [...root.querySelectorAll(selector)].filter(visible).filter(e => !e.closest('[role=complementary]')).map(e => ({
    el: e, tag: e.tagName.toLowerCase(), label: e.getAttribute('aria-label'), text: e.innerText ?? '', placeholder: e.getAttribute('placeholder'), title: e.getAttribute('title'),
    href: e.getAttribute('href'), className: typeof e.className === 'string' ? e.className : '', type: e.getAttribute('type'), inBar: !!e.closest('header, nav'), top: e.getBoundingClientRect().top + scrollY,
  }));
}

/** A control's own words: its label, else the first line of what it shows, without a count or an arrow beside them. */
function wordsOf(e: Seen<unknown>): string {
  const raw = e.label || e.text.split('\n').map(l => l.trim()).find(Boolean) || e.placeholder || e.title || '';
  return raw.replace(/[▾▸›»→↗✓⋯…]+/g, '').replace(/\s+\d+$/, '').replace(/\s+/g, ' ').trim();
}

const known = (words: string, app: AppWords) => !!words && (app.strings.has(words) || app.patterns.some(p => p.test(words)));

/** `erases`: drawn as a control that deletes (the app's red ones), told to the assistant as such and shown by "Show me" only when the question was about deleting. */
export interface ScreenControl<E = HTMLElement> { el: E; kind: string; words: string | null; where: string; main: boolean; erases: boolean }

/** The rules: which elements are told, as what, and with which words (the app's own, or none). */
export function controlsFrom<E>(seen: Array<Seen<E>>, app: AppWords, screenHeight: number, rules: ScreenRules = {}): Array<ScreenControl<E>> {
  const records = rules.records ?? DEFAULT_RULES.records, isMain = rules.isMain ?? DEFAULT_RULES.isMain, isErasing = rules.erases ?? DEFAULT_RULES.erases;
  const out: Array<ScreenControl<E>> = [];
  const told = new Set<string>();
  for (const e of seen) {
    const where = e.inBar ? 'top bar' : e.top < screenHeight ? 'first screen' : `screen ${Math.floor(e.top / screenHeight) + 1}, further down`;
    const main = isMain(e);
    const erases = isErasing(e);
    const record = records.find(([re]) => e.tag === 'a' && re.test(e.href ?? ''));
    const kind = /^h[12]$/.test(e.tag) ? 'heading' : record ? record[1] : e.tag === 'a' ? 'link' : e.tag === 'button' || e.tag === 'summary' ? 'button' : e.tag === 'select' ? 'list'
      : e.type === 'checkbox' ? 'tick box' : e.type === 'file' ? 'file chooser' : 'field';
    // A field is told by its label, never by what is typed in it (its value is not read at all).
    const words = record ? '' : wordsOf(e);
    const said = words && known(words, app) ? words : null;
    if (kind === 'heading' && !said) continue;
    const key = `${kind}|${said ?? ''}|${where}`;
    if (told.has(key)) continue;
    told.add(key);
    out.push({ el: e.el, kind, words: said, where, main, erases });
    if (out.length >= 60) break;
  }
  return out;
}

/** The screen's headings and controls, top to bottom, as the person sees them now. */
export function readControls(app: AppWords, rules: ScreenRules = {}, root: ParentNode = document): ScreenControl[] {
  return controlsFrom(seenOnPage(root, rules.selector ?? SELECTOR), app, innerHeight, rules);
}

/** The controls as the assistant reads them: one a line. */
export function describeControls(controls: Array<ScreenControl<unknown>>): string {
  return controls.map(c => `${c.kind}${c.words ? ` "${c.words}"` : ''}${c.main ? ', the main button' : ''}${c.erases ? ', erases (red)' : ''} (${c.where})`).join('\n').slice(0, 3000);
}

/** The control on the screen now that has these words, for "Show me"; null when none is in view of the page. */
export function findControl(words: string, app: AppWords, rules: ScreenRules = {}): HTMLElement | null {
  return pickControl(readControls(app, rules), words)?.el ?? null;
}

/** Whether a question is about deleting or removing something, in the screens' languages: only then is a control that erases worth showing. */
export const asksToErase = (question: string): boolean => /(delet|remov|erase|șter|ster[gs]|elimin|supprim|effac|lösch|losch|entfern|borr|cancell|annull)/iu.test(question);

/** Of the controls an answer quotes, those to offer "Show me" for: on the screen now, and one that erases only when the question was about deleting. */
export function controlsToShow<E>(controls: Array<ScreenControl<E>>, quoted: string[], question: string): string[] {
  return quoted.filter(words => { const c = pickControl(controls, words); return !!c && (!c.erases || asksToErase(question)); });
}

/** Of the controls with these words, the one to show: something to press before a heading of the same words, the main button before the rest. */
export function pickControl<E>(controls: Array<ScreenControl<E>>, words: string): ScreenControl<E> | null {
  const want = words.replace(/\s+/g, ' ').trim().toLowerCase();
  const same = controls.filter(c => c.words?.toLowerCase() === want);
  const rank = (c: ScreenControl<E>) => (c.kind === 'heading' ? 2 : c.main ? 0 : 1);
  return same.sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** The words an answer quotes („…”, “…”, "…", « … »), in order, once each: the controls it names. */
export function quotedWords(answer: string): string[] {
  const found = [...answer.matchAll(/[„“"«]\s?([^„“”"«»\n]{2,60}?)\s?[”"»“]/gu)].map(m => m[1].trim());
  return [...new Set(found)];
}

/** Brings a control into view and marks it for a few seconds, as a highlighter would (style.css's `ck-show-me`, in `--ck-highlight`). */
export function showControl(el: HTMLElement, mark = 'ck-show-me'): void {
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove(mark);
  void el.offsetWidth; // so the mark starts again when shown twice
  el.classList.add(mark);
  window.setTimeout(() => el.classList.remove(mark), 4500);
}
