import { useI18n } from '../i18n';
import { P, PageIntro, PublicPage, Section, TextLink, usePublicOptions } from '../components/PublicPage';
import { SharedPage } from '../components/PublicDrawings';

/**
 * For the doctor a share link was sent to, and for the person about to send one: what arrives, and what can be relied on. The page a shared
 * view's footer leads to, and the door to whatever Spine later does for doctors, so it keeps its name and its place in the menu. Each answer
 * is what the shared page itself says or does (`PublicShareView.tsx`: read-only, the language of the documents, the original, the day it ends, what is
 * recorded of an opening) or what the help says of a link (`core/src/help.ts`, sharing); keep it true of the code.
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
      <Section title={t('What Spine is')}>
        <P>{t('Spine keeps a person’s medical records in one place that only they can open, shows a report in the reader’s language, and lets them share exactly what a doctor needs.')}</P>
        <P>{t('If you would like your patients to bring their records this way, you can point them to Spine.')}</P>
        <p className="mt-6"><TextLink to="/?ref=doctors">{t('Open the Spine front page')}</TextLink></p>
      </Section>
    </PublicPage>
  );
}
