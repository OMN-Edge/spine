import { useState } from 'react';
import type { ReactNode } from 'react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { Actions, PublicPage, Section, TextLink, usePublicOptions } from '../components/PublicPage';
import { EmergencyCardDrawing, FamilySpines, ReadingPaper, SealDiagram, StepVertebra, TranslationDrawing, WhoCanSee } from '../components/PublicDrawings';

/**
 * What a signed-out visitor sees at `/`: what Spine does with their own records, how they are protected and who can see what, before they
 * are asked for anything, and then what it does for the people they look after. The first step it offers is the demo, which needs no
 * account. Every claim here is one SECURITY.md or the README makes (M-34 to M-38 for the sealing, M-35 for the relay, M-36 for shares, M-47
 * for the card, M-48 to M-51 for the people an account looks after); change one only together with the document it comes from.
 */
export default function Landing() {
  const { t } = useI18n();
  const options = usePublicOptions();
  const open = options.registration !== 'operator';

  return (
    <PublicPage options={options}>
      <section id="top" data-rail={t('Spine, home')}>
        <div className="mx-auto grid max-w-6xl items-center gap-14 px-4 pb-20 pt-12 sm:px-6 sm:pt-16 lg:grid-cols-[1fr_1.05fr]">
          <div>
            <h1 className="max-w-xl font-display text-[clamp(2.3rem,4.4vw,3.6rem)] font-normal leading-[1.1] tracking-[-0.015em]">
              {t('All your medical records, in one place only you can open.')}
            </h1>
            <p className="mt-7 max-w-xl text-lg leading-relaxed text-ink/75">
              {t('Spine keeps your scans, results and letters, reads out the dates, values and doctors in them, and lets you show a doctor exactly what you choose, for as long as you choose.')}
            </p>
            <p className="mt-5 max-w-xl text-lg font-medium leading-snug text-ink">
              {t('Your records, in any doctor’s language.')} <TextLink to="/for-doctors">{t('For doctors')}</TextLink>
            </p>
            <p className="mt-4 max-w-xl text-sm leading-relaxed text-ink/60">
              {t('Spine is software for keeping, organising and sharing your own documents. It does not diagnose and does not give medical advice.')}
            </p>
            <Actions options={options} className="mt-9" />
            {options.waitlist && !open && <Waitlist />}
            {options.instance === 'private' && <p className="mt-4 text-sm text-ink/60">{t('This is a private Spine. Accounts are approved by its administrator.')}</p>}
          </div>
          <ReadingPaper />
        </div>
      </section>

      <section id="for-doctors" data-rail={t('For doctors')} className="border-t border-ink/15">
        <div className="mx-auto max-w-6xl px-4 py-24 sm:px-6">
          <h2 className={H2}>{t('A report from home, read by a doctor abroad')}</h2>
          <p className="mt-5 max-w-2xl text-lg leading-relaxed text-ink/75">{t('A letter from a clinic abroad, read in your language. Years of records from many doctors, sorted in one place.')}</p>
          <div className="mt-12"><TranslationDrawing /></div>
          <p className="mt-7 max-w-2xl text-sm leading-relaxed text-ink/60">{t('Translations help a doctor read your history. They are not certified translations.')} <TextLink to="/for-doctors">{t('How a doctor sees it')}</TextLink></p>
        </div>
      </section>

      <section id="how-it-works" data-rail={t('How it works')} className="border-t border-ink/15">
        <div className="mx-auto max-w-6xl px-4 py-24 sm:px-6">
          <h2 className={`${H2} max-w-2xl`}>{t('From a folder of papers to records you can find, check and share')}</h2>
          <ol className="mt-14 max-w-3xl">
            <Step n={1} title={t('Add what you have')}>
              {t('Upload PDFs and Word files, or photograph paper with your phone. A file that holds several documents is split into them, and you check the split.')}
            </Step>
            <Step n={2} title={t('Check what was read')}>
              {t('Every date, value and doctor links back to the page it came from. Anything uncertain is marked for you to check, and what you correct stays corrected.')}
            </Step>
            <Step n={3} title={t('Share what a doctor needs')} last>
              {t('Send a link to the documents you choose. The doctor needs no account, and the link ends when you say, or sooner if you end it.')}
            </Step>
          </ol>
          <p className="mt-12"><TextLink to="/how-it-works">{t('Everything Spine does')}</TextLink></p>
        </div>
      </section>

      <section id="protection" data-rail={t('Protection')} className="scroll-mt-4 border-t border-ink/15">
        <div className="mx-auto max-w-6xl px-4 py-24 sm:px-6">
          <h2 className={`${H2} max-w-2xl`}>{t('Built so that only you can read your records')}</h2>
          <div className="mt-12"><SealDiagram /></div>
          <dl className="mt-16 grid gap-x-16 md:grid-cols-2">
            <Point title={t('Sealed on your device')}>{t('Your records are read, searched and kept in your browser. The keys that open them are made there, from your password. The server stores them only as sealed pieces it cannot open.')}</Point>
            <Point title={t('You decide what a doctor sees')}>{t('A share link covers what you pick: everything, a tag, a few documents or a date range. It ends when you say, you can revoke it at any time, and the server never holds a key that opens it.')}</Point>
            <Point title={t('AI you can check')}>{t('Every value it reads links back to the page it came from. Anything it is unsure of is marked for you to check, and what you correct stays corrected.')}</Point>
            <Point title={t('Careful with what leaves')}>{t('To read and sort documents, their text is sent to an AI model through a relay that does not store or log it. Images of your pages are sent only where image reading has been switched on.')}</Point>
          </dl>
          <div className="mt-6 max-w-3xl border-l-[3px] border-accent-stamp py-1 pl-6">
            <h3 className="font-display text-xl">{t('Checked on every change, reviewed before every release')}</h3>
            <p className="mt-2 leading-relaxed text-ink/75">{t('Security is part of how Spine is built and shipped: automated security checks on every change, and a review against the OWASP standards before every release, for the attacks that matter to medical records: man-in-the-middle, account takeover, cross-site scripting, insecure direct object references, prompt injection and more.')}</p>
            <p className="mt-3"><TextLink to="/security-checks">{t('Security in every release')}</TextLink></p>
          </div>
          <p className="mt-10"><TextLink to="/protection">{t('How your records are protected, in full')}</TextLink></p>
        </div>
      </section>

      <section id="who-can-see" data-rail={t('Who can see what')} className="bg-band text-band-fg">
        <div className="mx-auto max-w-6xl px-4 py-24 sm:px-6">
          <h2 className={H2}>{t('Who can see what')}</h2>
          <p className="mt-3 text-lg text-band-fg/75">{t('Plainly, with nothing left out.')}</p>
          <div className="mt-12"><WhoCanSee /></div>
        </div>
      </section>

      <section id="families" data-rail={t('Families')} className="bg-tint">
        <div className="mx-auto grid max-w-6xl items-center gap-14 px-4 py-24 sm:px-6 lg:grid-cols-[1fr_1.05fr]">
          <div>
            <h2 className={H2}>{t('Records for the people you look after')}</h2>
            <p className="mt-5 max-w-xl text-lg leading-relaxed text-ink/75">{t('A child’s records, or an ageing parent’s, kept apart from your own, each with a key of its own.')}</p>
            <ul className="mt-8 border-b border-ink/15">
              <Bullet>{t('Let the other parent in, as someone who can change the records, or let someone only read them.')}</Bullet>
              <Bullet>{t('From sixteen, a child can have an account of their own, at your invitation.')}</Bullet>
              <Bullet>{t('At eighteen, they can take their records into their own account, and decide who keeps seeing them.')}</Bullet>
            </ul>
            <p className="mt-8"><TextLink to="/families">{t('Spine for families')}</TextLink></p>
          </div>
          <figure>
            <FamilySpines />
            <figcaption className="mt-2 text-sm text-ink/60">{t('Each document is a vertebra on one person’s spine, and each person’s records are kept apart.')}</figcaption>
          </figure>
        </div>
      </section>

      <section id="emergency-card" data-rail={t('Emergency card')}>
        <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 py-24 sm:px-6 md:grid-cols-[1fr_auto]">
          <div className="max-w-2xl">
            <h2 className={H2}>{t('A card for when you cannot speak for yourself')}</h2>
            <p className="mt-5 text-lg leading-relaxed text-ink/75">
              {t('Write down allergies, medicines and who to call, and print it the size of a bank card. Anyone who scans its code can read it, with no account, and you are told when it is opened. Each person you look after can have one.')}
            </p>
          </div>
          <EmergencyCardDrawing />
        </div>
      </section>

      <Section title={t('What Spine is, and what it is not')}>
        <p className="leading-relaxed text-ink/80">
          {t('Spine helps you keep, read and share your records. It does not diagnose and does not give medical advice. Its AI reads your documents and can be wrong, which is why every value shows where it came from and you can correct it.')}
        </p>
        <p className="mt-6"><TextLink to="/purpose">{t('What Spine is for')}</TextLink></p>
      </Section>

      <section className="border-t border-ink/15">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-8 px-4 py-20 sm:px-6 lg:flex-row lg:items-end">
          <h2 className="max-w-xl font-display text-[clamp(2.1rem,4.2vw,3.2rem)] font-normal leading-[1.1] tracking-[-0.012em]">{t('Start with your own records.')}</h2>
          <Actions options={options} />
        </div>
      </section>
    </PublicPage>
  );
}

const H2 = 'max-w-3xl font-display text-[clamp(1.8rem,3.4vw,2.7rem)] font-normal leading-[1.14] tracking-[-0.01em]';

/** Asking to be told when Spine opens, while accounts cannot yet be made. An address and the day are kept, for that and nothing else. */
function Waitlist() {
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'failed'>('idle');
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setState('sending');
    try { await api.waitlist(email, new URLSearchParams(window.location.search).get('ref') ?? undefined); setState('done'); } catch { setState('failed'); }
  };
  if (state === 'done') return <p className="mt-6 text-sm text-ink/70">{t('Thank you. We will write once, when Spine opens.')}</p>;
  return (
    <form onSubmit={e => void send(e)} className="mt-6 max-w-md">
      <label className="block text-sm font-medium" htmlFor="waitlist-email">{t('Tell me when Spine opens')}</label>
      <div className="mt-2 flex gap-2">
        <input id="waitlist-email" type="email" required autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} className="min-w-0 flex-1 rounded border border-ink/25 bg-transparent px-4 py-2" />
        <button type="submit" disabled={state === 'sending'} className="rounded bg-ink px-5 py-2 font-medium text-paper hover:bg-accent disabled:opacity-50">{t('Notify me')}</button>
      </div>
      <p className="mt-2 text-xs text-ink/60">{t('We keep your address only to write to you when Spine opens. Ask us and we remove it.')}</p>
      {state === 'failed' && <p role="alert" className="mt-2 text-sm text-red-700">{t('That address could not be saved. Check it and try again.')}</p>}
    </form>
  );
}

/** One step of the three a person takes, in order: the numbers are the order, each in a vertebra, joined by the disc between them. */
function Step({ n, title, children, last = false }: { n: number; title: string; children: ReactNode; last?: boolean }) {
  return (
    <li className={`relative grid grid-cols-[58px_1fr] gap-5 sm:grid-cols-[76px_1fr] sm:gap-7 ${last ? '' : 'pb-12'}`}>
      <span><StepVertebra n={n} /></span>
      {/* The spine runs on from one vertebra to the next, down the middle of the column they sit in. */}
      {!last && <span aria-hidden="true" className="absolute bottom-1 left-[27px] top-[40px] w-1 rounded-sm bg-ink/15 sm:left-[36px] sm:top-[52px]" />}
      <div>
        <h3 className="font-display text-xl">{title}</h3>
        <p className="mt-2 max-w-xl leading-relaxed text-ink/70">{children}</p>
      </div>
    </li>
  );
}

/** One of the four ways records are protected: a short title and what it means. */
function Point({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-t border-ink/15 pb-9 pt-5">
      <dt className="font-display text-xl">{title}</dt>
      <dd className="mt-2 leading-relaxed text-ink/70">{children}</dd>
    </div>
  );
}

function Bullet({ children }: { children: ReactNode }) {
  return <li className="border-t border-ink/15 py-3.5 leading-relaxed text-ink/75">{children}</li>;
}
