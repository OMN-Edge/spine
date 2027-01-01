import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { INTERFACE_LANGUAGES, READER_LANGUAGES } from '../languages.js';

/**
 * The web app's interface strings are English literals passed to t(), tn(), tx() or msg(). Each of the
 * dictionaries (ro, fr, de) must have all of them and nothing else, with the same {placeholders}, so a string
 * added to a screen cannot reach a reader in English by accident, and a dictionary entry cannot go stale.
 * This reads the web source as text: there is no web test runner. `tr` is TrendChart's name for t, which its loops use.
 * The chat's parts are chat-kit's (its own package, installed from its release): their few words are said through `words()`, which Spine gives its t(), so they are Spine's strings too; they are read from the installed package's built files.
 */
const WEB = resolve(__dirname, '../../../web/src');
const KIT = resolve(__dirname, '../../../node_modules/@omn-edge/chat-kit/dist');
const kitSources = () => readdirSync(KIT).filter(name => name.endsWith('.js')).map(name => join(KIT, name));
const LANGUAGES = ['ro', 'fr', 'de'] as const;

const STR = String.raw`(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|\`((?:[^\`\\$]|\\.)*)\`)`;
const SINGLE = new RegExp(String.raw`(?<![\w.])(?:t|tx|tr|msg)\(\s*${STR}`, 'g');
const KIT_WORDS = new RegExp(String.raw`(?<![\w.])words\(\s*${STR}`, 'g');
const PLURAL = new RegExp(String.raw`(?<![\w.])tn\(\s*[^,()]*(?:\([^()]*\))?[^,()]*,\s*${STR}\s*,\s*${STR}`, 'g');

const unescape = (s: string) => s.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c));
const first = (...parts: Array<string | undefined>) => unescape(parts.find(p => p !== undefined) ?? '');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name) && !path.endsWith(join('i18n', 'index.tsx')) ? [path] : [];
  });
}

function used(files = [...sources(WEB), ...kitSources()], withHelp = true): { singles: Set<string>; plurals: Set<string> } {
  const singles = new Set<string>(['Document', 'Unknown date']);
  const plurals = new Set<string>();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(file.startsWith(KIT) ? KIT_WORDS : SINGLE)) singles.add(first(m[1], m[2], m[3]));
    for (const m of text.matchAll(PLURAL)) plurals.add(`${first(m[1], m[2], m[3])}|${first(m[4], m[5], m[6])}`);
  }
  // The display names in titles.ts are looked up by key at run time, so their values are the strings.
  const titles = readFileSync(join(WEB, 'titles.ts'), 'utf8');
  for (const block of titles.matchAll(/(?:FIELD_NAMES|DOC_TYPE_NAMES)[^=]*=\s*\{([\s\S]*?)\n\};/g)) {
    for (const m of block[1].matchAll(/:\s*'((?:[^'\\]|\\.)*)'/g)) singles.add(unescape(m[1]));
  }
  if (!withHelp) return { singles, plurals };
  // The answers about Spine (core's help.ts) are shown with t() of each question and paragraph, so those are strings too; ids are not.
  const help = readFileSync(resolve(__dirname, '../help.ts'), 'utf8');
  const topics = /HELP_TOPICS[^=]*=\s*\[([\s\S]*?)\n\];/.exec(help)?.[1] ?? '';
  for (const m of topics.matchAll(/(\bid:\s*)?'((?:[^'\\]|\\.)*)'/g)) if (!m[1]) singles.add(unescape(m[2]));
  return { singles, plurals };
}

const placeholders = (s: string) => [...s.matchAll(/\{\w+\}/g)].map(m => m[0]).sort();
const dictionary = (lang: string): Record<string, string> => JSON.parse(readFileSync(join(WEB, 'i18n', `${lang}.json`), 'utf8'));

/**
 * The pages a share's reader meets: the share and the emergency card at `/share/<id>`, and every file of the app they import. Their strings
 * are written in the reader's languages too (Italian and Spanish beyond the four), in `it.json` and `es.json`, which hold those strings
 * and nothing else (T-64).
 */
function readerFiles(): string[] {
  const seen = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    // The chat's parts a reader's page draws are chat-kit's.
    if (/from\s+['"]@omn-edge\/chat-kit['"]/.test(readFileSync(file, 'utf8'))) for (const kit of kitSources()) seen.add(kit);
    for (const m of readFileSync(file, 'utf8').matchAll(/(?:import|export)[^'"]*?from\s+['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
      const base = resolve(dirname(file), m[1] ?? m[2]!);
      const found = [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find(c => existsSync(c) && statSync(c).isFile());
      if (found && !found.includes(join('src', 'i18n'))) walk(found);
    }
  };
  walk(join(WEB, 'pages', 'ShareRouter.tsx'));
  return [...seen];
}

describe('the reader\'s pages in the reader\'s languages', () => {
  const files = readerFiles();
  const { singles, plurals } = used(files, false);
  const all = used();

  it('follows the pages a reader meets', () => {
    for (const page of ['PublicShareView.tsx', 'CardView.tsx', 'SharedChat.tsx', 'ShareOverview.tsx']) expect(files.some(f => f.endsWith(page))).toBe(true);
    expect(files.some(f => f.endsWith('ShareLinks.tsx'))).toBe(false);
  });

  for (const lang of READER_LANGUAGES.filter(l => !(INTERFACE_LANGUAGES as readonly string[]).includes(l))) {
    describe(lang, () => {
      const dict = dictionary(lang);
      it('has every string those pages use', () => {
        expect([...singles, ...plurals].filter(k => !(k in dict) || dict[k]!.trim() === '')).toEqual([]);
      });
      it('has no other string', () => {
        expect(Object.keys(dict).filter(k => !singles.has(k) && !plurals.has(k))).toEqual([]);
      });
      it('keeps the placeholders, and gives a plural its two forms', () => {
        expect(Object.entries(dict).filter(([key, value]) => {
          const english = plurals.has(key) ? key.split('|') : [key];
          const forms = plurals.has(key) ? value.split('|') : [value];
          const wanted = new Set(english.flatMap(placeholders));
          return forms.some(f => placeholders(f).some(p => !wanted.has(p))) || (plurals.has(key) && forms.length !== 2);
        }).map(([k]) => k)).toEqual([]);
      });
      it('is a part of what the four interface languages hold', () => {
        expect([...singles, ...plurals].filter(k => !all.singles.has(k) && !all.plurals.has(k))).toEqual([]);
      });
    });
  }
});

describe('web interface translations', () => {
  const { singles, plurals } = used();

  it('finds the strings it is meant to check', () => {
    expect(singles.size).toBeGreaterThan(300);
    expect(singles).toContain('How is my data kept private?');
    expect(plurals.size).toBeGreaterThan(10);
  });

  for (const lang of LANGUAGES) {
    describe(lang, () => {
      const dict = dictionary(lang);

      it('has every string the screens use', () => {
        const missing = [...singles, ...plurals].filter(k => !(k in dict) || dict[k].trim() === '');
        expect(missing).toEqual([]);
      });

      it('has no string no screen uses', () => {
        const stale = Object.keys(dict).filter(k => !singles.has(k) && !plurals.has(k));
        expect(stale).toEqual([]);
      });

      it('keeps the placeholders of each string', () => {
        const wrong = Object.entries(dict).filter(([key, value]) => {
          const forms = key.includes('|') && plurals.has(key) ? value.split('|') : [value];
          const english = key.includes('|') && plurals.has(key) ? key.split('|') : [key];
          // Every form uses the placeholders of the English it stands for (a form may drop {n}: "one" can say "a").
          const wanted = new Set(english.flatMap(placeholders));
          return forms.some(form => placeholders(form).some(p => !wanted.has(p)))
            || [...wanted].filter(p => p !== '{n}').some(p => !forms.every(f => f.includes(p)) && !english.some(e => !e.includes(p)));
        });
        expect(wrong.map(([k]) => k)).toEqual([]);
      });

      it('gives a plural the forms its language uses', () => {
        const forms = lang === 'ro' ? 3 : 2;
        const wrong = [...plurals].filter(k => (dict[k] ?? '').split('|').length !== forms);
        expect(wrong).toEqual([]);
      });
    });
  }
});

/**
 * The Romanian screens speak to the reader as "tu", everywhere: warm, and one register on a page (T-24). A string that slips back into "dumneavoastră", "vă" or a formal verb
 * ("alegeți", "puteți") fails here, and the word for what a person keeps is "documente", not "înregistrări", which reads as recordings or registrations.
 */
describe('the Romanian interface', () => {
  const ro = JSON.parse(readFileSync(join(WEB, 'i18n/ro.json'), 'utf8')) as Record<string, string>;
  const FORMAL = /(?<![\p{L}-])(dumneavoastră|dvs|vă|Vă|vostru|voastră|puteți|aveți|sunteți|alegeți|încercați|apăsați|introduceți|deschideți)(?![\p{L}])|-vă(?![\p{L}])|(?<![\p{L}])v-\p{L}/u;

  it('addresses the reader as "tu" and never as "dumneavoastră"', () => {
    // The button to withdraw carries the words the law gives it (OUG 34/2014 art. 11^1, docs/billing.md), which are formal.
    const LAW = { 'Withdraw from contract here': 'Retrageți-vă din contract aici' };
    expect(ro).toMatchObject(LAW);
    expect(Object.entries(ro).filter(([key, value]) => !(key in LAW) && FORMAL.test(value)).map(([key]) => key)).toEqual([]);
  });

  it('calls what a person keeps "documente", never "înregistrările"', () => {
    expect(Object.entries(ro).filter(([, value]) => /înregistrări/i.test(value)).map(([key]) => key)).toEqual([]);
  });
});
