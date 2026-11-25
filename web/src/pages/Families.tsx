import { useEffect, useState } from 'react';
import { PLANS } from 'spine-core/billing/plans';
import { api } from '../api';
import { useI18n } from '../i18n';
import { Closing, P, PageIntro, PublicPage, Section, TextLink, usePublicOptions, type PublicOptions } from '../components/PublicPage';
import { FamilySpines } from '../components/PublicDrawings';
import { vertebraPath } from '../components/vertebra';

/**
 * Spine for the people who look after others: a child, a parent, a partner. Every sentence is one SECURITY.md makes (M-48 for people and how many a plan keeps,
 * M-49 for letting others in, M-50 for children and sixteen, M-51 for eighteen, M-47 for the card) or a scenario holds (docs/scenarios.md,
 * section 15); keep it true of the code. Ages are the page's rule: the server cannot know them, so nothing here says it checks them.
 */
export default function Families() {
  const options = usePublicOptions();
  // The line about plans is shown where the family plan is on sale, which the server says with its prices.
  const [familyPlan, setFamilyPlan] = useState(false);
  useEffect(() => {
    if (options.billing) api.billing.pricing().then(p => setFamilyPlan(Boolean(p.enabled && p.family))).catch(() => {});
  }, [options.billing]);
  return <FamiliesPage options={options} familyPlan={familyPlan} />;
}

/** The page for what the server has said: drawn apart from the asking, so each answer can be drawn in a test. */
export function FamiliesPage({ options, familyPlan }: { options: PublicOptions; familyPlan: boolean }) {
  const { t } = useI18n();
  return (
    <PublicPage options={options}>
      <PageIntro title={t('Spine for families')}>
        {t('Most people who keep medical papers keep them for someone else too: a child, a parent, a partner. Spine keeps each person’s records apart, and lets you share the looking-after.')}
      </PageIntro>

      <figure className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="max-w-2xl"><FamilySpines /></div>
        <figcaption className="mt-2 max-w-2xl text-sm text-ink/60">{t('Each document is a vertebra on one person’s spine, and each person’s records are kept apart.')}</figcaption>
      </figure>

      <Section title={t('One account, several people')}>
        <P>{t('Add a person and their records start empty, with their own documents, search, share links and emergency card. Switch between them without typing your password again.')}</P>
        {familyPlan && (
          <P>
            {t('After the trial, keeping more than one person’s records needs the Family plan: up to {people} people, across up to {seats} accounts.', { people: PLANS.family.profiles, seats: PLANS.family.seats })}{' '}
            <TextLink to="/pricing#family">{t('Plans and prices')}</TextLink>
          </P>
        )}
      </Section>

      <Section title={t('A child’s records')} wide>
        <div className="max-w-2xl">
          <P>{t('Mark a person as a child you look after and give their birth date. It is sealed with their records, and Spine uses it only to know their age: whether they can have an account of their own yet, and when the records should become theirs.')}</P>
        </div>
        <AgeLine stops={[
          { age: t('From birth'), text: [
            t('You keep the records, and can let the other parent in.'),
          ] },
          { age: t('From sixteen'), text: [
            t('You can invite your child in as themselves, with an account of their own. Your invitation is your consent. They see their records as you do and can add to them.'),
            t('Until eighteen, nothing is hidden from the people who look after them.'),
          ] },
          { age: t('At eighteen'), text: [
            t('The records should be theirs. When they choose, they take them into their own account, under a new key. It cannot be undone, and only they can do it.'),
            t('The people who looked after them lose access: you are paused, and they decide whether you come back in; anyone else has to be invited again. An emergency card you made for them goes with them, and its printed code keeps working.'),
            t('If they have no account yet, the records stay with you until you invite them.'),
          ] },
        ]} />
      </Section>

      <Section title={t('Looking after them together')}>
        <P>{t('Let the other parent in with a code, as someone who can change the records, or let a grandparent only read them. They use their own account and see only that child’s records, never yours.')}</P>
        <P>{t('You can pause their access, or end it. Ending it gives the records a new key.')}</P>
        <P>{t('If you delete your account, everyone you let in loses the records too. Spine says so before you delete it.')}</P>
      </Section>

      {/* An adult's records have no ages to them: a person in the account (M-48), or their own account that lets this one in (M-49), which they can pause or end. */}
      <Section id="adult" title={t('A parent, or another adult')}>
        <P>{t('Keep their papers as a person in your account, as you would a child’s, without the ages: nothing changes hands.')}</P>
        <P>{t('Or they keep an account of their own and let you in with a code, to read or to change. They can pause it or end it whenever they like.')}</P>
      </Section>

      <Section title={t('A card, and a doctor, for each of them')}>
        <P>{t('Each person can have their own emergency card: allergies, medicines and who to call, for a school nurse or someone looking after them for the day.')}</P>
        <P>{t('Open a child’s records and share them as you would your own: their doctor sees only what you choose, for as long as you choose.')}</P>
        <p className="mt-6"><TextLink to="/how-it-works#card">{t('How the emergency card works')}</TextLink></p>
      </Section>

      <Closing options={options} title={t('See it with invented records first.')} />
    </PublicPage>
  );
}

/** A child's records across the ages that change who holds them: a sequence by age, so it is drawn as a line with its stops in order, and each age is said once, here. */
function AgeLine({ stops }: { stops: Array<{ age: string; text: string[] }> }) {
  return (
    <ol className="relative mt-10 grid gap-8 md:grid-cols-3 md:gap-6">
      <span aria-hidden="true" className="absolute left-[13px] top-2 bottom-2 w-1 rounded-sm bg-ink/15 md:left-0 md:right-0 md:top-[10px] md:bottom-auto md:h-1 md:w-auto" />
      {stops.map((stop, i) => (
        <li key={stop.age} className="relative pl-11 md:pl-0 md:pt-9">
          <svg viewBox="0 0 28 16" aria-hidden="true" className={`absolute left-0 top-1 h-4 w-7 md:top-0 ${i === stops.length - 1 ? 'text-accent' : 'text-ink/40'}`}><path d={vertebraPath(0, 0, 28, 16)} fill="currentColor" /></svg>
          <p className="font-display text-xl">{stop.age}</p>
          {stop.text.map(line => <p key={line} className="mt-2 max-w-sm leading-relaxed text-ink/75">{line}</p>)}
        </li>
      ))}
    </ol>
  );
}

