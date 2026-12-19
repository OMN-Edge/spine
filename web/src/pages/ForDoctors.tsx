import { useI18n } from '../i18n';
import { Link } from 'react-router-dom';
import { BUTTON, P, PageIntro, PublicPage, Section, TextLink, usePublicOptions } from '../components/PublicPage';
import VertebraMark from '../components/VertebraMark';
import { SharedPage } from '../components/PublicDrawings';
import { ConnectChoice, DeskSign, DrawnConversation } from '../components/PracticeDrawings';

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
      <Section title={t('A practice on Spine')}>
        <div className="grid items-start gap-10 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div>
            <p className="text-lg leading-relaxed text-ink/70">{t('With a practice, the patients who choose you can connect with you, write to you and share what you need to see. It sits beside your own records in one account, and it is free for doctors.')}</p>
            <p className="mt-6"><Link to="/practice" className={`inline-block ${BUTTON}`}>{t('Open a practice')}</Link></p>
          </div>
          <figure>
            <DeskSign />
            <figcaption className="mt-4 text-center text-sm text-ink/60">{t('Your sign for the desk.')}</figcaption>
          </figure>
        </div>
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
        <figure className="mt-10">
          <ConnectChoice />
          <figcaption className="mt-4 text-sm text-ink/60">{t('What your patient chooses, on their phone.')}</figcaption>
        </figure>
      </Section>
      <section data-rail={t('Write to each other')} className="bg-band text-band-fg">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:grid lg:grid-cols-12 lg:gap-x-10">
          <h2 className="font-display text-[clamp(1.7rem,3.2vw,2.4rem)] font-normal leading-[1.14] lg:col-span-4 lg:text-[1.9rem]">{t('Write to each other')}</h2>
          <div className="mt-6 grid items-start gap-10 lg:col-span-8 lg:mt-1 md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
            <ul className="space-y-4 text-lg leading-relaxed">
              <li>{t('Only the two of you read it: sealed on one device, opened on the other. Spine sees that you are connected and when, and nothing in it.')}</li>
              <li>{t('You can ask to see something; your patient chooses what to share, and until when.')}</li>
              <li>{t('It is not for emergencies, and Spine’s assistant is not in it.')}</li>
              <li className="text-base opacity-80">{t('Ending access stops what comes next. What you read while you had it may already be in your notes.')}</li>
            </ul>
            <DrawnConversation />
          </div>
        </div>
      </section>
      <Section title={t('Opening a practice')}>
        <ol className="grid gap-8 sm:grid-cols-3">
          {[
            [t('Your certificate and number'), t('Your college membership certificate and your number in its register. The certificate is never shown to patients.')],
            [t('A person at Spine checks'), t('Both are looked at before the practice opens. Your profile links to your entry in the register, so a patient can look for themselves. Spine does not vouch for anyone.')],
            [t('Your profile and your sign'), t('Your name and photo, what you practise, the languages you speak, when you answer, and where you see patients if you want to list them.')],
          ].map(([title, text], i) => (
            <li key={title}>
              <p className="font-mono text-sm text-ink/50">{i + 1}</p>
              <h3 className="mt-2 font-display text-xl">{title}</h3>
              <p className="mt-1 leading-relaxed text-ink/80">{text}</p>
            </li>
          ))}
        </ol>
      </Section>
      <Section title={t('Clinic apps that work with Spine')}>
        <P>{t('A clinic’s own app can let patients and doctors sign in with Spine, send each visit’s documents to the patient’s Spine, and offer a patient a tick to connect with you.')}</P>
        <p className="mt-4"><TextLink to="/developers">{t('For clinic app developers')}</TextLink></p>
      </Section>
      <Section title={t('What Spine is')}>
        <P>{t('Spine keeps a person’s medical records in one place that only they can open, shows a report in the reader’s language, and lets them share exactly what a doctor needs.')}</P>
        <P>{t('If you would like your patients to bring their records this way, you can point them to Spine.')}</P>
        <p className="mt-6"><TextLink to="/?ref=doctors">{t('Open the Spine front page')}</TextLink></p>
      </Section>
    </PublicPage>
  );
}
