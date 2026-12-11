import { useI18n } from '../i18n';
import { Link } from 'react-router-dom';
import { BUTTON, ExternalLink, P, PageIntro, PublicPage, Section, TextLink, usePublicOptions } from '../components/PublicPage';
import VertebraMark from '../components/VertebraMark';
import { SharedPage } from '../components/PublicDrawings';

/**
 * For the doctor a share link was sent to, and for the person about to send one: what arrives, and what can be relied on. The page a shared
 * view's footer leads to, and the door to whatever Spine later does for doctors, so it keeps its name and its place in the menu. Each answer
 * is what the shared page itself says or does (`PublicShareView.tsx`: read-only, the language of the documents, the original, the day it ends, what is
 * recorded of an opening) or what the help says of a link (`core/src/help.ts`, sharing); keep it true of the code. Under them, a practice on Spine
 * (docs/doctors.md): how a patient connects (always their move), who can read what, conversations, and opening one with its register step.
 */
export default function ForDoctors() {
  const { t } = useI18n();
  const options = usePublicOptions();
  const answers = [
    [t('No account, nothing to install'), t('The link opens in your browser, and you can only read. The key that opens it is in the link itself, so only someone who has the whole link can read it; if your patient approves each browser, the key comes to yours, sealed, once they do.')],
    [t('The documents in your language, the original a tap away'), t('Choose your language at the top of the page and the documents are shown in it. The translation is made by a machine and is not a certified one: the original document prevails, and you can show it at any time, with the scanned pages where your patient included them.')],
    [t('Only what your patient chose'), t('You see the documents they picked, until the day the link ends. They can end it sooner, and they may ask to approve your browser before it opens.')],
    [t('Your patient sees that you opened it'), t('The time, the country and which documents you open are recorded for them. Your address is not shown to them and is not recorded with it.')],
  ];
  return (
    <PublicPage options={options}>
      <PageIntro title={t('For doctors')}>
        {t('A patient sent you a link. It opens in your browser, with no account and nothing to install, and shows their documents in your language.')}
      </PageIntro>
      <div className="mx-auto grid max-w-6xl items-start gap-12 px-4 pb-16 pt-4 sm:px-6 lg:grid-cols-[minmax(0,26rem)_1fr] lg:gap-16">
        <figure>
          <SharedPage />
          <figcaption className="mt-4 text-center text-sm text-ink/60">{t('The page you open, here for a reader of Italian. The documents in it are invented.')}</figcaption>
        </figure>
        <dl className="max-w-xl space-y-7">
          {answers.map(([title, text]) => (
            <div key={title}>
              <dt className="font-display text-xl">{title}</dt>
              <dd className="mt-1.5 leading-relaxed text-ink/80">{text}</dd>
            </div>
          ))}
        </dl>
      </div>
      <Section title={t('A practice on Spine')} lead={t('With a practice, the patients who choose you can connect with you, write to you and share what you need to see. It sits beside your own records in one account, and it is free for doctors.')}>
        <p className="mt-2"><Link to="/practice" className={`inline-block ${BUTTON}`}>{t('Open a practice')}</Link></p>
      </Section>
      <Section title={t('A patient always makes the first move')}>
        <ol className="grid gap-8 sm:grid-cols-3">
          {[
            [t('They reach you'), t('They scan the code on your desk, open your profile, or send you a link. You cannot look a patient up.'), 'ahead'],
            [t('They say yes'), t('If you ask after reading their link, the request waits on their phone until they answer.'), 'waiting'],
            [t('They choose what you see'), t('Nothing, today’s visit for two hours, or the documents they pick for up to 30 days. They can end it at any moment.'), 'done'],
          ].map(([title, text, state]) => (
            <li key={title}>
              <VertebraMark state={state as 'ahead' | 'waiting' | 'done'} className="h-[16px] w-[28px]" />
              <h3 className="mt-3 font-display text-xl">{title}</h3>
              <p className="mt-1 leading-relaxed text-ink/80">{text}</p>
            </li>
          ))}
        </ol>
      </Section>
      <section data-rail={t('Who can read what')} className="bg-band text-band-fg">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:grid lg:grid-cols-12 lg:gap-x-10">
          <h2 className="font-display text-[clamp(1.7rem,3.2vw,2.4rem)] font-normal leading-[1.14] lg:col-span-4 lg:text-[1.9rem]">{t('Who can read what')}</h2>
          <div className="mt-4 max-w-2xl space-y-4 text-lg leading-relaxed lg:col-span-8 lg:mt-1">
            <p>{t('You read what a patient shares with you, for as long as they share it. Spine sees that a connection exists and when it was used, and nothing in it: what they share and what you write to each other is sealed on one device and opened on the other.')}</p>
            <p>{t('Ending access stops what comes next. What you read while you had it may already be in your notes.')}</p>
          </div>
        </div>
      </section>
      <Section title={t('Conversations')}>
        <P>{t('A patient you are connected with can write to you, and you to them. You can ask to see something; they choose what to share. You answer when you choose, and your profile says when that usually is.')}</P>
        <P>{t('A conversation is between the two of you. Spine’s assistant is not in it, and both of you see before the first message that it is not for emergencies.')}</P>
      </Section>
      <Section title={t('Opening a practice')}>
        <P>{t('You give your college membership certificate and your number in your college’s register. A person at Spine looks at both before the practice opens. Your profile links to your entry in the register, so a patient can look for themselves; the certificate is never shown to patients. Spine does not vouch for anyone.')}</P>
        <P>{t('Then a profile: your name and photo, what you practise, the languages you speak, when you answer, and the places you see patients, if you want to list them.')}</P>
      </Section>
      <Section title={t('Clinic apps that work with Spine')}>
        <P>{t('A clinic’s own app can let patients and doctors sign in with Spine. A patient ticks what it may have: their name, their allergies and medicines, the documents of each visit sent to their Spine, and a link to their records when they book an appointment, which opens two hours before it and ends two hours after. The app can also offer a patient a tick to connect with you on Spine.')}</P>
        <p className="mt-4"><ExternalLink href="/integrations">{t('The guide for clinic apps')}</ExternalLink></p>
      </Section>
      <Section title={t('What Spine is')}>
        <P>{t('Spine keeps a person’s medical records in one place that only they can open, shows a report in the reader’s language, and lets them share exactly what a doctor needs.')}</P>
        <P>{t('If you would like your patients to bring their records this way, you can point them to Spine.')}</P>
        <p className="mt-6"><TextLink to="/?ref=doctors">{t('Open the Spine front page')}</TextLink></p>
      </Section>
    </PublicPage>
  );
}
