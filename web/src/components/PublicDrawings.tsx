import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useI18n } from '../i18n';
import { vertebraPath } from './vertebra';

/**
 * The drawings of the pages a visitor reads before an account. Each shows how something works rather than decorating: a report whose
 * values point to what was read from them (grounding), a record sealed on the device before the server keeps it, a family's records kept
 * apart, and the emergency card. The records in them are invented. Colours are the public pages' tokens, so both themes draw them.
 */
const INK = 'rgb(var(--ink))';
const ACCENT = 'rgb(var(--accent))';
const HONEY = 'rgb(var(--honey))';
const SURFACE = 'rgb(var(--surface))';

/**
 * A lab report as it was printed, three of its values marked as with a highlighter, and beside it what was read from the page, each result
 * pointing at its mark (the grounding every extracted field has). The report is invented and in Romanian, as one from another country is, so
 * it is not translated with the screen; the marks are laid on once, in order (not for a reader who asks for less motion).
 */
export function ReadingPaper() {
  const { t } = useI18n();
  const [active, setActive] = useState('');
  const mark = (key: string, i: number, text: string) => (
    <span className={`hl ${active === key ? 'ring-2 ring-accent' : ''}`} style={{ '--i': i } as CSSProperties}>{text}</span>
  );
  const results = [
    { key: 'hb', name: t('Haemoglobin'), value: '13.4 g/dL' },
    { key: 'fe', name: t('Ferritin'), value: '9 ng/mL', low: true },
    { key: 'gl', name: t('Glucose'), value: '91 mg/dL' },
  ];
  return (
    <div className="relative pb-36 pl-4 sm:pl-6">
      <div aria-hidden="true" className="leaf absolute inset-x-4 top-0 bottom-36 -rotate-[2.4deg] sm:left-6" />
      <div aria-hidden="true" className="leaf absolute inset-x-4 top-0 bottom-36 translate-x-3 rotate-[2.6deg] sm:left-6" />
      <article lang="ro" aria-label={t('A lab report in Romanian, with three values highlighted')} className="leaf relative rotate-[0.5deg] px-7 pb-6 pt-7 font-mono text-[0.78rem] leading-6">
        <p className="font-display text-base leading-tight">Clinica Aurora, laborator</p>
        <p className="text-sheet-ink/60">Buletin de analize medicale</p>
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 border-b border-sheet-ink/15 pb-3">
          <dt className="text-sheet-ink/60">Pacient</dt><dd>A. P., născută 1991</dd>
          <dt className="text-sheet-ink/60">Recoltat</dt><dd>14.03.2019</dd>
        </dl>
        <table className="mt-3 w-full border-collapse">
          <thead><tr className="text-sheet-ink/60"><th className="pb-1 text-left font-medium">Analiză</th><th className="pb-1 text-right font-medium">Rezultat</th><th className="pb-1 text-right font-medium">Interval</th></tr></thead>
          <tbody>
            <tr className="border-t border-sheet-ink/15"><td className="py-1">Hemoglobină</td><td className="py-1 text-right">{mark('hb', 0, '13,4 g/dL')}</td><td className="py-1 text-right">12,0–15,5</td></tr>
            <tr className="border-t border-sheet-ink/15"><td className="py-1">Feritină</td><td className="py-1 text-right font-medium">{mark('fe', 1, '9 ng/mL ↓')}</td><td className="py-1 text-right">13–150</td></tr>
            <tr className="border-t border-sheet-ink/15"><td className="py-1">Glicemie</td><td className="py-1 text-right">{mark('gl', 2, '91 mg/dL')}</td><td className="py-1 text-right">70–100</td></tr>
          </tbody>
        </table>
        <div className="mt-5 flex items-end justify-between text-sheet-ink/60">
          <span>Dr. M. Ionescu</span>
          <svg viewBox="0 0 120 34" className="h-8 w-28" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="M3 24c8-18 14-20 12-8s-4 14 4 4c6-8 9-12 8-3-1 7 5 5 9-1 4-6 6-6 8 0 1 4 6 3 10-3 5-7 9-8 14-6 6 2 12 2 18-3" /></svg>
        </div>
        <div aria-hidden="true" className="absolute bottom-3 left-[34%] grid h-16 w-16 -rotate-12 place-items-center rounded-full border-2 border-accent-stamp p-2 text-center text-[0.42rem] font-semibold leading-tight text-accent-stamp opacity-75 sm:h-20 sm:w-20 sm:text-[0.5rem]">CLINICA<br />AURORA<br />laborator</div>
      </article>
      <div className="leaf absolute bottom-0 right-0 w-[min(21rem,92%)] rounded-lg border-t-[3px] border-t-accent-stamp px-4 pb-2 pt-4 shadow-[0_18px_36px_-20px_rgb(21_34_30/0.5)]">
        <p className="mb-1 text-sm font-medium text-sheet-ink/60">{t('Read from this page')}</p>
        <ul>
          {results.map(r => (
            <li key={r.key} className="border-t border-sheet-ink/15">
              <button type="button" onMouseEnter={() => setActive(r.key)} onMouseLeave={() => setActive('')} onFocus={() => setActive(r.key)} onBlur={() => setActive('')}
                className="flex w-full items-baseline justify-between gap-3 rounded-sm py-2 text-left text-[0.95rem] text-sheet-ink hover:bg-honey/35 focus-visible:bg-honey/35">
                <span>{r.name} <span className="font-medium">{r.value}</span>{r.low && <span className="ml-2 rounded-sm bg-honey px-1.5 py-0.5 text-xs font-semibold text-sheet-ink">{t('Low')}</span>}</span>
                <span className="shrink-0 text-sm font-medium text-brass">{t('Page {n}', { n: 1 })}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Who can see what, plainly: the list the front page and the page on protection both show. On the dark band. */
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
      <Row who={t('The AI relay')}>{t('The text of a request while it is answered. It does not store or log it.')}</Row>
      <Row who={t('The server')}>{t("Your email, the size and time of each sealed save, and your share links' dates and where they were opened. Not what your records say.")}</Row>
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
 * The same invented lab report twice: as the clinic at home wrote it, and as a doctor abroad reads it, on two sheets with a folder tab each. What
 * is shown is written out here, not translated by a model at draw time: the values and the names are invented, and each line is the line the
 * translation would give. The values outside the printed range are marked in both, in the same place. It says what Spine's translation is for,
 * in the one picture.
 */
export function TranslationDrawing() {
  const { t } = useI18n();
  const report = (title: string, tab: string, lines: Array<[string, string, string, boolean]>, flag: string, to = false) => (
    <div className="relative pt-9">
      <span className={`absolute left-4 top-0 rounded-t border border-b-0 px-3.5 pb-2 pt-2.5 text-sm font-medium ${to ? 'border-accent-stamp bg-accent-stamp text-snow' : 'border-sheet-ink/15 bg-sheet text-sheet-ink'}`}>{tab}</span>
      <figure className="leaf rounded-tl-none px-6 py-6 font-mono text-[0.78rem] leading-6">
        <p className="font-display text-base leading-tight">{title}</p>
        <p className="text-sheet-ink/60">17.03.2026</p>
        <dl className="mt-3">
          {lines.map(([name, value, range, out]) => (
            <div key={name} className="flex items-baseline justify-between gap-3 border-t border-sheet-ink/15 py-1">
              <dt>{name}</dt>
              <dd className="text-right">{out ? <span className="hl">{value}</span> : value} <span className="text-sheet-ink/60">{range}</span></dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 border-t border-sheet-ink/15 pt-2 font-sans text-xs leading-relaxed text-sheet-ink/65">{flag}</p>
      </figure>
    </div>
  );
  return (
    <div className="grid gap-6 md:grid-cols-2 md:gap-8" role="img" aria-label={t('A lab report in Romanian, and the same report as a German doctor reads it')}>
      {report('Analize de laborator', t('Written by the clinic, in Romanian'), [['Hemoglobină', '11,2 g/dL', '(12–16)', true], ['Feritină', '18 ng/mL', '(30–400)', true], ['TSH', '2,1 mUI/L', '(0,4–4)', false]], 'Valorile marcate sunt în afara intervalului tipărit pe document.')}
      {report('Laborbefund', t('As a doctor in Germany reads it'), [['Hämoglobin', '11,2 g/dL', '(12–16)', true], ['Ferritin', '18 ng/mL', '(30–400)', true], ['TSH', '2,1 mIU/L', '(0,4–4)', false]], 'Die markierten Werte liegen außerhalb des auf dem Dokument gedruckten Bereichs.', true)}
    </div>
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

/** A step's number, set in a vertebra: the numbers are the order the three steps are taken in. */
export function StepVertebra({ n }: { n: number }) {
  return (
    <span aria-hidden="true" className="relative inline-block h-[34px] w-[58px] text-accent sm:h-11 sm:w-[76px]">
      <svg viewBox="0 0 76 44" className="absolute inset-0 h-full w-full"><path d={vertebraPath(0, 0, 76, 44)} fill="currentColor" /></svg>
      <span className="absolute inset-0 grid place-items-center font-display text-base text-paper sm:text-lg">{n}</span>
    </span>
  );
}
