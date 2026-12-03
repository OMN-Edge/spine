import { Link } from 'react-router-dom';
import { useBilling } from '../billing';
import { useI18n } from '../i18n';
import { useProfiles } from '../profiles';

/**
 * The account page's card for the people whose records the account keeps. On a plan for one person with more people kept (someone who left Family, or whose trial
 * ended), it says what that means and the two ways on: Family, to keep adding, or a grown-up among them taking their records over into an account of their own.
 */
export function PeopleView({ kept, limit }: { kept: number | null; limit: number | null }) {
  const { t, tn } = useI18n();
  const over = kept !== null && limit === 1 && kept > 1;
  return (
    <section className="bg-white border border-gray-200 rounded-lg p-5 mt-6">
      <h3 className="font-medium text-gray-900 mb-1">{t('People')}</h3>
      <p className="text-sm text-gray-500 mb-3">{t('Keep the records of someone you look after, such as a child or a parent, apart from your own.')}</p>
      {over && (
        <p className="text-sm text-gray-700 mb-3">
          {tn(kept, 'Your plan is for one person, and you keep the records of {n} person.', 'Your plan is for one person, and you keep the records of {n} people.')}{' '}
          {t('They all stay, with their records, but no one else can be added. To add more, change to Family; or a grown-up among them can take their records over into an account of their own, from their page.')}
        </p>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        {over && <Link to="/plans" className="text-brand-600 hover:underline">{t('See the Family plan')}</Link>}
        <Link to="/profiles" className="text-brand-600 hover:underline">{t('See and add people')}</Link>
      </div>
    </section>
  );
}

export default function PeopleCard() {
  const billing = useBilling();
  const { people } = useProfiles(true);
  const kept = people ? people.profiles.filter(p => !p.shared).length : null;
  return <PeopleView kept={kept} limit={billing?.people?.limit ?? null} />;
}
