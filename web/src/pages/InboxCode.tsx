import { PageIntro, P, PublicPage, Section, TextLink, usePublicOptions } from '../components/PublicPage';
import { useI18n } from '../i18n';

/**
 * What a phone's camera opens from the code a patient shows a clinic's software (docs/integrations.md): the code is for that software, which reads
 * what follows the `#` and never sends it here. A person who scanned it by mistake is told so, and nothing is done with it.
 */
export default function InboxCode() {
  const { t } = useI18n();
  const options = usePublicOptions();
  return (
    <PublicPage options={options}>
      <PageIntro title={t('A code for a clinic’s software')}>
        {t('This code connects a clinic’s software to someone’s Spine, so the clinic can send them each visit’s documents. It is meant to be scanned by that software at the desk, not by a phone.')}
      </PageIntro>
      <Section title={t('If you scanned it by mistake')}>
        <P>{t('Nothing happened: this page does nothing with the code. Tell the person who showed it to you; they can disconnect it in Spine.')}</P>
        <p className="mt-6"><TextLink to="/for-doctors">{t('Spine for doctors and clinics')}</TextLink></p>
      </Section>
    </PublicPage>
  );
}
