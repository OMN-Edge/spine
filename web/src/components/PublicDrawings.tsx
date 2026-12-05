import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { InterfaceLanguage } from 'spine-core/languages';
import { screensIn, useI18n } from '../i18n';
import { languageName } from '../i18n/useTranslation';
import { formatDate, formatDayMonth } from '../format';
import { vertebraPath } from './vertebra';

/**
 * The drawings of the pages a visitor reads before an account. Each shows how something works rather than decorating: a report whose
 * values point to what was read from them (grounding), in the language the reader picks, one value over the years against its printed range,
 * a share link and what it covers, the page a doctor opens from it, a scan parted into its documents, a record sealed on the device before the server keeps it, a family's records kept apart, and the emergency
 * card. The records in them are invented. Colours are the public pages' tokens, so both themes draw them.
 */
const INK = 'rgb(var(--ink))';
const ACCENT = 'rgb(var(--accent))';
const HONEY = 'rgb(var(--honey))';
const SURFACE = 'rgb(var(--surface))';

/**
 * The invented lab report of the opening, in the two languages it is printed in, and what is read from it, in the five languages the reading
 * can be switched to. These are the drawing's own words, written out here and not translated by a model at draw time: a paper is not translated
 * with the screen, and a reading is shown in languages the screens are not written in (Italian). Numbers are written as each language writes them.
 */
type PaperLanguage = 'ro' | 'it';
type ReadingLanguage = 'en' | 'ro' | 'it' | 'de' | 'fr';

const PAPERS: Record<PaperLanguage, { clinic: string; short: string; kind: string; patient: [string, string]; taken: [string, string]; columns: [string, string, string]; tests: [string, string, string]; doctor: string; stamp: [string, string, string] }> = {
  ro: { clinic: 'Clinica Aurora, laborator', short: 'Clinica Aurora', kind: 'Buletin de analize medicale', patient: ['Pacient', 'A. P., născută 1991'], taken: ['Recoltat', '14.03.2019'], columns: ['Analiză', 'Rezultat', 'Interval'], tests: ['Hemoglobină', 'Feritină', 'Glicemie'], doctor: 'Dr. M. Ionescu', stamp: ['CLINICA', 'AURORA', 'laborator'] },
  it: { clinic: 'Centro Medico Aurora, laboratorio', short: 'Centro Medico Aurora', kind: 'Referto di analisi', patient: ['Paziente', 'A. P., nata nel 1991'], taken: ['Prelievo', '14/03/2019'], columns: ['Esame', 'Risultato', 'Riferimento'], tests: ['Emoglobina', 'Ferritina', 'Glicemia'], doctor: 'Dott. M. Conti', stamp: ['CENTRO', 'AURORA', 'laboratorio'] },
};

const READINGS: Record<ReadingLanguage, { name: string; locale: string; tests: [string, string, string]; low: string; page: string }> = {
  en: { name: 'English', locale: 'en-GB', tests: ['Haemoglobin', 'Ferritin', 'Glucose'], low: 'Low', page: 'Page 1' },
  ro: { name: 'Română', locale: 'ro-RO', tests: ['Hemoglobină', 'Feritină', 'Glicemie'], low: 'Scăzut', page: 'Pagina 1' },
  it: { name: 'Italiano', locale: 'it-IT', tests: ['Emoglobina', 'Ferritina', 'Glicemia'], low: 'Basso', page: 'Pagina 1' },
  de: { name: 'Deutsch', locale: 'de-DE', tests: ['Hämoglobin', 'Ferritin', 'Glukose'], low: 'Niedrig', page: 'Seite 1' },
  fr: { name: 'Français', locale: 'fr-FR', tests: ['Hémoglobine', 'Ferritine', 'Glycémie'], low: 'Bas', page: 'Page 1' },
};

/** The paper is one the reader of these screens would call foreign: a Romanian one, and an Italian one where the screens are Romanian. */
const paperFor = (screens: InterfaceLanguage): PaperLanguage => (screens === 'ro' ? 'it' : 'ro');

/**
 * A lab report as it was printed, three of its values marked as with a highlighter, and under it what was read from the page, each result
 * pointing at its mark (the grounding every extracted field has). The reading starts in the language of the screens and can be switched to
 * the others, which is the one picture of both things Spine does with a paper: it reads it, and it reads it in another language. The paper's
 * own language is not among the choices. The marks are laid on once, in order (not for a reader who asks for less motion).
 */
export function ReadingPaper() {
  const { t, lang } = useI18n();
  const screens = screensIn(lang);
  const [active, setActive] = useState('');
  // The choice belongs to the language the page was in when it was made: the page in another language starts in that one.
  const [pick, setPick] = useState<{ on: InterfaceLanguage; code: ReadingLanguage } | null>(null);
  const chosen: ReadingLanguage = pick?.on === screens ? pick.code : screens;
  const paperIn = paperFor(screens);
  const paper = PAPERS[paperIn];
  const reading = READINGS[chosen];
  const choices = [screens, ...(['en', 'it', 'de', 'fr', 'ro'] as const).filter(code => code !== screens && code !== paperIn)];
  const mark = (key: string, i: number, text: string) => (
    <span className={`hl ${active === key ? 'ring-2 ring-accent' : ''}`} style={{ '--i': i } as CSSProperties}>{text}</span>
  );
  const results = [
    { key: 'hb', name: reading.tests[0], value: `${new Intl.NumberFormat(reading.locale, { minimumFractionDigits: 1 }).format(13.4)} g/dL` },
    { key: 'fe', name: reading.tests[1], value: '9 ng/mL', low: true },
    { key: 'gl', name: reading.tests[2], value: '91 mg/dL' },
  ];
  return (
    <div className="pl-4 sm:pl-6">
      <div className="relative">
        <div aria-hidden="true" className="leaf absolute inset-0 -rotate-[2.4deg]" />
        <div aria-hidden="true" className="leaf absolute inset-0 translate-x-3 rotate-[2.6deg]" />
        <article lang={paperIn} aria-label={paperIn === 'it' ? t('A lab report in Italian, with three values highlighted') : t('A lab report in Romanian, with three values highlighted')} className="leaf relative rotate-[0.5deg] px-7 pb-14 pt-7 font-mono text-[0.78rem] leading-6">
          <p className="font-display text-base leading-tight">{paper.clinic}</p>
          <p className="text-sheet-ink/60">{paper.kind}</p>
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 border-b border-sheet-ink/15 pb-3">
            <dt className="text-sheet-ink/60">{paper.patient[0]}</dt><dd>{paper.patient[1]}</dd>
            <dt className="text-sheet-ink/60">{paper.taken[0]}</dt><dd>{paper.taken[1]}</dd>
          </dl>
          <table className="mt-3 w-full border-collapse">
            <thead><tr className="text-sheet-ink/60"><th className="pb-1 text-left font-medium">{paper.columns[0]}</th><th className="pb-1 text-right font-medium">{paper.columns[1]}</th><th className="pb-1 text-right font-medium">{paper.columns[2]}</th></tr></thead>
            <tbody>
              <tr className="border-t border-sheet-ink/15"><td className="py-1">{paper.tests[0]}</td><td className="py-1 text-right">{mark('hb', 0, '13,4 g/dL')}</td><td className="py-1 text-right">12,0–15,5</td></tr>
              <tr className="border-t border-sheet-ink/15"><td className="py-1">{paper.tests[1]}</td><td className="py-1 text-right font-medium">{mark('fe', 1, '9 ng/mL ↓')}</td><td className="py-1 text-right">13–150</td></tr>
              <tr className="border-t border-sheet-ink/15"><td className="py-1">{paper.tests[2]}</td><td className="py-1 text-right">{mark('gl', 2, '91 mg/dL')}</td><td className="py-1 text-right">70–100</td></tr>
            </tbody>
          </table>
          <div className="mt-5 flex items-end justify-between text-sheet-ink/60">
            <span>{paper.doctor}</span>
            <svg viewBox="0 0 120 34" className="h-8 w-28" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="M3 24c8-18 14-20 12-8s-4 14 4 4c6-8 9-12 8-3-1 7 5 5 9-1 4-6 6-6 8 0 1 4 6 3 10-3 5-7 9-8 14-6 6 2 12 2 18-3" /></svg>
          </div>
          {/* The clinic's stamp, over the signature as a stamp is, and clear of the doctor's name at a phone's width. */}
          <div aria-hidden="true" className="absolute bottom-11 right-[13%] grid h-16 w-16 -rotate-12 place-items-center rounded-full border-2 border-accent-stamp p-2 text-center text-[0.42rem] font-semibold leading-tight text-accent-stamp opacity-75 sm:h-20 sm:w-20 sm:text-[0.5rem]">{paper.stamp[0]}<br />{paper.stamp[1]}<br />{paper.stamp[2]}</div>
        </article>
      </div>
      <div className="leaf relative -mt-9 ml-auto w-[min(23rem,94%)] rounded-lg border-t-[3px] border-t-accent-stamp px-4 pb-2 pt-3.5 shadow-[0_18px_36px_-20px_rgb(21_34_30/0.5)]">
        <div role="group" aria-label={t('Read from this page, in')} className="mb-2 flex flex-wrap items-center gap-x-1 gap-y-1">
          <span className="basis-full text-sm font-medium text-sheet-ink/60">{t('Read from this page, in')}</span>
          {choices.map(code => (
            <button key={code} type="button" lang={code} aria-pressed={code === chosen} onClick={() => setPick({ on: screens, code })}
              className={`rounded-sm px-1.5 py-1 text-[0.8125rem] font-medium sm:px-2 sm:text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-stamp ${code === chosen ? 'bg-accent-stamp text-snow' : 'text-sheet-ink underline decoration-sheet-ink/30 decoration-[1.5px] underline-offset-4 hover:bg-honey/35'}`}>
              {READINGS[code].name}
            </button>
          ))}
        </div>
        <ul lang={chosen} aria-live="polite">
          {results.map(r => (
            <li key={r.key} className="border-t border-sheet-ink/15">
              <button type="button" onMouseEnter={() => setActive(r.key)} onMouseLeave={() => setActive('')} onFocus={() => setActive(r.key)} onBlur={() => setActive('')}
                className="flex w-full items-baseline justify-between gap-3 rounded-sm py-2 text-left text-[0.95rem] text-sheet-ink hover:bg-honey/35 focus-visible:bg-honey/35">
                <span>{r.name} <span className="font-medium">{r.value}</span>{r.low && <span className="ml-2 rounded-sm bg-honey px-1.5 py-0.5 text-xs font-semibold text-sheet-ink">{reading.low}</span>}</span>
                <span className="shrink-0 text-sm font-medium text-brass">{reading.page}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * One value across the years, from the papers it was printed on: five dated sheets of three invented clinics (the first is the opening's own
 * report), each with its result marked, and under them the results as one line on the band of the range the reports print, the two below it in
 * honey. What Trends does, in one picture. The line is drawn once (not for a reader who asks for less motion).
 */
export function ValueOverYears() {
  const { t, lang } = useI18n();
  const home = paperFor(screensIn(lang));
  const away: PaperLanguage = home === 'ro' ? 'it' : 'ro';
  const third = { lang: 'ro', name: 'Policlinica Delta', test: 'Feritină' };
  const from = (code: PaperLanguage) => ({ lang: code, name: PAPERS[code].short, test: PAPERS[code].tests[1] });
  const sheets = [
    { year: 2019, value: 9, ...from(home) },
    { year: 2021, value: 24, ...from(home) },
    { year: 2023, value: 7, ...from(away) },
    { year: 2024, value: 31, ...third },
    { year: 2025, value: 46, ...third },
  ];
  const LOW = 13;
  const x = (i: number) => 50 + i * 100;
  const y = (value: number) => 122 - value * 2;
  return (
    <div role="img" aria-label={t('One blood value from five reports of three clinics, drawn over the years against the range printed on them. Two results are below the range.')}>
      <div className="grid grid-cols-5">
        {sheets.map((s, i) => (
          <div key={s.year} className="px-1 sm:px-1.5">
            <div lang={s.lang} className={`leaf px-2 pb-8 pt-2 font-mono text-[0.7rem] leading-4 sm:px-2.5 ${i % 2 ? 'rotate-[1.1deg]' : '-rotate-[0.9deg]'}`}>
              <p className="text-sheet-ink/60">{s.year}</p>
              <p className="mt-1 hidden min-h-8 font-display text-[0.8rem] leading-4 sm:block">{s.name}</p>
              <p className="mt-1"><span className="hidden sm:inline">{s.test} </span><span className="hl font-medium" style={{ '--i': i } as CSSProperties}>{s.value}</span></p>
            </div>
          </div>
        ))}
      </div>
      <div className="relative -mt-5 overflow-hidden rounded-lg border border-ink/15 bg-surface">
        <div className="relative">
          <svg viewBox="0 0 500 150" className="block h-auto w-full" aria-hidden="true">
            <rect x="0" y="0" width="500" height={y(LOW)} fill={ACCENT} opacity="0.1" />
            <line x1="0" x2="500" y1={y(LOW)} y2={y(LOW)} stroke={ACCENT} strokeOpacity="0.55" strokeDasharray="4 4" />
            {sheets.map((s, i) => <line key={s.year} x1={x(i)} x2={x(i)} y1="0" y2={y(s.value)} stroke={INK} strokeOpacity="0.28" strokeDasharray="2 3" />)}
            <path className="draw" pathLength="1" d={sheets.map((s, i) => `${i ? 'L' : 'M'}${x(i)} ${y(s.value)}`).join('')} fill="none" stroke={INK} strokeOpacity="0.6" strokeWidth="1.5" strokeLinejoin="round" />
            {sheets.map((s, i) => (s.value < LOW
              ? <circle key={s.year} cx={x(i)} cy={y(s.value)} r="6.5" fill={HONEY} stroke={INK} strokeWidth="1.5" />
              : <circle key={s.year} cx={x(i)} cy={y(s.value)} r="6" fill={ACCENT} />))}
          </svg>
          {sheets.map((s, i) => s.value < LOW && (
            <span key={s.year} className="absolute -translate-x-1/2 rounded-sm bg-honey px-1.5 py-0.5 text-xs font-semibold leading-none text-sheet-ink" style={{ left: `${x(i) / 5}%`, top: `${(y(s.value) + 12) / 1.5}%` }}>{t('Low')}</span>
          ))}
        </div>
        <p className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-ink/15 px-4 py-2.5 text-sm">
          <span className="font-medium">{t('Ferritin')}</span>
          <span className="text-ink/65"><span aria-hidden="true" className="mr-2 inline-block h-3 w-5 border-b border-dashed border-accent/60 bg-accent/10 align-middle" />{t('Reference range {low} to {high}{unit}', { low: LOW, high: 150, unit: ' ng/mL' })}</span>
        </p>
      </div>
    </div>
  );
}

/**
 * A share link as its owner sees it: who it is for, one episode ticked with the documents it holds and the documents left out, the language the
 * page opens in, the day it ends and the way to end it sooner. The episode is named as the app names one it proposes, by its clinic and its
 * dates and nothing else. The doctor, the clinic and the documents are invented.
 */
export function ShareSlip() {
  const { t, lang } = useI18n();
  const day = (iso: string) => formatDayMonth(iso, screensIn(lang));
  const held = [t('Lab result'), t('Investigation'), t('Consultation')];
  const left = [{ title: t('Blood test'), year: 2024 }, { title: t('Vaccinations'), year: 2020 }];
  const box = (picked: boolean) => (
    <span className={`grid h-[1.15rem] w-[1.15rem] shrink-0 place-items-center rounded-sm border-[1.5px] ${picked ? 'border-accent-stamp bg-accent-stamp' : 'border-sheet-ink/35'}`}>
      {picked && <svg viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="rgb(var(--sheet))" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 6.5l2.5 2.5 4.5-5.5" /></svg>}
    </span>
  );
  return (
    <div role="img" aria-label={t('A share link for one doctor: one episode of care ticked, with the three documents it holds, and two other documents left out, the page in Italian, the day it ends and the way to revoke it.')}
      className="leaf mx-auto w-full max-w-[24rem] -rotate-[0.8deg] rounded-lg border-t-[3px] border-t-accent-stamp px-5 pb-4 pt-5 shadow-[0_18px_36px_-20px_rgb(21_34_30/0.5)]">
      <p className="flex items-baseline justify-between gap-3">
        <span className="font-display text-xl">Dr. Rossi</span>
        <span lang="it" className="rounded-sm bg-accent-stamp px-2 py-1 text-sm font-medium text-snow">Italiano</span>
      </p>
      <ul className="mt-4 border-b border-sheet-ink/15 text-[0.95rem]">
        <li className="border-t border-sheet-ink/15 py-2.5">
          <p className="flex items-center gap-3">
            {box(true)}
            <span className="flex-1 font-medium">{PAPERS.ro.short}</span>
            <span className="font-mono text-sm">{day('2027-02-03')} – {day('2027-02-17')}</span>
          </p>
          <div className="ml-[0.5rem] mt-2 border-l-2 border-accent-stamp pl-[1.25rem]">
            <p className="text-sm text-sheet-ink/60">{t('Episode')}</p>
            <ul className="mt-0.5">{held.map(title => <li key={title} className="py-0.5">{title}</li>)}</ul>
          </div>
        </li>
        {left.map(r => (
          <li key={r.year} className="flex items-center gap-3 border-t border-sheet-ink/15 py-2.5 text-sheet-ink/45">
            {box(false)}
            <span className="flex-1">{r.title}</span>
            <span className="font-mono text-sm">{r.year}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3.5 flex items-center justify-between gap-3 text-sm">
        <span className="text-sheet-ink/70">{t('Expires {date}', { date: day('2027-03-14') })}</span>
        <span className="rounded border-[1.5px] border-sheet-ink/40 px-3 py-1 font-medium">{t('Revoke')}</span>
      </p>
    </div>
  );
}

/** The titles of the three documents of the share slip's episode as a doctor who reads Italian sees them: translated, as a document's contents are. */
const SHARED_TITLES: Array<[string, string]> = [['Esame di laboratorio', '2027-02-03'], ['Diagnostica per immagini', '2027-02-10'], ['Visita', '2027-02-17']];

/**
 * The shared page's own words as a reader of Italian reads them (`it.json`, which the public pages do not load: `public-pages.test.tsx` holds
 * these to it). The whole sheet is in Italian, one language a side, as the page that arrives is.
 */
export const SHARED_PAGE_IT = {
  'Read-only shared view': 'Vista condivisa in sola lettura',
  'Translated into {language}.': 'Tradotto in {language}.',
  'Show original': 'Mostra l’originale',
  'This link is open until {date}.': 'Questo link è aperto fino al {date}.',
} as const;

/**
 * What arrives: the page a doctor opens from the link the share slip makes, with the same invented clinic, documents and last day, as a
 * reader of Italian sees it, all of it in Italian. The words are the shared page's own (`PublicShareView.tsx`): read-only, the note that
 * it is translated with the way back to the original, and the day it ends.
 */
export function SharedPage() {
  const { t } = useI18n();
  const it = (english: keyof typeof SHARED_PAGE_IT, values: Record<string, string> = {}) => SHARED_PAGE_IT[english].replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
  return (
    <div role="img" aria-label={t('The page a doctor opens from a share link: a read-only view of three documents with their titles in Italian, a note that they are translated with a button that shows the original, and the day the link ends.')}
      className="leaf mx-auto w-full max-w-[26rem] rotate-[0.6deg] rounded-lg border-t-[3px] border-t-accent-stamp px-5 pb-4 pt-5 shadow-[0_18px_36px_-20px_rgb(21_34_30/0.5)]">
      <div lang="it">
        <p className="flex items-baseline justify-between gap-3">
          <span className="font-display text-xl">{it('Read-only shared view')}</span>
          <span className="whitespace-nowrap text-sm">Italiano <span className="text-xs text-sheet-ink/50">▾</span></span>
        </p>
        <p className="mt-1 text-sm text-sheet-ink/60">{PAPERS.ro.short}</p>
        <ul className="mt-4 border-y border-sheet-ink/15 py-2 text-[0.95rem]">
          {SHARED_TITLES.map(([title, day]) => (
            <li key={title} className="flex items-baseline justify-between gap-3 py-1.5"><span className="font-medium">{title}</span><span className="font-mono text-sm text-sheet-ink/60">{formatDayMonth(day, 'it')}</span></li>
          ))}
        </ul>
        <p className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-sm">
          <span className="text-sheet-ink/70">{it('Translated into {language}.', { language: languageName('it', 'it') })}</span>
          <span className="rounded border-[1.5px] border-sheet-ink/40 px-3 py-1 font-medium">{it('Show original')}</span>
        </p>
        <p className="mt-3 text-sm text-sheet-ink/60">{it('This link is open until {date}.', { date: formatDate('2027-03-14', 'it') })}</p>
      </div>
    </div>
  );
}

/**
 * One scan of a whole folder, its pages drawn as a column, parted into the documents it holds: what the grouping check shows before anything
 * is read. The documents and the page counts are invented.
 */
export function FolderSplit() {
  const { t } = useI18n();
  const parts = [
    { title: t('Lab result'), from: 1, to: 3 },
    { title: t('Consultation'), from: 4, to: 9 },
    { title: t('Investigation'), from: 10, to: 14 },
  ];
  return (
    <div role="img" aria-label={t('One scan of 14 pages, parted into the three documents it holds: a lab result, a consultation and imaging, each with its pages.')} className="w-full max-w-[26rem]">
      <p className="font-mono text-sm text-ink/60">{t('One scan, 14 pages')}</p>
      <ul className="mt-3 space-y-3">
        {parts.map(part => (
          <li key={part.from} className="grid grid-cols-[3.5rem_1fr] items-stretch gap-4">
            <span className="flex flex-col justify-center gap-[3px] border-r-2 border-accent py-1 pr-3">
              {Array.from({ length: part.to - part.from + 1 }, (_, i) => <span key={i} className="h-[7px] rounded-[2px] bg-ink/25" />)}
            </span>
            <span className="leaf flex items-baseline justify-between gap-3 self-center px-4 py-3">
              <span className="font-medium">{part.title}</span>
              <span className="whitespace-nowrap font-mono text-sm text-sheet-ink/60">{t('pages {from}–{to}', { from: part.from, to: part.to })}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Who can see what, plainly: the list on the page on protection, which the front page links to by name. On the dark band. */
export function WhoCanSee() {
  const { t } = useI18n();
  const Row = ({ who, children }: { who: string; children: ReactNode }) => (
    <div className="grid gap-1 border-b border-band-fg/20 py-5 sm:grid-cols-[14rem_1fr] sm:gap-8">
      <dt className="font-display text-xl text-band-fg">{who}</dt>
      <dd className="leading-relaxed text-band-fg/85">{children}</dd>
    </div>
  );
  return (
    <dl className="max-w-4xl border-t border-band-fg/20">
      <Row who={t('You')}>{t('Everything, on your own device, once you have unlocked it.')}</Row>
      <Row who={t('A doctor you share with')}>{t('Only what the link shares, until it ends. No account or app needed.')}</Row>
      <Row who={t('People you let in')}>{t('The records of the person you let them into, as someone who can change them or only read them, until you end it.')}</Row>
      <Row who={t('Spine’s support')}>{t('Only if you allow it, when they ask in a conversation you started: a copy of your records to read, for 24 hours or until you end it.')}</Row>
      <Row who={t('The AI relay')}>{t('The text of a request while it is answered. It does not store or log it.')}</Row>
      <Row who={t('The server')}>{t("Your account (email, name, plan, invoices, the browsers you sign in from), the size and time of each sealed save, the days your reminders are due, and your share links' dates and which documents were opened, when and from which country. Not what your documents say.")}</Row>
    </dl>
  );
}

/**
 * Three people's records side by side: yours, a child's and a parent's. Each document is a vertebra on that person's spine (the timeline
 * draws them so), each spine stands on a lock of its own, and three documents are named, one with a value marked as with a highlighter.
 * The vertebrae settle into place once, from the bottom (not for a reader who asks for less motion). The people and documents are invented.
 */
export function FamilySpines() {
  const { t } = useI18n();
  const people = [
    { name: t('You'), cx: 104, count: 8, w: 62, tone: ACCENT, opacity: 0.92 },
    { name: t('Ana, age 9'), cx: 252, count: 5, w: 46, tone: ACCENT, opacity: 0.55 },
    { name: t('Your father'), cx: 478, count: 10, w: 66, tone: INK, opacity: 0.72 },
  ];
  const base = 372;
  const step = (w: number) => w * 0.42; // a smaller person, smaller vertebrae
  const yOf = (p: typeof people[number], i: number) => base - (i + 1) * (step(p.w) + 6);
  // A spine is not a column: each one curves a little, as a back does.
  const xOf = (p: typeof people[number], i: number) => p.cx + Math.sin((i / Math.max(1, p.count - 1)) * Math.PI * 1.4) * p.w * 0.12;
  const tags = [
    { person: 0, at: 5, side: 1, title: t('Blood test'), detail: t('Ferritin 18, low'), mark: true },
    { person: 1, at: 3, side: 1, title: t('Vaccinations'), detail: t('Up to date') },
    { person: 2, at: 8, side: -1, title: t('Cardiology'), detail: t('Follow-up in March') },
  ];
  return (
    <svg viewBox="0 0 560 440" className="h-auto w-full" role="img" aria-label={t('Three people’s records, kept apart: yours, a child’s and a parent’s. Each document is a vertebra on that person’s spine, and each spine has a lock of its own.')}>
      {people.map((p, pi) => (
        <g key={pi}>
          {Array.from({ length: p.count }, (_, i) => {
            const h = step(p.w);
            const y = yOf(p, i);
            const w = p.w * (1 - 0.035 * i); // widest at the bottom, as a spine is
            return (
              <g key={i} className="settle" style={{ animationDelay: `${0.12 + pi * 0.18 + i * 0.07}s` }}>
                <path d={vertebraPath(xOf(p, i) - w / 2, y, w, h)} fill={p.tone} opacity={p.opacity} />
                {i > 0 && <rect x={xOf(p, i) - w * 0.36} y={y + h + 1.5} width={w * 0.72} height="3" rx="1.5" fill={p.tone} opacity={p.opacity * 0.35} />}
              </g>
            );
          })}
          {/* the lock each person's records have */}
          <g transform={`translate(${p.cx} ${base + 22})`}>
            <rect x="-10" y="-1" width="20" height="15" rx="3.5" fill="none" stroke={INK} strokeOpacity="0.55" strokeWidth="1.5" />
            <path d="M-5.5 -1v-3.5a5.5 5.5 0 0 1 11 0V-1" fill="none" stroke={INK} strokeOpacity="0.55" strokeWidth="1.5" />
            <circle cx="0" cy="6" r="1.8" fill={INK} fillOpacity="0.55" />
          </g>
          <text x={p.cx} y={base + 60} textAnchor="middle" fontSize="14" fill={INK} opacity="0.75">{p.name}</text>
        </g>
      ))}
      {tags.map((tag, ti) => {
        const p = people[tag.person];
        const y = yOf(p, tag.at) + step(p.w) / 2;
        const fromX = xOf(p, tag.at) + tag.side * (p.w * (1 - 0.035 * tag.at) / 2 + 2);
        const cardW = 136;
        const cardX = tag.side > 0 ? fromX + 22 : fromX - 22 - cardW;
        return (
          <g key={ti} className="settle" style={{ animationDelay: `${1.0 + ti * 0.2}s` }}>
            <path d={`M${fromX} ${y}H${tag.side > 0 ? cardX : cardX + cardW}`} stroke={INK} strokeOpacity="0.35" strokeWidth="1.2" strokeDasharray="2 3" />
            <circle cx={fromX} cy={y} r="2.5" fill={INK} opacity="0.5" />
            <rect x={cardX} y={y - 26} width={cardW} height="52" rx="8" fill={SURFACE} stroke={INK} strokeOpacity="0.16" />
            <text x={cardX + 12} y={y - 6} fontSize="13" fontWeight="600" fill={INK}>{tag.title}</text>
            {/* As long as the words it marks, in any language (about 6 px a letter at this size), and never wider than the card. */}
            {tag.mark && <rect x={cardX + 9} y={y + 4} width={Math.min(cardW - 18, tag.detail.length * 6.2 + 8)} height="15" rx="3" fill={HONEY} opacity="0.8" />}
            {/* Marked as with a highlighter: dark on honey in both themes, as ink on a marked line is. */}
            <text x={cardX + 12} y={y + 15} fontSize="11.5" fill={tag.mark ? '#17292a' : INK} opacity={tag.mark ? 0.9 : 0.75}>{tag.detail}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** The card: a bank card's proportions, a cross, the person's name in lines and the code that opens it. Not a real code. */
export function EmergencyCardDrawing() {
  const { t } = useI18n();
  const cells = [[0, 0], [1, 0], [3, 0], [0, 1], [2, 1], [4, 1], [1, 2], [3, 2], [4, 2], [0, 3], [2, 3], [3, 3], [1, 4], [2, 4], [4, 4]];
  return (
    <svg viewBox="0 0 324 204" className="h-auto w-full max-w-[22rem] -rotate-2" role="img" aria-label={t('An emergency card the size of a bank card, with a code that opens it.')}>
      <rect x="2" y="2" width="320" height="200" rx="16" fill={SURFACE} stroke={INK} strokeOpacity="0.2" strokeWidth="1.5" />
      <g transform="translate(26 26)">
        <rect width="30" height="30" rx="7" fill={ACCENT} />
        <path d="M15 7v16M7 15h16" stroke={SURFACE} strokeWidth="4" strokeLinecap="round" />
      </g>
      <text x="68" y="47" fontSize="15" fontWeight="600" fill={INK}>{t('Emergency card')}</text>
      {[78, 100, 122, 144].map((y, i) => <rect key={y} x="26" y={y} width={[150, 118, 136, 96][i]} height="8" rx="4" fill={INK} opacity={i === 0 ? 0.55 : 0.18} />)}
      <rect x="26" y="96" width="122" height="16" rx="3" fill={HONEY} opacity="0.45" />
      <g transform="translate(212 74)">
        {/* A code is drawn dark on white in both themes, as the card's own code is (CardQr), because that is what a phone reads. */}
        <rect x="-8" y="-8" width="96" height="96" rx="8" fill="#fff" />
        {cells.map(([x, y]) => <rect key={`${x}${y}`} x={x * 16} y={y * 16} width="14" height="14" rx="2" fill="#111" />)}
      </g>
    </svg>
  );
}

/**
 * Where a record is when the server has it: readable on the device, and past a key made from the person's password, only as sealed
 * pieces (each a vertebra, hatched as a sealed thing is) that the server cannot open. The front page's picture of "only you can read it".
 */
export function SealDiagram() {
  const { t } = useI18n();
  return (
    <div className="grid overflow-hidden rounded-lg border border-ink/15 md:grid-cols-[1fr_11rem_1fr]">
      <div className="bg-sheet p-6 text-sheet-ink">
        <h3 className="font-display text-xl">{t('On your device')}</h3>
        <p className="mt-1 text-sm text-sheet-ink/65">{t('Read, searched and kept in your browser, opened with your password.')}</p>
        <div aria-hidden="true" className="mt-5 grid gap-2.5">
          <span className="h-1.5 rounded-full bg-sheet-ink/15" />
          <span className="h-1.5 w-1/2 rounded-full bg-honey" />
          <span className="h-1.5 w-4/5 rounded-full bg-sheet-ink/15" />
          <span className="h-1.5 w-3/5 rounded-full bg-sheet-ink/15" />
        </div>
      </div>
      <div className="grid place-items-center border-y border-ink/15 bg-paper p-4 text-center md:border-x md:border-y-0">
        <div>
          <svg viewBox="0 0 24 24" className="mx-auto mb-2 h-8 w-8 text-accent" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M16 7l3 3M14 9l2 2" /></svg>
          <p className="font-medium">{t('Sealed')}</p>
          <p className="mt-1 text-sm leading-snug text-ink/65">{t('Locked with keys made from your password, before anything is saved.')}</p>
        </div>
      </div>
      <div className="bg-tint p-6">
        <h3 className="font-display text-xl">{t('On the server')}</h3>
        <p className="mt-1 text-sm text-ink/65">{t('Kept as sealed pieces it cannot open.')}</p>
        <svg viewBox="0 0 150 140" className="mx-auto mt-4 h-36 w-40 text-ink" aria-hidden="true">
          <defs><pattern id="sealed-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" stroke="currentColor" strokeWidth="1.6" /></pattern></defs>
          {[0, 1, 2, 3, 4].map(i => <path key={i} d={vertebraPath(75 - (78 + i * 10) / 2, i * 27, 78 + i * 10, 22)} fill="url(#sealed-hatch)" stroke="currentColor" strokeWidth="1.5" />)}
        </svg>
      </div>
    </div>
  );
}
