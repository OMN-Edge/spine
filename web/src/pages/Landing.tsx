import { useState } from 'react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { Actions, Closing, PublicPage, TextLink, usePublicOptions } from '../components/PublicPage';
import { EmergencyCardDrawing, FamilySpines, ReadingPaper, SealDiagram, ShareSlip, ValueOverYears } from '../components/PublicDrawings';

/**
 * What a signed-out visitor sees at `/`: a paper read in another language, then one picture and one sentence for each thing Spine does with
 * their records (finding one again, showing a doctor some of them, keeping them sealed, keeping other people's apart), each leading to the
 * page that says the rest. The first step it offers is the demo, which needs no account. Every claim here is one SECURITY.md or the README
 * makes (the README for the reading, the search and the chart against the printed range; M-34 to M-38 for the sealing, M-36 for shares, M-47
 * for the card, M-48 to M-51 for the people an account looks after); change one only together with the document it comes from.
 */
export default function Landing() {
  const { t } = useI18n();
  const options = usePublicOptions();
  const open = options.registration !== 'operator';

  return (
    <PublicPage options={options}>
      <section id="top" data-rail={t('Spine, home')}>
        <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 pb-16 pt-10 sm:px-6 sm:pb-20 sm:pt-16 lg:grid-cols-[1fr_1.05fr] lg:gap-14">
          <div>
            <h1 className="max-w-xl font-display text-[clamp(2.3rem,4.4vw,3.6rem)] font-normal leading-[1.1] tracking-[-0.015em]">
              {t('All your medical records, in one place only you can open.')}
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-ink/75">
              {t('Add a scan, a result or a letter, from home or from abroad. Spine reads out what is in it, in your language or in your doctor’s.')}
            </p>
            <p className="mt-4 max-w-xl text-sm leading-relaxed text-ink/60">
              {t('Spine is software for keeping, organising and sharing your own documents. It does not diagnose and does not give medical advice.')}
            </p>
            <Actions options={options} className="mt-8" />
            {options.waitlist && !open && <Waitlist />}
            {options.instance === 'private' && <p className="mt-4 text-sm text-ink/60">{t('This is a private Spine. Accounts are approved by its administrator.')}</p>}
          </div>
          <ReadingPaper />
        </div>
      </section>

      <section id="finding" data-rail={t('Finding')} className="scroll-mt-4 border-t border-ink/15">
        <div className={`${ROW} lg:grid-cols-[0.8fr_1.2fr]`}>
          <div>
            <h2 className={H2}>{t('Find it again, years later')}</h2>
            <p className={LEAD}>{t('Every document by date, every word searchable, and each test charted against the range printed on its own report.')}</p>
            <p className="mt-7"><TextLink to="/how-it-works">{t('How Spine works')}</TextLink></p>
          </div>
          <ValueOverYears />
        </div>
      </section>

      <section id="sharing" data-rail={t('Sharing')} className="scroll-mt-4 border-t border-ink/15">
        <div className={`${ROW} lg:grid-cols-[1.05fr_1fr]`}>
          <div className="lg:order-2">
            <h2 className={H2}>{t('Show a doctor only what you choose')}</h2>
            <p className={LEAD}>{t('A link to the documents you pick, or to one episode of care, read in the doctor’s language. It ends when you say.')}</p>
            <p className="mt-7"><TextLink to="/for-doctors">{t('How a doctor sees it')}</TextLink></p>
          </div>
          <ShareSlip />
        </div>
      </section>

      <section id="protection" data-rail={t('Protection')} className="scroll-mt-4 border-t border-ink/15">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-24">
          <h2 className={H2}>{t('Only you can open it')}</h2>
          <div className="mt-10"><SealDiagram /></div>
          <p className="mt-10 flex flex-col gap-x-10 gap-y-4 sm:flex-row sm:flex-wrap">
            <TextLink to="/protection">{t('How your records are protected')}</TextLink>
            <TextLink to="/protection#who-can-see">{t('Who can see what')}</TextLink>
            <TextLink to="/security-checks">{t('Security checks')}</TextLink>
          </p>
        </div>
      </section>

      <section id="families" data-rail={t('Families')} className="scroll-mt-4 bg-tint">
        <div className={`${ROW} lg:grid-cols-[1fr_1.05fr]`}>
          <div>
            <h2 className={H2}>{t('For the people you look after')}</h2>
            <p className={LEAD}>{t('A child’s records, or an ageing parent’s, kept apart from your own, each with a key of its own.')} {t('And a card for emergencies, for each of them.')}</p>
            <p className="mt-7 flex flex-col gap-x-10 gap-y-4 sm:flex-row sm:flex-wrap">
              <TextLink to="/families">{t('Spine for families')}</TextLink>
              <TextLink to="/how-it-works#card">{t('The emergency card')}</TextLink>
            </p>
            <div className="mt-10 max-w-[15rem]"><EmergencyCardDrawing /></div>
          </div>
          <FamilySpines />
        </div>
      </section>

      <Closing options={options} title={t('See it with invented records first.')} />
    </PublicPage>
  );
}

const H2 = 'max-w-3xl font-display text-[clamp(1.8rem,3.4vw,2.7rem)] font-normal leading-[1.14] tracking-[-0.01em]';
const LEAD = 'mt-5 max-w-xl text-lg leading-relaxed text-ink/75';
/** A section of the page: its heading and sentence beside its picture, one above the other on a phone. */
const ROW = 'mx-auto grid max-w-6xl items-center gap-10 px-4 py-16 sm:px-6 sm:py-24 lg:gap-14';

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
