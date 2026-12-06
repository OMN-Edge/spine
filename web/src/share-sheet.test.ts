import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { makeShareSheet, sheetLanguage, type SheetInput } from './share-sheet';
import { paperFonts } from './pdf-style';

/** The PDF sheet for a share link: the link as text and as a code, and what the reader needs to know (the owner's request). */
const font = readFileSync(new URL('../public/fonts/Inter-Regular.ttf', import.meta.url));
const bold = readFileSync(new URL('../public/fonts/Inter-SemiBold.ttf', import.meta.url));
const URL_WITH_KEY = 'https://spine.example/share/3f2a9c1e-7b4d-4e0a-9d51-0c8a6e2b7f14#k=Zm9yX2FfdGVzdF9vbmx5X25vdF9hX3JlYWxfa2V5X2F0X2FsbF9mb3JfdGhlX3NoZWV0';
const input = (over: Partial<SheetInput> = {}): SheetInput => ({ url: URL_WITH_KEY, language: 'en', expiresAt: '2026-11-24T10:00:00.000Z', needsApproval: false, ...over });
const textOf = async (pdf: Uint8Array) => {
  const loaded = await getDocument({ data: new Uint8Array(pdf) }).promise;
  const page = await loaded.getPage(1);
  return { pages: loaded.numPages, text: (await page.getTextContent()).items.map(i => ('str' in i ? i.str : '')).join(' ').replace(/\s+/g, ' ') };
};

describe('the share sheet', () => {
  it('is set in the app’s own type (Inter, Literata for titles), a whole file a weight, with Romanian’s ș and ț', async () => {
    const asked: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) => { asked.push(String(url)); return new Response(readFileSync(new URL(`../public/fonts/${String(url).split('/').pop()}`, import.meta.url))); }) as typeof fetch;
    try {
      const fonts = await paperFonts();
      expect(asked.map(u => u.split('/').pop()).sort()).toEqual(['Inter-Regular.ttf', 'Inter-SemiBold.ttf', 'Literata-Medium.ttf']);
      const pdf = await makeShareSheet(input({ language: 'ro', by: 'Ștefania Țăranu' }), fonts);
      expect((await textOf(pdf)).text).toContain('Ștefania Țăranu');
    } finally { globalThis.fetch = real; }
  });

  it('is one page with who shared, when it ends, the link in full and a code to scan', async () => {
    const pdf = await makeShareSheet(input({ by: 'Ana Exemplu', note: 'For a new endocrinologist' }), { regular: font, bold });
    expect(Buffer.from(pdf).subarray(0, 4).toString('latin1')).toBe('%PDF');
    const { pages, text } = await textOf(pdf);
    expect(pages).toBe(1);
    for (const shown of ['Ana Exemplu shared medical records with you', 'Open until 24 Nov 2026', 'For a new endocrinologist', 'Open the records', 'On paper? Scan with a phone.', 'Shared securely via Spine']) expect(text).toContain(shown);
    // The whole address is on the page, wrapped across lines.
    expect(text.replace(/\s/g, '')).toContain(URL_WITH_KEY);
  });

  it('opens the whole link, key included, when its button, its code or its address is clicked, in every language', async () => {
    for (const language of ['en', 'ro', 'fr', 'it', 'es', 'de'] as const) {
      const pdf = await makeShareSheet(input({ language, by: 'Ana Exemplu', opens: { documents: 12, years: '2019–2026' } }), { regular: font, bold });
      const loaded = await getDocument({ data: new Uint8Array(pdf) }).promise;
      expect(loaded.numPages).toBe(1);
      const links = (await (await loaded.getPage(1)).getAnnotations()).filter(a => a.subtype === 'Link');
      expect(links.length).toBeGreaterThanOrEqual(3);
      for (const a of links) expect(a.unsafeUrl ?? a.url).toBe(URL_WITH_KEY);
    }
  });

  it('is in the language of the link, with its accents', async () => {
    const { text } = await textOf(await makeShareSheet(input({ language: 'ro' }), { regular: font, bold }));
    expect(text).toContain('Documente medicale partajate cu tine');
    expect(text).toContain('Deschis până la 24.11.2026');
    const german = (await textOf(await makeShareSheet(input({ language: 'de' }), { regular: font, bold }))).text;
    expect(german).toContain('Mit Ihnen geteilte Krankenunterlagen');
  });

  it('says the owner approves each browser where the link needs approval, and that anyone with the link can read it where it does not', async () => {
    expect((await textOf(await makeShareSheet(input({ needsApproval: true, url: 'https://spine.example/share/abc' }), { regular: font, bold }))).text).toContain('approves each browser');
    expect((await textOf(await makeShareSheet(input(), { regular: font, bold }))).text).toContain('Anyone who has this link or code can read the records');
  });

  it('says what it opens and that the records cannot be changed, and no longer asks to type the link (T-69)', async () => {
    const { text } = await textOf(await makeShareSheet(input({ opens: { documents: 9, years: '2025' } }), { regular: font, bold }));
    expect(text).toContain('Documents 9 · 2025');
    expect(text).toContain('You can read the records; you cannot change them.');
    expect(text).not.toContain('type the link');
    expect(text).not.toContain('ask for nothing to be changed');
  });

  it('leaves out the name and the note where the owner left them out', async () => {
    const { text } = await textOf(await makeShareSheet(input(), { regular: font, bold }));
    expect(text).toContain('Medical records shared with you');
    expect(text).not.toContain('shared medical records with you');
  });

  it('is written in the link’s language, else the owner’s, else English', () => {
    expect(sheetLanguage('de', 'ro')).toBe('de');
    expect(sheetLanguage(null, 'fr')).toBe('fr');
    expect(sheetLanguage('it', 'ro')).toBe('it'); // the reader's pages are written in Italian and Spanish too (T-64)
    expect(sheetLanguage('pl', 'es')).toBe('es');
    expect(sheetLanguage('pl', 'pl')).toBe('en');
    expect(sheetLanguage(undefined, undefined)).toBe('en');
  });

  it('writes the name as it was typed, even one with a sign that a text replacement reads as an instruction', async () => {
    const { text } = await textOf(await makeShareSheet(input({ by: "Ana $& O'Exemplu" }), { regular: font, bold }));
    expect(text).toContain("Ana $& O'Exemplu shared medical records with you");
  });

  it('is written in Italian for an Italian link', async () => {
    const { text } = await textOf(await makeShareSheet(input({ language: 'it', by: 'Ana Exemplu' }), { regular: font, bold }));
    expect(text).toContain('Ana Exemplu ha condiviso documenti medici con Lei');
    expect(text).not.toContain('Medical records shared with you');
  });

  it('carries Spine’s mark and name at its head, set with Literata where it is given', async () => {
    const display = readFileSync(new URL('../public/fonts/Literata-Medium.ttf', import.meta.url));
    const pdf = await makeShareSheet(input(), { regular: font, bold, display });
    expect((await textOf(pdf)).text.startsWith('Spine Medical records shared with you')).toBe(true);
  });
});
