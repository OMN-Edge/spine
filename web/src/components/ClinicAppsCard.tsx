import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type ClinicApp } from '../api';
import { msg, useI18n } from '../i18n';

/** An app's state in words, the same on the account's card and on the apps' page. */
export const APP_STATE: Record<ClinicApp['state'], string> = { review: msg('Waiting for a person at Spine'), open: msg('Open: people can sign in to it'), declined: msg('Not open') };

/**
 * A way back to the apps a person registered (the review of 2026-12-11: the only way was a line at the end of another card, so a developer coming back to change an
 * app had to remember it). Like the Administration card under it, nothing is drawn for anyone else; someone with no app keeps that line.
 */
export default function ClinicAppsCard() {
  const { t } = useI18n();
  const [apps, setApps] = useState<ClinicApp[]>([]);
  useEffect(() => { api.apps.mine().then(r => setApps(r.apps)).catch(() => setApps([])); }, []);
  return <ClinicAppsList apps={apps} t={t} />;
}

export function ClinicAppsList({ apps, t }: { apps: ClinicApp[]; t: (text: string) => string }) {
  if (apps.length === 0) return null;
  return (
    <section className="bg-white border border-gray-200 rounded-lg p-5 mt-6">
      <h3 className="font-medium text-gray-900 mb-1">{t('Clinic apps')}</h3>
      <p className="text-sm text-gray-500 mb-3">{t('The apps you registered with Spine.')}</p>
      <ul className="mb-3 divide-y divide-gray-100">
        {apps.map(a => <li key={a.id} className="py-2 text-sm"><span className="text-gray-900">{a.name}</span> <span className="text-gray-500">{t(APP_STATE[a.state])}</span></li>)}
      </ul>
      <Link to="/clinic-apps" className="text-sm text-brand-600 hover:underline">{t('Open your clinic apps')}</Link>
    </section>
  );
}
