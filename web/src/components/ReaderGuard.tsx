import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../i18n';
import { personLabel, useReadingOnly } from '../profiles';

/**
 * A page that changes records (Upload, Review, the profile, share links), reached by its address while someone let in only to read has the
 * records open: it says so in place of its forms, which the menu already leaves out (T-90). Anyone else gets the page.
 */
export default function ReaderGuard({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const reading = useReadingOnly();
  if (!reading) return <>{children}</>;
  return (
    <div className="max-w-md mx-auto">
      <p className="text-gray-800">{t('You can read {name}’s records, not change them. {owner} keeps them.', { name: personLabel(reading.name, t), owner: reading.owner })}</p>
      <p className="mt-3 text-sm"><Link to="/" className="text-brand-600 hover:underline">{t('Timeline')}</Link></p>
    </div>
  );
}
