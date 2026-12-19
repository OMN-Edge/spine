/**
 * A doctor's entry in their college's public register: what a practice gives when it opens, and the one lookup Spine makes of it.
 *
 * Opening a practice asks for the register a doctor is in and their number there (docs/doctors.md). For a dentist the college's own
 * public search answers a number with a name, a college and a status (CMSR, https://cmsr.ro/membri2/), and Spine asks it once: a match
 * on an active entry under the name the doctor gave opens the practice; anything else waits for a person on the operator's side. The
 * physicians' register (CMR) forbids automated lookups in its terms and sits behind a captcha, so it is never asked: a physician gives
 * the address the QR code on their certificate opens, kept as given and looked at by a person. Nothing here says a doctor is who they
 * claim: the profile shows the number "as stated by the doctor" with a link to the register, and the review is Spine's filter, not a
 * promise.
 */

export type RegisterBody = 'cmsr' | 'cmr' | 'other';
export const REGISTER_BODIES: readonly RegisterBody[] = ['cmsr', 'cmr', 'other'];

/** What the dentists' register said of a number: one entry, or none. */
export interface RegisterEntry {
  /** The name as the register prints it: the surname, then the given names. */
  name: string;
  number: string;
  college: string;
  status: string;
  specialty: string;
}

/** The address the physicians' register shows a certificate at; a QR code on a CMR certificate opens one of these. */
export const CMR_HOST = 'regmed.cmr.ro';
/** The dentists' register's public search. */
export const CMSR_SEARCH = 'https://cmsr.ro/membri2/';
const CMSR_RESULT = 'https://cmsr.ro/membri2/result.php';

/** A CMSR number is eight digits (the "Cod RU" on the certificate). */
export const CMSR_NUMBER = /^\d{8}$/;

/** The address a profile links to for a doctor to be looked up by anyone: the register's own page, never a copy of what it said. */
export function registerLink(body: RegisterBody, number: string, given: string | null): string | null {
  if (body === 'cmsr') return CMSR_SEARCH;
  if (body === 'cmr') return given && isCmrAddress(given) ? given : `https://${CMR_HOST}/registrul-medicilor`;
  return null;
}

/** Whether an address is one of the physicians' register's own: https, its host, and nothing else (no user, no port). */
export function isCmrAddress(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === CMR_HOST && !url.username && !url.password && !url.port && value.length <= 500;
  } catch { return false; }
}

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/\s+/g, ' ').trim();
const text = (html: string) => decode(html.replace(/<[^>]*>/g, ' '));

/**
 * Reads the dentists' register's answer to a search by number. Its page gives each entry as a card of paragraphs: "#1 <strong>SURNAME</strong>
 * GIVEN", "Nr Registru: <b>…</b> | Colegiu: <b>…</b>", "Status: <b>…</b>" and "Grad … | Specialitate: <b>…</b> | Competenta …". Only an
 * answer with exactly one entry for exactly this number is an entry; anything else (none, several, a page that changed) is null, and the
 * practice waits for a person.
 */
export function readCmsrResult(html: string, number: string): RegisterEntry | null {
  const cards = html.split(/<div class="card[^"]*">/).slice(1);
  if (cards.length !== 1) return null;
  const paragraphs = [...cards[0].matchAll(/<p>([\s\S]*?)<\/p>/g)].map(m => m[1]);
  const field = (label: string) => {
    for (const p of paragraphs) {
      const m = p.match(new RegExp(`${label}:\\s*<b>([\\s\\S]*?)</b>`, 'i'));
      if (m) return text(m[1]);
    }
    return '';
  };
  const nameLine = paragraphs.find(p => /<strong>/.test(p));
  if (!nameLine) return null;
  const name = text(nameLine.replace(/^\s*#\d+\s*/, ''));
  const found = field('Nr Registru');
  if (found !== number || !name) return null;
  return { name, number: found, college: field('Colegiu'), status: field('Status'), specialty: field('Specialitate') };
}

/** Folds a name for comparing: no accents, no case, no punctuation, the words in any order. */
export function foldName(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
}

/** Whether the name a doctor gave is the register's: every word they gave is in the register's name, and the register's surname is among them. */
export function sameName(given: string, registered: string): boolean {
  const mine = foldName(given).split(' ').filter(Boolean);
  const theirs = new Set(foldName(registered).split(' '));
  // The register prints the surname first.
  const surname = foldName(registered.trim().split(/\s+/)[0] ?? '').split(' ')[0];
  return mine.length >= 2 && !!surname && mine.includes(surname) && mine.every(w => theirs.has(w));
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Asks the dentists' register for one number, once, with a short wait. A failure is null: the practice then waits for a person. */
export async function lookUpCmsr(number: string, fetcher: Fetcher = fetch): Promise<RegisterEntry | null> {
  if (!CMSR_NUMBER.test(number)) return null;
  const res = await fetcher(`${CMSR_RESULT}?nume=&prenume=&colegiu=&cod_ru=${number}`, {
    headers: { 'user-agent': 'spine-register-check', accept: 'text/html' }, signal: AbortSignal.timeout(10_000), redirect: 'error',
  });
  if (!res.ok) return null;
  const html = (await res.text()).slice(0, 200_000);
  return readCmsrResult(html, number);
}
