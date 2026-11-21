import { useI18n } from '../i18n';
import { P, PageIntro, PublicPage, TextLink, usePublicOptions } from '../components/PublicPage';

/**
 * Where a doctor who opened a shared page lands from its footer: what Spine is from their side, and a way to tell their patients about it.
 * The visit is counted as coming from a doctor (`ref=doctors`) if it goes on to a sign-up, a count a day on the server and never who.
 */
export default function ForDoctors() {
  const { t } = useI18n();
  const options = usePublicOptions();
  return (
    <PublicPage options={options}>
      <PageIntro title={t('For doctors')}>
        {t('Your patient shared their records with you through Spine. They chose what you can see and for how long, and you needed no account.')}
      </PageIntro>
      <div className="mx-auto max-w-6xl px-4 pb-20 pt-4 sm:px-6">
        <div className="max-w-2xl">
          <P>{t('Spine keeps a person’s medical records in one place that only they can open, shows a report in the reader’s language, and lets them share exactly what a doctor needs.')}</P>
          <P>{t('If you would like your patients to bring their records this way, you can point them to Spine.')}</P>
          <p className="mt-6"><TextLink to="/?ref=doctors">{t('Open the Spine front page')}</TextLink></p>
        </div>
      </div>
    </PublicPage>
  );
}
