import { PDFDocument, rgb, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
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

interface Words { title: string; titleOf: string; made: string; none: string; count: string; page: string; pages: string; summary: string; machine: string; untitled: string; skipped: string; withSummaries: string; at: string; kinds: Record<string, string> }

const WORDS: Record<SheetLanguage, Words> = {
  en: { title: 'Medical documents', titleOf: 'Medical documents of {name}, {from} – {to}', made: 'Made {date} with Spine. The documents that follow are the originals.', none: 'No documents.', count: '{n} documents, {pages} pages', page: 'page', pages: 'pages', summary: 'Summary', machine: 'Machine translation by Spine. The original document is authoritative; this is not a certified translation.', untitled: 'Untitled document', skipped: 'original not included' , withSummaries: ', with a translated summary of each', at: 'p. {n}', kinds: { lab_result: 'Lab result', discharge_note: 'Discharge letter', vaccination: 'Vaccination', imaging: 'Imaging', prescription: 'Prescription', consultation_note: 'Consultation', other: 'Other' } },
  ro: { title: 'Documente medicale', titleOf: 'Documentele medicale ale lui {name}, {from} – {to}', made: 'Făcut la {date} cu Spine. Documentele care urmează sunt originalele.', none: 'Niciun document.', count: '{n} documente, {pages} pagini', page: 'pagină', pages: 'pagini', summary: 'Rezumat', machine: 'Traducere automată de Spine. Documentul original este cel care contează; aceasta nu este o traducere autorizată.', untitled: 'Document fără titlu', skipped: 'originalul nu este inclus' , withSummaries: ', cu un rezumat tradus al fiecăruia', at: 'p. {n}', kinds: { lab_result: 'Analize', discharge_note: 'Scrisoare medicală', vaccination: 'Vaccinare', imaging: 'Imagistică', prescription: 'Rețetă', consultation_note: 'Consultație', other: 'Altele' } },
  fr: { title: 'Documents médicaux', titleOf: 'Documents médicaux de {name}, {from} – {to}', made: 'Établi le {date} avec Spine. Les documents qui suivent sont les originaux.', none: 'Aucun document.', count: '{n} documents, {pages} pages', page: 'page', pages: 'pages', summary: 'Résumé', machine: 'Traduction automatique par Spine. Le document original fait foi ; ce n’est pas une traduction certifiée.', untitled: 'Document sans titre', skipped: 'original non inclus' , withSummaries: ', avec un résumé traduit de chacun', at: 'p. {n}', kinds: { lab_result: 'Analyses', discharge_note: 'Compte rendu de sortie', vaccination: 'Vaccination', imaging: 'Imagerie', prescription: 'Ordonnance', consultation_note: 'Consultation', other: 'Autre' } },
  it: { title: 'Documenti medici', titleOf: 'Documenti medici di {name}, {from} – {to}', made: 'Preparato il {date} con Spine. I documenti che seguono sono gli originali.', none: 'Nessun documento.', count: '{n} documenti, {pages} pagine', page: 'pagina', pages: 'pagine', summary: 'Riepilogo', machine: 'Traduzione automatica di Spine. Fa fede il documento originale; questa non è una traduzione certificata.', untitled: 'Documento senza titolo', skipped: 'originale non incluso' , withSummaries: ', con un riepilogo tradotto di ciascuno', at: 'p. {n}', kinds: { lab_result: 'Esami di laboratorio', discharge_note: 'Lettera di dimissione', vaccination: 'Vaccinazione', imaging: 'Diagnostica per immagini', prescription: 'Prescrizione', consultation_note: 'Visita', other: 'Altro' } },
  es: { title: 'Documentos médicos', titleOf: 'Documentos médicos de {name}, {from} – {to}', made: 'Preparado el {date} con Spine. Los documentos que siguen son los originales.', none: 'Ningún documento.', count: '{n} documentos, {pages} páginas', page: 'página', pages: 'páginas', summary: 'Resumen', machine: 'Traducción automática de Spine. Prevalece el documento original; esta no es una traducción jurada.', untitled: 'Documento sin título', skipped: 'original no incluido' , withSummaries: ', con un resumen traducido de cada uno', at: 'p. {n}', kinds: { lab_result: 'Análisis', discharge_note: 'Informe de alta', vaccination: 'Vacunación', imaging: 'Imagen', prescription: 'Receta', consultation_note: 'Consulta', other: 'Otro' } },
  de: { title: 'Medizinische Unterlagen', titleOf: 'Medizinische Unterlagen von {name}, {from} – {to}', made: 'Erstellt am {date} mit Spine. Die folgenden Dokumente sind die Originale.', none: 'Keine Dokumente.', count: '{n} Dokumente, {pages} Seiten', page: 'Seite', pages: 'Seiten', summary: 'Zusammenfassung', machine: 'Maschinelle Übersetzung durch Spine. Maßgeblich ist das Originaldokument; dies ist keine beglaubigte Übersetzung.', untitled: 'Dokument ohne Titel', skipped: 'Original nicht enthalten' , withSummaries: ', mit einer übersetzten Zusammenfassung von jedem', at: 'S. {n}', kinds: { lab_result: 'Laborbefund', discharge_note: 'Entlassungsbrief', vaccination: 'Impfung', imaging: 'Bildgebung', prescription: 'Rezept', consultation_note: 'Konsultation', other: 'Sonstiges' } },
};

const A4: [number, number] = [595.28, 841.89];
const M = 56;
const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? ''));
const LOCALE: Record<SheetLanguage, string> = { en: 'en-GB', ro: 'ro-RO', fr: 'fr-FR', de: 'de-DE', it: 'it-IT', es: 'es-ES' };
const day = (iso: string, language: SheetLanguage) => new Intl.DateTimeFormat(LOCALE[language], language === 'en' ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' } : { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));

/** The documents in date order, the oldest first as a file is read; those with no date last. */
export const byDate = <T extends { doc_date: string | null }>(docs: T[]): T[] => [...docs].sort((a, b) => (a.doc_date ?? '9999').localeCompare(b.doc_date ?? '9999'));

export async function makeClaimPdf(input: { name?: string | null; language: SheetLanguage; documents: ClaimDocument[]; now?: Date }, fonts: { regular: ArrayBuffer | Uint8Array }): Promise<Uint8Array> {
  const w = WORDS[input.language];
  const docs = byDate(input.documents);
  const out = await PDFDocument.create();
  out.registerFontkit(fontkit);
  const face = await out.embedFont(fonts.regular, { subset: true });
  const ink = rgb(0.11, 0.1, 0.09), muted = rgb(0.47, 0.44, 0.42);
  const width = A4[0] - 2 * M;
  // The cover: the title, how many documents and pages, and one line for each document ending with the page of this file it starts on, its summary
  // under it where the owner asked for one (T-69). Laid out once to count its own pages, so the page numbers are right, then drawn.
  const dates = docs.map(d => d.doc_date).filter((d): d is string => !!d);
  const from = dates[0], to = dates.at(-1);
  const heading = input.name && from && to ? fill(w.titleOf, { name: input.name, from: day(from, input.language), to: day(to, input.language) }) : input.name ? `${w.title}: ${input.name}` : w.title;
  const summaries = docs.some(d => d.summary);
  const cover = (draw: boolean, coverPages: number): number => {
    let pages = 1;
    let page: PDFPage | null = draw ? out.addPage(A4) : null;
    let y = A4[1] - M;
    const write = (text: string, size: number, color = ink, gap = 4, indent = 0) => {
      for (const line of wrap(text, face, size, width - indent)) {
        if (y < M + 30) { pages++; page = draw ? out.addPage(A4) : null; y = A4[1] - M; }
        y -= size * 1.3;
        if (line && page) page.drawText(line, { x: M + indent, y, size, font: face, color });
      }
      y -= gap;
    };
    write(heading, 20, ink, 8);
    write(fill(w.made, { date: day((input.now ?? new Date()).toISOString(), input.language) }), 10, muted, 4);
    write(docs.length === 0 ? w.none : fill(w.count, { n: docs.length, pages: docs.reduce((n, d) => n + d.pages, 0) }) + (summaries ? w.withSummaries : ''), 11, muted, summaries ? 4 : 14);
    if (summaries) write(w.machine, 9, muted, 14);
    let at = coverPages + 1;
    docs.forEach((d, i) => {
      const pagesText = `${d.pages} ${d.pages === 1 ? w.page : w.pages}`;
      const title = d.title?.trim() ? listTitle(d.title.trim(), LOCALE[input.language]) : w.untitled;
      const kind = d.doc_type ? w.kinds[d.doc_type] ?? w.kinds.other : null;
      const line = [`${i + 1}.`, d.doc_date ? day(d.doc_date, input.language) : '—', title, d.provider, kind, pagesText, d.pdf ? fill(w.at, { n: at }) : `(${w.skipped})`].filter(Boolean).join(' · ');
      write(line, 10.5, ink, d.summary ? 1 : 3);
      if (d.summary) write(d.summary, 9.5, muted, 6, 14);
      if (d.pdf) at += d.pages;
    });
    return pages;
  };
  cover(true, cover(false, 1));

  // Each document's own pages, in the same order.
  for (const d of docs) {
    if (!d.pdf) continue;
    const source = await PDFDocument.load(d.pdf, { ignoreEncryption: true });
    for (const copied of await out.copyPages(source, source.getPageIndices())) out.addPage(copied);
  }
  return out.save();
}
