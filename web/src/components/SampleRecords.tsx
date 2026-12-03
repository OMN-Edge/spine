import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { announceChange } from '../dataChanged';
import { useI18n } from '../i18n';

/**
 * Sample records (FR-ACC-03): invented documents to explore before uploading anything real. An account looks at them in the demo, in a tab
 * of its own (`DemoLink`), never in its own archive, where they would sit among real records, in its shares, exports and answers.
 * `Banner` is for an account that took them in before that: it says they are samples and takes them away in one step.
 */
export function useSampleRecords() {
  const [state, setState] = useState<{ loaded: boolean; processing: boolean } | null>(null);
  const refresh = useCallback(async () => { try { setState(await api.demo.state()); } catch { setState({ loaded: false, processing: false }); } }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  // While they are being set up, ask again, and tell the page when they are there.
  useEffect(() => {
    if (!state?.processing) return;
    const timer = window.setTimeout(async () => { await refresh(); announceChange(); }, 1500);
    return () => window.clearTimeout(timer);
  }, [state, refresh]);
  return { state, refresh };
}

/** The demo, opened in a new tab: the account's own records stay as they are in this one. */
export function DemoLink() {
  const { t } = useI18n();
  return (
    <div className="mt-6">
      <a href="/demo" target="_blank" rel="noopener" className="inline-block rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:border-brand-300">{t('Look around the demo first')}</a>
      <p className="mt-2 text-xs text-gray-500">{t('It opens in a new tab with invented records. Nothing from it comes into your account.')}</p>
    </div>
  );
}

export function SampleBanner({ processing, onChange }: { processing: boolean; onChange: () => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const remove = async () => {
    setBusy(true); setError('');
    try { await api.demo.remove(); announceChange(); onChange(); } catch (err) { setError(err instanceof Error ? err.message : t('Something went wrong. Try again.')); }
    setBusy(false);
  };
  return (
    <div role="status" className="mb-6 rounded-lg bg-brand-50 border border-brand-200 px-4 py-3 text-sm text-brand-900 flex flex-wrap items-center justify-between gap-3">
      <span>{processing ? t('Setting up the sample records…') : <><span className="sm:hidden">{t('Sample records, invented for trying Spine.')}</span><span className="hidden sm:inline">{t('These are sample records, invented for trying Spine. Nothing here is about a person.')}</span></>}</span>
      <span className="flex items-center gap-3">
        {error && <span className="text-red-700">{error}</span>}
        <button type="button" onClick={remove} disabled={busy || processing} className="shrink-0 text-brand-700 hover:underline font-medium disabled:opacity-50">{t('Remove the sample records')}</button>
      </span>
    </div>
  );
}
