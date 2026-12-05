import { PDFDocument, PDFName, PDFString, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { A4, PAPER, drawBrand, drawVertebra, embedFaces, paperFonts, type PaperFonts } from './pdf-style';
import QRCode from 'qrcode';
import { isReaderLanguage, type ReaderLanguage } from 'spine-core/languages';

/**
 * A sheet for a share link (the owner's request): one A4 page with a button that opens the link where the PDF is read on a screen, a code to scan where it is printed, who shared, why, until
 * when and what the reader can and cannot do, and the address in full last, for the owner to print or send. It is made on the device from the link the owner just made, in the language of the link (the doctor's) where it has one, else the owner's; nothing is sent anywhere. The
 * address carries the key after `#`, so the sheet is as private as the link is: whoever holds it can open the records, and it says so.
 */
/** The languages a sheet is written in: those of the reader's pages (T-64). */
export type SheetLanguage = ReaderLanguage;

interface Words { title: string; titleBy: string; open: string; scan: string; address: string; until: string; readOnly: string; approval: string; anyone: string; footer: string; docs: string }

const WORDS: Record<SheetLanguage, Words> = {
  en: { title: 'Medical records shared with you', titleBy: '{name} shared medical records with you', open: 'Open the records', scan: 'On paper? Scan with a phone.', address: 'If the button does not open, copy this address into a browser:', until: 'Open until {date}', readOnly: 'You can read the records; you cannot change them. Opening it is recorded for the person who shared it: the time, the country and which document you open.', approval: 'The person who shared it approves each browser first: ask for access on the page, and read them the code you are shown.', anyone: 'Anyone who has this link or code can read the records until it ends. Keep the sheet as private as the records.', footer: 'Shared securely via Spine', docs: 'Documents' },
  ro: { title: 'Documente medicale partajate cu tine', titleBy: '{name} a partajat documente medicale cu tine', open: 'Deschide documentele', scan: 'Pe hârtie? Scanează cu telefonul.', address: 'Dacă butonul nu se deschide, copiază această adresă în browser:', until: 'Deschis până la {date}', readOnly: 'Le poți citi, dar nu poți schimba nimic. Deschiderea este înregistrată pentru persoana care le-a partajat: ora, țara și documentul pe care îl deschizi.', approval: 'Persoana care le-a partajat aprobă mai întâi fiecare browser: cere acces pe pagină și citește-i codul care ți se arată.', anyone: 'Oricine are acest link sau cod poate citi documentele până la expirare. Păstrează foaia la fel de privată ca documentele.', footer: 'Partajat în siguranță prin Spine', docs: 'Documente' },
  fr: { title: 'Dossier médical partagé avec vous', titleBy: '{name} a partagé un dossier médical avec vous', open: 'Ouvrir le dossier', scan: 'Sur papier ? Scannez le code.', address: 'Si le bouton ne s’ouvre pas, copiez cette adresse dans un navigateur :', until: 'Ouvert jusqu’au {date}', readOnly: 'Vous pouvez le lire, sans rien pouvoir modifier. L’ouverture est enregistrée pour la personne qui l’a partagé : l’heure, le pays et le document que vous ouvrez.', approval: 'La personne qui l’a partagé approuve d’abord chaque navigateur : demandez l’accès sur la page et lisez-lui le code affiché.', anyone: 'Toute personne qui a ce lien ou ce code peut lire le dossier jusqu’à son expiration. Gardez cette feuille aussi privée que le dossier.', footer: 'Partagé en toute sécurité via Spine', docs: 'Documents' },
  it: { title: 'Documenti medici condivisi con Lei', titleBy: '{name} ha condiviso documenti medici con Lei', open: 'Apri i documenti', scan: 'Su carta? Scansioni con un telefono.', address: 'Se il pulsante non si apre, copi questo indirizzo in un browser:', until: 'Aperto fino al {date}', readOnly: 'Può leggerli, senza poter modificare nulla. L’apertura viene registrata per la persona che li ha condivisi: l’ora, il paese e quale documento apre.', approval: 'La persona che li ha condivisi approva prima ogni browser: chieda l’accesso sulla pagina e le legga il codice che vede.', anyone: 'Chiunque abbia questo link o questo codice può leggere i documenti fino alla scadenza. Tenga questo foglio riservato quanto i documenti.', footer: 'Condiviso in modo sicuro con Spine', docs: 'Documenti' },
  es: { title: 'Documentos médicos compartidos con usted', titleBy: '{name} ha compartido documentos médicos con usted', open: 'Abrir los documentos', scan: '¿En papel? Escanee con un teléfono.', address: 'Si el botón no se abre, copie esta dirección en un navegador:', until: 'Abierto hasta el {date}', readOnly: 'Puede leerlos, sin poder cambiar nada. La apertura queda registrada para la persona que los compartió: la hora, el país y qué documento abre.', approval: 'La persona que los compartió aprueba antes cada navegador: pida acceso en la página y léale el código que vea.', anyone: 'Cualquiera que tenga este enlace o este código puede leer los documentos hasta que caduque. Guarde esta hoja con la misma reserva que los documentos.', footer: 'Compartido de forma segura con Spine', docs: 'Documentos' },
  de: { title: 'Mit Ihnen geteilte Krankenunterlagen', titleBy: '{name} hat Krankenunterlagen mit Ihnen geteilt', open: 'Unterlagen öffnen', scan: 'Auf Papier? Mit dem Handy scannen.', address: 'Wenn sich die Schaltfläche nicht öffnet, kopieren Sie diese Adresse in einen Browser:', until: 'Offen bis {date}', readOnly: 'Sie können die Unterlagen lesen, aber nichts ändern. Das Öffnen wird für die Person festgehalten, die sie geteilt hat: Zeit, Land und welches Dokument Sie öffnen.', approval: 'Die Person, die sie geteilt hat, gibt zuerst jeden Browser frei: Fragen Sie auf der Seite nach Zugang und lesen Sie ihr den angezeigten Code vor.', anyone: 'Jeder, der diesen Link oder Code hat, kann die Unterlagen bis zum Ablauf lesen. Bewahren Sie das Blatt so privat auf wie die Unterlagen.', footer: 'Sicher geteilt über Spine', docs: 'Dokumente' },
};

export interface SheetInput {
  url: string;
  language: SheetLanguage;
  /** When the link ends (ISO). */
  expiresAt: string;
  /** Whose records, if the owner chose to say; and a note for the doctor. */
  by?: string | null;
  note?: string | null;
  /** The owner approves each browser: the address carries no key. */
  needsApproval: boolean;
  /** What it opens: how many documents, and the years they are from (T-69). */
  opens?: { documents: number; years: string | null } | null;
}

const day = (iso: string, language: SheetLanguage) => new Intl.DateTimeFormat({ en: 'en-GB', ro: 'ro-RO', fr: 'fr-FR', de: 'de-DE', it: 'it-IT', es: 'es-ES' }[language], language === 'en' ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso));

/** A line broken into lines that fit a width, at spaces where there are any and anywhere for a long address. */
export function wrap(text: string, face: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    let current = '';
    for (const word of raw.split(/(\s+)/)) {
      for (const piece of face.widthOfTextAtSize(word, size) > width ? word.match(new RegExp(`.{1,${Math.max(8, Math.floor(width / (face.widthOfTextAtSize('0', size) || 6)))}}`, 'g')) ?? [word] : [word]) {
        if (current && face.widthOfTextAtSize((current + piece).trimEnd(), size) > width) { out.push(current.trimEnd()); current = piece.trimStart(); } else current += piece;
      }
    }
    out.push(current.trimEnd());
  }
  return out;
}

/** Makes a part of the page open an address when it is clicked: the whole address, so a key after `#` is never cut where its text wraps. */
function clickable(doc: PDFDocument, page: PDFPage, url: string, x: number, y: number, width: number, height: number) {
  const link = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [x, y, x + width, y + height], Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) } }));
  const all = page.node.Annots();
  if (all) all.push(link); else page.node.set(PDFName.of('Annots'), doc.context.obj([link]));
}

/** A filled rectangle with an 8px corner's look, its bottom-left at (x, y). */
function button(page: PDFPage, x: number, y: number, w: number, h: number) {
  const r = 6;
  page.drawSvgPath(`M${r} 0H${w - r}Q${w} 0 ${w} ${r}V${h - r}Q${w} ${h} ${w - r} ${h}H${r}Q0 ${h} 0 ${h - r}V${r}Q0 0 ${r} 0Z`, { x, y: y + h, color: PAPER.pine });
}

const WHITE = rgb(1, 1, 1);

export async function makeShareSheet(input: SheetInput, fonts: PaperFonts): Promise<Uint8Array> {
  const w = WORDS[input.language];
  const doc = await PDFDocument.create();
  const faces = await embedFaces(doc, fonts);
  const { face, bold, display } = faces;
  doc.setTitle(w.title);
  doc.setProducer('Spine');
  const page = doc.addPage(A4);
  const M = 56;
  const width = A4[0] - 2 * M;
  let y = A4[1] - M;
  const write = (text: string, size: number, font: PDFFont, color = PAPER.ink, gap = 6, x = M, room = width) => {
    for (const line of wrap(text, font, size, room)) {
      y -= size * 1.3;
      if (line) page.drawText(line, { x, y, size, font, color });
    }
    y -= gap;
  };

  // The head: the mark and the name, as at the top of the app, over a pine rule.
  drawBrand(page, faces, M, y, 20);
  y -= 32;
  page.drawLine({ start: { x: M, y }, end: { x: M + width, y }, thickness: 1, color: PAPER.pine });
  y -= 22;
  write(input.by ? w.titleBy.replace('{name}', () => input.by!) /* a function: a name with $& in it is written as it is */ : w.title, 24, display, PAPER.ink, 6);
  if (input.note) write(input.note, 12, face, PAPER.muted, 0);
  y -= 22;

  // The one thing to do, in a pale panel: a button to click where the sheet is on a screen, a code to scan where it is on paper. Both open the link.
  const side = 150;
  const panel = side + 60;
  const top = y;
  const inset = 26;
  const room = width - 3 * inset - side;
  page.drawRectangle({ x: M, y: top - panel, width, height: panel, color: PAPER.tint });
  const left = M + inset;
  const [bw, bh] = [Math.min(room, Math.max(224, bold.widthOfTextAtSize(w.open, 16) + 44)), 50];
  const bottom = top - inset - bh;
  button(page, left, bottom, bw, bh);
  page.drawText(w.open, { x: left + (bw - bold.widthOfTextAtSize(w.open, 16)) / 2, y: bottom + bh / 2 - 5.6, size: 16, font: bold, color: WHITE });
  clickable(doc, page, input.url, left, bottom, bw, bh);
  const facts: Array<[string, string]> = [
    [w.until.replace(/\s*\{date\}.*$/, ''), day(input.expiresAt, input.language)],
    ...(input.opens ? [[w.docs, `${input.opens.documents}${input.opens.years ? ` · ${input.opens.years}` : ''}`] as [string, string]] : []),
  ];
  const labelWidth = Math.max(...facts.map(([l]) => bold.widthOfTextAtSize(l, 9))) + 16;
  facts.forEach(([l, v], i) => {
    const line = bottom - 34 - i * 20;
    page.drawText(l, { x: left, y: line, size: 9, font: bold, color: PAPER.pine });
    page.drawText(v, { x: left + labelWidth, y: line, size: 11, font: face, color: PAPER.ink });
  });
  const qr = await doc.embedPng(await QRCode.toDataURL(input.url, { margin: 2, width: 600, errorCorrectionLevel: 'M' }));
  const [qx, qy] = [M + width - inset - side, top - 16 - side];
  page.drawImage(qr, { x: qx, y: qy, width: side, height: side });
  clickable(doc, page, input.url, qx, qy, side, side);
  // Under the code and no wider than the room there is for it.
  const scan = Math.min(9.5, (9.5 * (side + 2 * inset - 8)) / face.widthOfTextAtSize(w.scan, 9.5));
  page.drawText(w.scan, { x: qx + (side - face.widthOfTextAtSize(w.scan, scan)) / 2, y: qy - 18, size: scan, font: face, color: PAPER.ink });
  y = top - panel - 22;

  // Who can see the records, in the band, as the public pages put "who can see what": dark, with one vertebra of the mark beside it.
  const warning = wrap(input.needsApproval ? w.approval : w.anyone, face, 10.5, width - 52);
  const warn = warning.length * 14 + 26;
  page.drawRectangle({ x: M, y: y - warn, width, height: warn, color: PAPER.band });
  let wy = y - 10;
  // Centred on the first line's small letters (10.5 pt Inter: about 5.6 pt over the baseline).
  drawVertebra(page, M + 16, wy - 14 + 2.8 + 3, 6);
  for (const line of warning) { wy -= 14; page.drawText(line, { x: M + 38, y: wy, size: 10.5, font: face, color: PAPER.bandFg }); }
  y -= warn + 14;
  write(w.readOnly, 10, face, PAPER.muted, 20);

  // The address in full, for a reader whose app opens no links; each of its lines opens the whole of it.
  write(w.address, 9, bold, PAPER.ink, 2);
  for (const line of wrap(input.url, face, 8, width)) {
    y -= 12;
    page.drawText(line, { x: M, y, size: 8, font: face, color: PAPER.pine });
    clickable(doc, page, input.url, M, y - 3, face.widthOfTextAtSize(line, 8), 12);
  }

  // The foot: a rule and who made the sheet.
  page.drawLine({ start: { x: M, y: M + 10 }, end: { x: M + width, y: M + 10 }, thickness: 0.5, color: PAPER.rule });
  page.drawText(w.footer, { x: M, y: M - 6, size: 9, font: face, color: PAPER.muted });
  return doc.save();
}

/** The language a sheet is written in: the link's own where the reader's pages are written in it, else the owner's, else English. */
export function sheetLanguage(link: string | null | undefined, owner: string | null | undefined): SheetLanguage {
  return isReaderLanguage(link) ? link : isReaderLanguage(owner) ? owner : 'en';
}

/** The papers' typefaces (`paperFonts`): Inter for the text, Literata for titles. */
export const sheetFonts = paperFonts;
