import { PDFDocument, type PDFPage } from 'pdf-lib';
import { A4, PAPER, drawBrand, drawVertebra, embedFaces, footPages, type PaperFonts } from './pdf-style';
import { wrap, type SheetLanguage } from './share-sheet';
import { listTitle } from './titles';

/**
 * The documents of a chosen set as one PDF, for an insurer's claim portal or a doctor who wants files and not a link: a cover page that lists every document (date, provider, type, pages),
 * each line ending with the page of the file it starts on, then each document's own pages in date order (the pages the owner set aside are not in it); where the owner
 * asked, a summary in the reader's language under its document's line on the cover, marked as a machine translation (T-69: a page each held three lines). It is made on the device from the originals; nothing is sent anywhere, and no model is asked here (a summary is translated by the same route as on the page, only if asked).
 */
export interface ClaimDocument {
  title: string | null;
  doc_date: string | null;
  provider: string | null;
  doc_type: string | null;
  /** How many pages it has in the file (the visible ones). */
  pages: number;
  /** Its own pages as a PDF, or null where the original is not a PDF and cannot be included. */
  pdf: Uint8Array | null;
  /** A summary in the reader's language, under the document's line on the cover; null for none. */
  summary?: string | null;
}

interface Words { colDate: string; colDoc: string; colPage: string; title: string; titleOf: string; made: string; none: string; count: string; page: string; pages: string; summary: string; machine: string; untitled: string; skipped: string; withSummaries: string; at: string; kinds: Record<string, string> }

const WORDS: Record<SheetLanguage, Words> = {
  en: { colDate: 'Date', colDoc: 'Document', colPage: 'Page', title: 'Medical documents', titleOf: 'Medical documents of {name}, {from} – {to}', made: 'Made {date} with Spine. The documents that follow are the originals.', none: 'No documents.', count: '{n} documents, {pages} pages', page: 'page', pages: 'pages', summary: 'Summary', machine: 'Machine translation by Spine. The original document is authoritative; this is not a certified translation.', untitled: 'Untitled document', skipped: 'original not included' , withSummaries: ', with a translated summary of each', at: 'p. {n}', kinds: { lab_result: 'Lab result', discharge_note: 'Discharge letter', vaccination: 'Vaccination', imaging: 'Imaging', prescription: 'Prescription', consultation_note: 'Consultation', other: 'Other' } },
  ro: { colDate: 'Data', colDoc: 'Document', colPage: 'Pagina', title: 'Documente medicale', titleOf: 'Documentele medicale ale lui {name}, {from} – {to}', made: 'Făcut la {date} cu Spine. Documentele care urmează sunt originalele.', none: 'Niciun document.', count: '{n} documente, {pages} pagini', page: 'pagină', pages: 'pagini', summary: 'Rezumat', machine: 'Traducere automată de Spine. Documentul original este cel care contează; aceasta nu este o traducere autorizată.', untitled: 'Document fără titlu', skipped: 'originalul nu este inclus' , withSummaries: ', cu un rezumat tradus al fiecăruia', at: 'p. {n}', kinds: { lab_result: 'Analize', discharge_note: 'Scrisoare medicală', vaccination: 'Vaccinare', imaging: 'Imagistică', prescription: 'Rețetă', consultation_note: 'Consultație', other: 'Altele' } },
  fr: { colDate: 'Date', colDoc: 'Document', colPage: 'Page', title: 'Documents médicaux', titleOf: 'Documents médicaux de {name}, {from} – {to}', made: 'Établi le {date} avec Spine. Les documents qui suivent sont les originaux.', none: 'Aucun document.', count: '{n} documents, {pages} pages', page: 'page', pages: 'pages', summary: 'Résumé', machine: 'Traduction automatique par Spine. Le document original fait foi ; ce n’est pas une traduction certifiée.', untitled: 'Document sans titre', skipped: 'original non inclus' , withSummaries: ', avec un résumé traduit de chacun', at: 'p. {n}', kinds: { lab_result: 'Analyses', discharge_note: 'Compte rendu de sortie', vaccination: 'Vaccination', imaging: 'Imagerie', prescription: 'Ordonnance', consultation_note: 'Consultation', other: 'Autre' } },
  it: { colDate: 'Data', colDoc: 'Documento', colPage: 'Pagina', title: 'Documenti medici', titleOf: 'Documenti medici di {name}, {from} – {to}', made: 'Preparato il {date} con Spine. I documenti che seguono sono gli originali.', none: 'Nessun documento.', count: '{n} documenti, {pages} pagine', page: 'pagina', pages: 'pagine', summary: 'Riepilogo', machine: 'Traduzione automatica di Spine. Fa fede il documento originale; questa non è una traduzione certificata.', untitled: 'Documento senza titolo', skipped: 'originale non incluso' , withSummaries: ', con un riepilogo tradotto di ciascuno', at: 'p. {n}', kinds: { lab_result: 'Esami di laboratorio', discharge_note: 'Lettera di dimissione', vaccination: 'Vaccinazione', imaging: 'Diagnostica per immagini', prescription: 'Prescrizione', consultation_note: 'Visita', other: 'Altro' } },
  es: { colDate: 'Fecha', colDoc: 'Documento', colPage: 'Página', title: 'Documentos médicos', titleOf: 'Documentos médicos de {name}, {from} – {to}', made: 'Preparado el {date} con Spine. Los documentos que siguen son los originales.', none: 'Ningún documento.', count: '{n} documentos, {pages} páginas', page: 'página', pages: 'páginas', summary: 'Resumen', machine: 'Traducción automática de Spine. Prevalece el documento original; esta no es una traducción jurada.', untitled: 'Documento sin título', skipped: 'original no incluido' , withSummaries: ', con un resumen traducido de cada uno', at: 'p. {n}', kinds: { lab_result: 'Análisis', discharge_note: 'Informe de alta', vaccination: 'Vacunación', imaging: 'Imagen', prescription: 'Receta', consultation_note: 'Consulta', other: 'Otro' } },
  de: { colDate: 'Datum', colDoc: 'Dokument', colPage: 'Seite', title: 'Medizinische Unterlagen', titleOf: 'Medizinische Unterlagen von {name}, {from} – {to}', made: 'Erstellt am {date} mit Spine. Die folgenden Dokumente sind die Originale.', none: 'Keine Dokumente.', count: '{n} Dokumente, {pages} Seiten', page: 'Seite', pages: 'Seiten', summary: 'Zusammenfassung', machine: 'Maschinelle Übersetzung durch Spine. Maßgeblich ist das Originaldokument; dies ist keine beglaubigte Übersetzung.', untitled: 'Dokument ohne Titel', skipped: 'Original nicht enthalten' , withSummaries: ', mit einer übersetzten Zusammenfassung von jedem', at: 'S. {n}', kinds: { lab_result: 'Laborbefund', discharge_note: 'Entlassungsbrief', vaccination: 'Impfung', imaging: 'Bildgebung', prescription: 'Rezept', consultation_note: 'Konsultation', other: 'Sonstiges' } },
};

const M = 56;
const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? ''));
const LOCALE: Record<SheetLanguage, string> = { en: 'en-GB', ro: 'ro-RO', fr: 'fr-FR', de: 'de-DE', it: 'it-IT', es: 'es-ES' };
const day = (iso: string, language: SheetLanguage) => new Intl.DateTimeFormat(LOCALE[language], language === 'en' ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' } : { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));

/** The documents in date order, the oldest first as a file is read; those with no date last. */
export const byDate = <T extends { doc_date: string | null }>(docs: T[]): T[] => [...docs].sort((a, b) => (a.doc_date ?? '9999').localeCompare(b.doc_date ?? '9999'));

export async function makeClaimPdf(input: { name?: string | null; language: SheetLanguage; documents: ClaimDocument[]; now?: Date }, fonts: PaperFonts): Promise<Uint8Array> {
  const w = WORDS[input.language];
  // The pages a document has in this file are its PDF's own: the pages its owner hid are not in it, though its range still counts them.
  const sources = new Map<ClaimDocument, PDFDocument>();
  const docs: ClaimDocument[] = [];
  for (const d of byDate(input.documents)) {
    const source = d.pdf ? await PDFDocument.load(d.pdf, { ignoreEncryption: true }) : null;
    const counted = source ? { ...d, pages: source.getPageCount() } : d;
    if (source) sources.set(counted, source);
    docs.push(counted);
  }
  const out = await PDFDocument.create();
  const faces = await embedFaces(out, fonts);
  const { face, bold, display } = faces;
  out.setProducer('Spine');
  const { ink, muted, pine, rule } = PAPER;
  const width = A4[0] - 2 * M;
  // The cover: Spine's head, the title, how many documents and pages, then a table with a row for each document (its date, its title with its place,
  // kind and pages under it, and the page of this file it starts on), its summary under it where the owner asked for one (T-69). Laid out once to
  // count its own pages, so the page numbers are right, then drawn.
  const dates = docs.map(d => d.doc_date).filter((d): d is string => !!d);
  const from = dates[0], to = dates.at(-1);
  const heading = input.name && from && to ? fill(w.titleOf, { name: input.name, from: day(from, input.language), to: day(to, input.language) }) : input.name ? `${w.title}: ${input.name}` : w.title;
  out.setTitle(heading);
  const summaries = docs.some(d => d.summary);
  const col = { rail: M, n: M + 14, date: M + 36, doc: M + 116, page: M + width };
  const docWidth = col.page - 56 - col.doc;
  const cover = (draw: boolean, coverPages: number): number => {
    let pages = 1;
    let page: PDFPage | null = draw ? out.addPage(A4) : null;
    let y = A4[1] - M;
    const bottom = M + 40;
    const newPage = () => { pages++; page = draw ? out.addPage(A4) : null; y = A4[1] - M; head(); };
    const text = (t: string, x: number, size: number, font = face, color = ink) => { if (page && t) page.drawText(t, { x, y, size, font, color }); };
    const write = (t: string, size: number, color = ink, gap = 4, font = face) => {
      for (const line of wrap(t, font, size, width)) { y -= size * 1.3; if (y < bottom) newPage(); text(line, M, size, font, color); }
      y -= gap;
    };
    // The table's head, again at the top of each page it runs onto.
    const head = () => {
      y -= 14;
      text(w.colDate, col.date, 8, bold, pine);
      text(w.colDoc, col.doc, 8, bold, pine);
      if (page) page.drawText(w.colPage, { x: col.page - bold.widthOfTextAtSize(w.colPage, 8), y, size: 8, font: bold, color: pine });
      y -= 6;
      if (page) page.drawLine({ start: { x: M, y }, end: { x: M + width, y }, thickness: 0.75, color: pine });
    };
    if (page) drawBrand(page, faces, M, y, 20);
    y -= 32;
    if (page) page.drawLine({ start: { x: M, y }, end: { x: M + width, y }, thickness: 1, color: pine });
    y -= 10;
    // Whose documents as the title, and the period under it in its own line, so a long title never breaks inside a date.
    const whose = input.name ? fill(w.titleOf.replace(/,\s*\{from\}.*$/, ''), { name: input.name }) : w.title;
    write(whose, 22, ink, 2, display);
    if (from && to) write(from === to ? day(from, input.language) : `${day(from, input.language)} – ${day(to, input.language)}`, 13, muted, 6);
    else y -= 4;
    // What the reader must know of the file, together on the stone tint: what it holds, that its pages are the originals, and that a summary is a
    // machine's translation.
    const notes: Array<[string, number, typeof ink]> = [
      [docs.length === 0 ? w.none : fill(w.count, { n: docs.length, pages: docs.reduce((n, d) => n + d.pages, 0) }) + (summaries ? w.withSummaries : ''), 10.5, ink],
      [fill(w.made, { date: day((input.now ?? new Date()).toISOString(), input.language) }), 9.5, muted],
      ...(summaries ? [[w.machine, 9, muted] as [string, number, typeof ink]] : []),
    ];
    const noteLines = notes.map(([t, size, color]) => ({ lines: wrap(t, face, size, width - 28), size, color }));
    const panel = noteLines.reduce((h, n) => h + n.lines.length * n.size * 1.35 + 3, 0) + 18;
    y -= 6;
    if (page) page.drawRectangle({ x: M, y: y - panel, width, height: panel, color: PAPER.tint });
    y -= 9;
    for (const n of noteLines) { for (const line of n.lines) { y -= n.size * 1.35; text(line, M + 14, n.size, face, n.color); } y -= 3; }
    y -= 9 + 10;
    if (docs.length === 0) return pages;
    head();
    let at = coverPages + 1;
    docs.forEach((d, i) => {
      const title = d.title?.trim() ? listTitle(d.title.trim(), LOCALE[input.language]) : w.untitled;
      const kind = d.doc_type ? w.kinds[d.doc_type] ?? w.kinds.other : null;
      const under = [d.provider, kind, `${d.pages} ${d.pages === 1 ? w.page : w.pages}`].filter(Boolean).join(' · ');
      const titleLines = wrap(title, face, 10.5, docWidth);
      const underLines = wrap(under, face, 9, docWidth);
      const summaryLines = d.summary ? wrap(d.summary, face, 9, docWidth) : [];
      const height = 8 + titleLines.length * 13.5 + underLines.length * 11.5 + (summaryLines.length ? 4 + summaryLines.length * 11.5 : 0) + 6;
      if (y - height < bottom) newPage();
      y -= 8 + 10.5;
      // The contents as the file's spine: a vertebra beside each document's number, as the public pages' rail marks their sections.
      // Centred on the digits beside it (10 pt figures stand about 7.3 pt tall over the baseline).
      if (page) drawVertebra(page, col.rail, y + 3.65 + 2.1, 4.2, PAPER.pine);
      text(`${i + 1}`, col.n, 10, face, muted);
      text(d.doc_date ? day(d.doc_date, input.language) : '—', col.date, 10, face, ink);
      const where = d.pdf ? fill(w.at, { n: at }) : `(${w.skipped})`;
      if (page) page.drawText(where, { x: col.page - face.widthOfTextAtSize(where, 10), y, size: 10, font: face, color: d.pdf ? ink : muted });
      titleLines.forEach((line, k) => { if (k) y -= 13.5; text(line, col.doc, 10.5, face, ink); });
      for (const line of underLines) { y -= 11.5; text(line, col.doc, 9, face, muted); }
      if (summaryLines.length) { y -= 4; for (const line of summaryLines) { y -= 11.5; text(line, col.doc, 9, face, muted); } }
      y -= 6;
      if (page) page.drawLine({ start: { x: M, y }, end: { x: M + width, y }, thickness: 0.5, color: rule });
      if (d.pdf) at += d.pages;
    });
    return pages;
  };
  const coverPages = cover(true, cover(false, 1));

  // Each document's own pages, in the same order, as they are.
  for (const d of docs) {
    const source = sources.get(d);
    if (!source) continue;
    for (const copied of await out.copyPages(source, source.getPageIndices())) out.addPage(copied);
  }
  // "Page N of N" on every page, which insurers ask for, with whose papers they are; below each original, never on it.
  footPages(out, faces, input.language, { left: input.name ?? null, own: i => i < coverPages });
  return out.save();
}
