import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { PROFILE_CHANGED, RECORDS_CHANGED } from '../core/client';

/**
 * Someone saved changes to the same records: another device of this account's, or someone let into them (a guardian's device works in them too). They are already merged into this device's records (a row's newest change wins, so
 * nothing either device did is lost), but what is on screen was read before: a reload shows them.
 */
export default function SyncNotice() {
  const { t } = useI18n();
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    const on = () => setChanged(true);
    // Other records were opened in their place (another person, or this one taken away): there is nothing of these to reload, and the strip
    // that says why stands alone (T-100).
    const off = () => setChanged(false);
    window.addEventListener(RECORDS_CHANGED, on);
    window.addEventListener(PROFILE_CHANGED, off);
    return () => { window.removeEventListener(RECORDS_CHANGED, on); window.removeEventListener(PROFILE_CHANGED, off); };
  }, []);
  if (!changed) return null;
  return (
    <div role="status" className="mb-4 rounded-lg border border-brand-200 bg-brand-50 p-4 text-sm text-brand-900">
      <p className="font-medium">{t('These records changed since you opened them')}</p>
      <p className="mt-1">{t('The changes are already on this device. Reload to see them.')}</p>
      <div className="mt-3">
        <button type="button" onClick={() => window.location.reload()} className="rounded bg-brand-600 px-3 py-1.5 font-medium text-white hover:bg-brand-700">{t('Reload')}</button>
      </div>
    </div>
  );
}
