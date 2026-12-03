import { NOBODY, type PersonIdentity } from './identity.js';
import { z } from 'zod';
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from './languages.js';

/**
 * The emergency card (FR-EMG, CR-EMG-01): a short card the owner writes of what someone helping them needs to know at once. It is kept
 * with the records (never in a share, not exported) and published as a sealed bundle of its own kind that anyone with its address and key
 * can open without asking. What it says is the owner's own text, entered on purpose; nothing is taken from the documents.
 */
const line = (max: number) => z.string().trim().max(max).default('');
const items = (max: number, count: number) => z.array(z.string().trim().max(max)).max(count).default([]).transform(list => list.filter(item => item.length > 0));

/** Official details a person may keep with their card, and choose one by one to put on it. The labels are the page's; `other` carries its own. */
export const DETAIL_KINDS = ['national_id', 'insurance_number', 'insurer', 'passport', 'donor', 'other'] as const;
export type DetailKind = (typeof DETAIL_KINDS)[number];

export const detailSchema = z.object({
  kind: z.enum(DETAIL_KINDS).default('other'),
  /** For `other`: what the number is. */
  label: line(40),
  value: line(60),
  /** Whether it is on the card others read. **Off unless the owner turns it on**: a number kept here is seen by no one else. */
  on_card: z.boolean().default(false),
});
export type CardDetail = z.infer<typeof detailSchema>;

type CardHeadings = { allergies: string; medicines: string; conditions: string; notes: string };
const headings = ([allergies, medicines, conditions, notes]: readonly [string, string, string, string]): CardHeadings => ({ allergies, medicines, conditions, notes });

/**
 * The words the card's own headings are written in, for every language documents are translated into, so a card's second language can be any
 * of them (T-54). Four words a language, written once here, not asked of a model (the owner's decision). The offline code's first headings are
 * English, as they always were.
 */
const HEADINGS: Record<SupportedLanguage, readonly [string, string, string, string]> = {
  en: ['Allergies', 'Medicines', 'Conditions', 'Notes'],
  ro: ['Alergii', 'Medicamente', 'Afecțiuni', 'Notițe'],
  fr: ['Allergies', 'Médicaments', 'Affections', 'Notes'],
  de: ['Allergien', 'Medikamente', 'Erkrankungen', 'Hinweise'],
  it: ['Allergie', 'Farmaci', 'Patologie', 'Note'],
  es: ['Alergias', 'Medicamentos', 'Enfermedades', 'Notas'],
  pt: ['Alergias', 'Medicamentos', 'Doenças', 'Notas'],
  nl: ['Allergieën', 'Medicijnen', 'Aandoeningen', 'Opmerkingen'],
  pl: ['Alergie', 'Leki', 'Choroby', 'Uwagi'],
  cs: ['Alergie', 'Léky', 'Onemocnění', 'Poznámky'],
  sk: ['Alergie', 'Lieky', 'Ochorenia', 'Poznámky'],
  hu: ['Allergiák', 'Gyógyszerek', 'Betegségek', 'Megjegyzések'],
  bg: ['Алергии', 'Лекарства', 'Заболявания', 'Бележки'],
  el: ['Αλλεργίες', 'Φάρμακα', 'Παθήσεις', 'Σημειώσεις'],
  hr: ['Alergije', 'Lijekovi', 'Bolesti', 'Napomene'],
  sl: ['Alergije', 'Zdravila', 'Bolezni', 'Opombe'],
  sr: ['Алергије', 'Лекови', 'Болести', 'Напомене'],
  bs: ['Alergije', 'Lijekovi', 'Bolesti', 'Napomene'],
  mk: ['Алергии', 'Лекови', 'Болести', 'Белешки'],
  sq: ['Alergji', 'Ilaçe', 'Sëmundje', 'Shënime'],
  uk: ['Алергії', 'Ліки', 'Захворювання', 'Примітки'],
  ru: ['Аллергии', 'Лекарства', 'Заболевания', 'Примечания'],
  tr: ['Alerjiler', 'İlaçlar', 'Hastalıklar', 'Notlar'],
  sv: ['Allergier', 'Läkemedel', 'Sjukdomar', 'Anteckningar'],
  da: ['Allergier', 'Medicin', 'Sygdomme', 'Bemærkninger'],
  nb: ['Allergier', 'Legemidler', 'Sykdommer', 'Merknader'],
  fi: ['Allergiat', 'Lääkkeet', 'Sairaudet', 'Huomautukset'],
  et: ['Allergiad', 'Ravimid', 'Haigused', 'Märkused'],
  lv: ['Alerģijas', 'Zāles', 'Slimības', 'Piezīmes'],
  lt: ['Alergijos', 'Vaistai', 'Ligos', 'Pastabos'],
  ca: ['Al·lèrgies', 'Medicaments', 'Malalties', 'Notes'],
  ar: ['الحساسية', 'الأدوية', 'الحالات المرضية', 'ملاحظات'],
  he: ['אלרגיות', 'תרופות', 'מחלות', 'הערות'],
  fa: ['آلرژی‌ها', 'داروها', 'بیماری‌ها', 'یادداشت‌ها'],
  hi: ['एलर्जी', 'दवाइयाँ', 'बीमारियाँ', 'टिप्पणियाँ'],
  bn: ['অ্যালার্জি', 'ওষুধ', 'রোগ', 'টীকা'],
  ur: ['الرجی', 'ادویات', 'بیماریاں', 'نوٹس'],
  zh: ['过敏', '药物', '疾病', '备注'],
  ja: ['アレルギー', '服用中の薬', '持病', '備考'],
  ko: ['알레르기', '복용 약', '질환', '참고 사항'],
  vi: ['Dị ứng', 'Thuốc', 'Bệnh lý', 'Ghi chú'],
  th: ['การแพ้', 'ยา', 'โรคประจำตัว', 'หมายเหตุ'],
  id: ['Alergi', 'Obat', 'Penyakit', 'Catatan'],
  ms: ['Alahan', 'Ubat', 'Penyakit', 'Catatan'],
  sw: ['Mzio', 'Dawa', 'Magonjwa', 'Maelezo'],
};
export const CARD_LABELS = Object.fromEntries(Object.entries(HEADINGS).map(([code, words]) => [code, headings(words)])) as Record<SupportedLanguage, CardHeadings>;
export type CardLanguage = SupportedLanguage;
export const CARD_LANGUAGES: readonly CardLanguage[] = SUPPORTED_LANGUAGES;

/** A second language written right to left sets its part of the card right to left. */
const RIGHT_TO_LEFT = new Set<string>(['ar', 'he', 'fa', 'ur']);
export const cardDirection = (language: string): 'rtl' | 'ltr' => (RIGHT_TO_LEFT.has(language) ? 'rtl' : 'ltr');

/**
 * The card's second language: what the owner wrote, in another, so a paramedic who does not read the first can read the card. Translated once by the model when the owner asks, shown to the owner
 * to correct, and kept as their words from then on. The headings are fixed (`CARD_LABELS`); the names and the phone numbers are not translated.
 */
export const secondSchema = z.object({
  language: z.enum(SUPPORTED_LANGUAGES),
  allergies: items(120, 20),
  conditions: items(120, 20),
  medications: items(120, 30),
  notes: line(500),
});
export type CardSecond = z.infer<typeof secondSchema>;

export const cardSchema = z.object({
  v: z.literal(1).default(1),
  name: line(120),
  /** A year or a date, as the owner writes it. */
  born: line(10),
  blood_type: line(5),
  allergies: items(120, 20),
  conditions: items(120, 20),
  medications: items(120, 30),
  contacts: z.array(z.object({ name: line(80), relation: line(40), phone: line(40) })).max(5).default([])
    .transform(list => list.filter(c => c.name.length > 0 || c.phone.length > 0)),
  /** Official details: kept with the card, and on it only where `on_card` is set. */
  details: z.array(detailSchema).max(8).default([]).transform(list => list.filter(d => d.value.length > 0)),
  notes: line(500),
  /** The language the owner wrote it in (a code like `ro`), so a reader can be told. */
  language: line(5),
  /** The same in a second language, if the owner made one. */
  second: secondSchema.nullable().default(null),
  /** The day its owner last checked or changed it (YYYY-MM-DD), set on the card that is sent and printed, so a reader can tell how old the lists are (T-55). */
  checked_on: line(10),
});

export type CardContent = z.infer<typeof cardSchema>;

export class CardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CardError';
  }
}

export const EMPTY_CARD: CardContent = { v: 1, name: '', born: '', blood_type: '', allergies: [], conditions: [], medications: [], contacts: [], details: [], notes: '', language: '', second: null, checked_on: '' };

/** The card as stored, from anything a request or an old row held; throws `CardError` in words when it cannot be. */
export function normaliseCard(input: unknown): CardContent {
  const parsed = cardSchema.safeParse(input);
  if (!parsed.success) throw new CardError(`the card is not in the expected form: ${parsed.error.issues[0]?.path.join('.') || 'card'} ${parsed.error.issues[0]?.message ?? ''}`.trim());
  return parsed.data;
}

/** Whether there is anything on it to show. */
export const cardIsEmpty = (c: CardContent): boolean =>
  !c.name && !c.born && !c.blood_type && !c.notes && !c.second && c.allergies.length + c.conditions.length + c.medications.length + c.contacts.length + c.details.length === 0;

/**
 * The card as others read it: the official details the owner turned on, and no others. Everything that leaves the device (the sealed card,
 * the offline code, a printed copy) is made from this, never from the card as stored.
 */
export function publicCard(c: CardContent, identity: PersonIdentity = NOBODY): CardContent {
  return { ...withIdentity(c, identity), details: c.details.filter(d => d.on_card) };
}

/**
 * The card with the name and birth date it does not hold itself taken from the person's profile (identity.ts): what is written on the card stands, and what is left empty is the
 * profile's, so the name is kept in one place. The card as stored keeps its fields empty, so a profile that changes changes the card with it the next time it is sent.
 */
export function withIdentity(c: CardContent, identity: PersonIdentity): CardContent {
  return { ...c, name: c.name.trim() || identity.name, born: c.born.trim() || identity.born };
}

/** What an official detail is called: its kind's name, or the owner's own label. Said in English; the page translates the kinds. */
export const DETAIL_NAMES: Record<Exclude<DetailKind, 'other'>, string> = {
  national_id: 'National identification number', insurance_number: 'Health insurance number', insurer: 'Health insurer', passport: 'Passport or ID card number', donor: 'Organ donor',
};
export const detailLabel = (d: CardDetail): string => (d.kind === 'other' ? d.label || 'Other' : DETAIL_NAMES[d.kind]);

/** What fits in a QR code that anyone's phone reads with no network, with margin to scan quickly. */
export const OFFLINE_BYTES = 800;

const bytes = (text: string) => new TextEncoder().encode(text).length;

/**
 * The card as plain text for a QR code that holds the card itself (so it is readable with no network, and by any scanner). It can hold
 * little: the most urgent come first (allergies, medicines, conditions, a contact) and what does not fit is counted, not silently cut.
 * **Anyone who sees such a code reads the card**; the page says so.
 */
export function cardText(c: CardContent, limit = OFFLINE_BYTES): { text: string; omitted: number } {
  const first = fit(c, limit);
  if (first.omitted === 0) return first;
  // Room for the line that says some did not fit, so the reader knows the card is longer than the code.
  const second = fit(c, limit - bytes(`(+${first.omitted + 9} more)`) - 1);
  return { text: `${second.text}\n(+${second.omitted} more)`, omitted: second.omitted };
}

function fit(c: CardContent, limit: number): { text: string; omitted: number } {
  const head = ['EMERGENCY CARD', c.name && `Name: ${c.name}`, c.born && `Born: ${c.born}`, c.blood_type && `Blood: ${c.blood_type}`, c.checked_on && `Checked: ${c.checked_on}`].filter(Boolean) as string[];
  const sections: Array<[string, string[]]> = [
    ['Allergies', c.allergies], ['Medicines', c.medications], ['Conditions', c.conditions],
    ['Contact', c.contacts.map(x => [x.name, x.relation && `(${x.relation})`, x.phone].filter(Boolean).join(' '))],
    ['ID', c.details.filter(d => d.on_card).map(d => `${detailLabel(d)} ${d.value}`)],
    ['Notes', c.notes ? [c.notes] : []],
    // The second language comes after everything urgent of the first: it is kept where there is room, and counted where there is not.
    ...(c.second ? ((): Array<[string, string[]]> => { const L = CARD_LABELS[c.second.language]; return [[L.allergies, c.second.allergies], [L.medicines, c.second.medications], [L.conditions, c.second.conditions], [L.notes, c.second.notes ? [c.second.notes] : []]]; })() : []),
  ];
  const lines = [...head];
  let omitted = 0;
  for (const [label, list] of sections) {
    const kept: string[] = [];
    for (const item of list) {
      const next = [...lines, `${label}: ${[...kept, item].join('; ')}`].join('\n');
      if (bytes(next) <= limit) kept.push(item); else omitted++;
    }
    if (kept.length > 0) lines.push(`${label}: ${kept.join('; ')}`);
  }
  return { text: lines.join('\n'), omitted };
}
