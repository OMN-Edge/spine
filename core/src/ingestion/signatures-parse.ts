// What can be said about a PDF's stamps and digital signatures without running anything: the shapes, the picking and the parsing.
// The device reads stamps with PDF.js and digital signatures with signatures-cms.ts (web/src/core/native/signatures.ts); these are what both sides share.

/**
 * `pdfimages` writes every image on a page, not only the ones chosen, so a page declaring more pixels than
 * this is not unpacked (a file built to fill the disk or memory). A scan of a page is about 8 million.
 */
export const MAX_PAGE_IMAGE_PIXELS = 120_000_000;


/** One embedded image, as `pdfimages -list` reports it. */
export interface PdfImage {
  page: number;
  /** Its position among the images of its page, which is how `pdfimages` numbers the files it writes. */
  index: number;
  type: string;
  width: number;
  height: number;
  /** As printed ("37.7K"): with the size, it tells one picture from another without reading it. */
  size: string;
}

/**
 * First guesses, like the OCR thresholds, tuned by looking at what is sent. A stamp is wider than tall
 * (1.4 to 2.5 in the reports seen), where a QR code or a round seal is square and a logo is a long strip.
 * There is no ceiling on size: a stamp can be a large scan (1580 x 878 was one).
 */
export const STAMP_ASPECT_MIN = 1.2;
export const STAMP_ASPECT_MAX = 4.0;
export const STAMP_MIN_WIDTH = 100;
export const STAMP_MIN_HEIGHT = 40;
/** At most this many pictures go to the model for one document. */
export const MAX_STAMPS_PER_DOCUMENT = 4;
/** What is sent is reduced to this on its longer side: a stamp is read at far less than a scan's resolution. */
export const STAMP_MAX_SIDE = 1000;

/** Parses `pdfimages -list`. Rows it does not understand are skipped. */
export function parseImageList(output: string): PdfImage[] {
  const perPage = new Map<number, number>();
  const rows: PdfImage[] = [];
  for (const line of output.split('\n').slice(2)) {
    const t = line.trim().split(/\s+/);
    // page num type width height color comp bpc enc interp objectId objectGen x-ppi y-ppi size ratio
    if (t.length < 15 || !/^\d+$/.test(t[0])) continue;
    const page = Number(t[0]);
    const index = perPage.get(page) ?? 0;
    perPage.set(page, index + 1);
    rows.push({ page, index, type: t[2], width: Number(t[3]), height: Number(t[4]), size: t[14] });
  }
  return rows;
}

const signature = (image: PdfImage) => `${image.width}x${image.height}:${image.size}`;

/**
 * The pictures on a document's last page that may be a stamp, at most `MAX_STAMPS_PER_DOCUMENT`. Left out:
 * masks (a picture's transparency, not a picture), anything square or a long strip, anything small, and
 * anything that appears on more than one page of the file: that is a letterhead, not a signature.
 */
export function pickStampCandidates(all: PdfImage[], lastPage: number): PdfImage[] {
  const pagesWith = new Map<string, Set<number>>();
  for (const image of all) {
    const pages = pagesWith.get(signature(image)) ?? new Set<number>();
    pages.add(image.page);
    pagesWith.set(signature(image), pages);
  }
  return all
    .filter(image => image.page === lastPage && image.type === 'image')
    .filter(image => image.width >= STAMP_MIN_WIDTH && image.height >= STAMP_MIN_HEIGHT)
    .filter(image => {
      const aspect = image.width / image.height;
      return aspect >= STAMP_ASPECT_MIN && aspect <= STAMP_ASPECT_MAX;
    })
    .filter(image => (pagesWith.get(signature(image))?.size ?? 0) < 2)
    .sort((a, b) => b.width * b.height - a.width * a.height || a.index - b.index)
    .slice(0, MAX_STAMPS_PER_DOCUMENT);
}

export interface StampDoctor {
  name: string;
  specialty: string | null;
  code: string | null;
}

/**
 * Digital signatures: a signature field in the PDF whose certificate names the signer. Nothing is sent
 * anywhere (poppler's `pdfsig` reads it locally), so unlike a stamp this does not depend on the image switch.
 *
 * Only a person counts: a certificate with a given name and a surname (a qualified personal signature).
 * A company seal has a common name and no given name, and the certificate's serial number is an
 * identifier of the person, not a professional code, so it is not kept. A signature that does not
 * validate is ignored.
 */
export interface DigitalSigner {
  name: string;
  signedAt: string | null;
  /** The certificates in the file chain up to a trust anchor the operator named, in date at the signing time, none was revoked by then, and nothing was added to the file after it was signed. Undefined: not checked. */
  verified?: boolean;
  /**
   * What the revocation lists inside the signature say about the certificates in the chain, at the time of signing: `revoked` (one was
   * revoked before it signed: the signer is then not verified), `good` (every link is covered by a signed list issued after the signing
   * that does not name it, or names it later), `unknown` (some link has no usable list in the file: nothing is looked up elsewhere).
   * Undefined: not checked (a reading by poppler's `pdfsig`, or a signer whose certificates do not chain to an anchor).
   */
  revocation?: 'good' | 'revoked' | 'unknown';
}

/** Parses `pdfsig` output: one block per signature, introduced by "Signature #n:". */
export function parseSigners(output: string): DigitalSigner[] {
  const out: DigitalSigner[] = [];
  for (const block of output.split(/^Signature #\d+:/m).slice(1)) {
    const field = (label: string) => block.match(new RegExp(`^\\s*- ${label}:\\s*(.+)$`, 'm'))?.[1].trim() ?? null;
    if (/invalid/i.test(field('Signature Validation') ?? '')) continue;
    const dn = field('Signer full Distinguished Name') ?? '';
    const part = (key: string) => dn.match(new RegExp(`(?:^|,)${key}=([^,]+)`))?.[1].trim();
    const given = part('givenName'), surname = part('SN');
    if (!given || !surname) continue;
    const time = field('Signing Time');
    const parsed = time ? new Date(`${time} UTC`) : null;
    out.push({ name: `${given} ${surname}`, signedAt: parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : null });
  }
  // The same person signing twice is one signer.
  return out.filter((signer, i) => out.findIndex(o => o.name === signer.name) === i);
}
