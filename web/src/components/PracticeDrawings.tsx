import { screensIn, useI18n } from '../i18n';
import { formatDayMonth } from '../format';
import VertebraMark from './VertebraMark';
import { vertebraPath } from './vertebra';

/**
 * The drawings of the two public pages about doctors and clinic apps (the review of 2026-12-11: both told in paragraphs what the other public pages show). Each is
 * a screen or a paper the reader will meet, with its own words (the same strings the real screens use, so a translation changes both): the sign on a doctor's desk,
 * what a patient chooses when they connect, a conversation with an ask in it, what a patient ticks for a clinic's app, and who can read what passes between an app
 * and a person. The people in them are invented.
 */

/** A code's look, not a code: three corner marks and a scatter that is the same at every draw. It opens nothing when scanned. */
function CodeLook({ className }: { className: string }) {
  const n = 21;
  const corner = (x: number, y: number) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
  const cells: Array<[number, number]> = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!corner(x, y) && ((x * 7 + y * 13 + ((x * y) % 5) * 3 + (x ^ y)) % 3 === 0)) cells.push([x, y]);
  const mark = (x: number, y: number) => <g key={`${x}-${y}`}><rect x={x} y={y} width={7} height={7} /><rect x={x + 1} y={y + 1} width={5} height={5} fill="#fff" /><rect x={x + 2} y={y + 2} width={3} height={3} /></g>;
  return (
    <svg viewBox="-1 -1 23 23" className={className} aria-hidden="true" shapeRendering="crispEdges">
      <rect x={-1} y={-1} width={23} height={23} fill="#fff" />
      <g fill="#15221e">{mark(0, 0)}{mark(n - 7, 0)}{mark(0, n - 7)}{cells.map(([x, y]) => <rect key={`${x}.${y}`} x={x} y={y} width={1} height={1} />)}</g>
    </svg>
  );
}

/** The sign a doctor prints for the desk (`Practice.tsx`, the sign's page): their name, what they practise, the code, and what to do with it. */
export function DeskSign() {
  const { t } = useI18n();
  return (
    <div role="img" aria-label={t('The sign a doctor prints for the desk: their name, what they practise, a code, and “Scan with Spine to connect”.')}
      className="leaf mx-auto w-full max-w-[15rem] rotate-[1.2deg] px-5 pb-5 pt-6 text-center">
      <p className="font-display text-2xl leading-tight">Dr. Ana Exemplu</p>
      <p className="mt-1 font-mono text-xs opacity-70">{t('Dentist')}</p>
      <CodeLook className="mx-auto mt-4 h-36 w-36 rounded" />
      <p className="mt-4 font-mono text-xs">{t('Scan with Spine to connect')}</p>
    </div>
  );
}

/** What a patient chooses when they connect (`DoctorProfile.tsx`): the three choices in the screen's own words, the middle one picked. */
export function ConnectChoice() {
  const { t } = useI18n();
  const choices: Array<[string, string, boolean]> = [
    [t('Nothing for now'), t('You can write to each other, and share something later.'), false],
    [t('Today’s visit'), t('Everything in these records, for 2 hours. It ends on its own.'), true],
    [t('Documents I choose'), t('You pick the documents and how long, up to 30 days.'), false],
  ];
  return (
    <div role="img" aria-label={t('What a patient chooses when they connect with a doctor: nothing for now, today’s visit for two hours, or the documents they pick.')}
      className="leaf w-full max-w-[26rem] -rotate-[0.5deg] rounded-lg px-5 pb-4 pt-5">
      <p className="font-display text-xl">{t('What can they see?')}</p>
      <ul className="mt-3 border-b border-sheet-ink/15 text-[0.95rem]">
        {choices.map(([title, text, picked]) => (
          <li key={title} className={`flex items-start gap-3 border-t border-sheet-ink/15 py-2.5 ${picked ? '' : 'text-sheet-ink/55'}`}>
            <span className={`mt-1 grid h-[1.05rem] w-[1.05rem] shrink-0 place-items-center rounded-full border-[1.5px] ${picked ? 'border-accent-stamp' : 'border-sheet-ink/35'}`}>
              {picked && <span className="h-2 w-2 rounded-full bg-accent-stamp" />}
            </span>
            <span><span className="block font-medium">{title}</span><span className="block text-sm">{text}</span></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A conversation as the doctor has it (`practice/Thread.tsx`): the patient writes, the doctor asks to see something, the patient shares it until a time. */
export function DrawnConversation() {
  const { t, lang } = useI18n();
  return (
    <div role="img" aria-label={t('A conversation between a patient and a doctor: the patient writes, the doctor asks to see an X-ray, and the patient shares it until a day and an hour.')}
      className="leaf w-full max-w-[24rem] rotate-[0.6deg] rounded-lg px-4 pb-4 pt-4 text-[0.95rem]">
      <div className="rounded-lg border border-sheet-ink/15 px-3 py-2.5">
        <p className="flex items-center gap-2 font-medium"><VertebraMark />Sofia E.</p>
        <p className="mt-1">{t('A tooth on the lower left hurts with cold drinks, for a week now.')}</p>
      </div>
      <div className="mt-3 flex justify-end">
        <div className="max-w-[85%] rounded-xl rounded-br-md bg-sheet-ink/[0.07] px-3.5 py-2">
          <span className="block text-xs text-sheet-ink/60">{t('You asked to see')}</span>
          {t('A recent panoramic X-ray, if you have one.')}
        </div>
      </div>
      <div className="mt-3 rounded-lg border border-dashed border-accent-stamp/60 px-3 py-2.5">
        <p className="flex items-center gap-2 font-medium"><VertebraMark />Sofia E.</p>
        <p className="mt-1 text-sm text-sheet-ink/70">{t('Shared until {when}', { when: `${formatDayMonth('2027-03-14', screensIn(lang))}, 16:00` })}</p>
        <span className="mt-2 inline-block rounded border-[1.5px] border-sheet-ink/40 px-3 py-1 text-sm font-medium">{t('Open records')}</span>
      </div>
    </div>
  );
}

/** What a patient meets when a clinic's app sends them to Spine (`ConnectApp.tsx`): the app's name and a tick for each thing it asks for, one left unticked. */
export function ConsentCard() {
  const { t } = useI18n();
  const asks: Array<[string, boolean]> = [
    [t('Sign you in'), true],
    [t('Know your name and date of birth'), true],
    [t('See your allergies, medicines and conditions, as your emergency card has them'), false],
    [t('Send each visit’s documents to these records'), true],
  ];
  return (
    <div role="img" aria-label={t('What a patient sees when a clinic’s app asks to connect: a tick for each thing the app asks for, one of them left unticked, and Allow or Not now.')}
      className="leaf mx-auto w-full max-w-[26rem] rotate-[0.6deg] rounded-lg border-t-[3px] border-t-accent-stamp px-5 pb-4 pt-5">
      <p className="font-display text-xl leading-snug">{t('{app} wants to connect to your Spine', { app: 'Clinica Aurora' })}</p>
      <ul className="mt-4 border-b border-sheet-ink/15 text-[0.95rem]">
        {asks.map(([text, ticked]) => (
          <li key={text} className={`flex items-start gap-3 border-t border-sheet-ink/15 py-2.5 ${ticked ? '' : 'text-sheet-ink/50'}`}>
            <span className={`mt-0.5 grid h-[1.15rem] w-[1.15rem] shrink-0 place-items-center rounded-sm border-[1.5px] ${ticked ? 'border-accent-stamp bg-accent-stamp' : 'border-sheet-ink/35'}`}>
              {ticked && <svg viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="rgb(var(--sheet))" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 6.5l2.5 2.5 4.5-5.5" /></svg>}
            </span>
            <span>{text}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3.5 flex items-center gap-3 text-sm">
        <span className="rounded bg-accent-stamp px-4 py-1.5 font-medium text-snow">{t('Allow')}</span>
        <span className="rounded border-[1.5px] border-sheet-ink/40 px-3 py-1 font-medium">{t('Not now')}</span>
      </p>
    </div>
  );
}

/** Who can read what passes between a clinic's app and a person: the app writes and seals, Spine carries what it cannot open, the person's device opens it. */
export function WhereItGoes() {
  const { t } = useI18n();
  const arrow = <svg viewBox="0 0 40 12" className="mx-auto h-3 w-10 text-accent" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 6h34M30 1.5 36 6l-6 4.5" /></svg>;
  return (
    <div>
      <div className="grid overflow-hidden rounded-lg border border-ink/15 md:grid-cols-[1fr_13rem_1fr]">
        <div className="bg-sheet p-6 text-sheet-ink">
          <h3 className="font-display text-xl">{t('The clinic’s app')}</h3>
          <p className="mt-1 text-sm text-sheet-ink/65">{t('Signs people in, and seals each visit’s documents to the person’s key before it sends them.')}</p>
          <div aria-hidden="true" className="mt-5 grid gap-2.5">
            <span className="h-1.5 rounded-full bg-sheet-ink/15" /><span className="h-1.5 w-1/2 rounded-full bg-honey" /><span className="h-1.5 w-4/5 rounded-full bg-sheet-ink/15" />
          </div>
        </div>
        <div className="grid place-items-center border-y border-ink/15 bg-tint p-4 text-center md:border-x md:border-y-0">
          <div>
            {arrow}
            <p className="mt-2 font-medium">Spine</p>
            <p className="mt-1 text-sm leading-snug text-ink/65">{t('Carries it sealed, and counts it. It cannot open a visit.')}</p>
            <svg viewBox="0 0 110 62" className="mx-auto mt-3 h-14 w-24 text-ink" aria-hidden="true">
              <defs><pattern id="carried-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" stroke="currentColor" strokeWidth="1.6" /></pattern></defs>
              {[0, 1].map(i => <path key={i} d={vertebraPath(55 - (78 + i * 12) / 2, 4 + i * 28, 78 + i * 12, 22)} fill="url(#carried-hatch)" stroke="currentColor" strokeWidth="1.5" />)}
            </svg>
            {arrow}
          </div>
        </div>
        <div className="bg-paper p-6">
          <h3 className="font-display text-xl">{t('The person’s device')}</h3>
          <p className="mt-1 text-sm text-ink/65">{t('Opens the visit with their key and puts it with their records. They ticked what the app may have, and can end it.')}</p>
          <div aria-hidden="true" className="mt-5 grid gap-2.5">
            <span className="flex items-center gap-2"><VertebraMark className="h-[14px] w-[24px]" /><span className="h-1.5 w-2/5 rounded-full bg-honey" /></span>
            <span className="h-1.5 w-4/5 rounded-full bg-ink/15" /><span className="h-1.5 w-3/5 rounded-full bg-ink/15" />
          </div>
        </div>
      </div>
      <p className="mt-4 text-sm leading-relaxed text-ink/70">{t('The clinic’s own records go the same way: sealed on its staff’s devices with a key Spine never holds, and kept at Spine as pieces it cannot open.')}</p>
    </div>
  );
}
