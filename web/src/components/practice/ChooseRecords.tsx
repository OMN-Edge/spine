import type { ShareChoice } from '../../practice';
import { useI18n } from '../../i18n';
import { useFormat } from '../../format';

/**
 * A patient who shares more than one thing with the doctor now (today's visit and documents chosen for a month, say): each share, what it holds
 * and until when, for the doctor to choose which to open. One share opens with no choice.
 */
export default function ChooseRecords({ name, shares, onPick, onClose }: {
  name: string;
  shares: ShareChoice[];
  onPick: (grant: ShareChoice['grant']) => void;
  onClose: () => void;
}) {
  const { t, tn } = useI18n();
  const format = useFormat();
  const what = ({ what: w }: ShareChoice) => w === null ? t('Something they shared')
    : w.kind === 'documents' ? tn(w.count, '{n} chosen document', '{n} chosen documents')
      : w.kind === 'visit' ? t('Today’s visit') : t('Everything');
  return (
    <div role="group" aria-label={t('What {name} shares with you', { name })} className="rounded-lg border border-gray-200 bg-white">
      <p className="px-4 pt-3 text-sm text-gray-700">{t('More than one thing is shared with you now. Choose what to open.')}</p>
      <ul className="mt-2 divide-y divide-gray-100 border-t border-gray-100">
        {shares.map(s => (
          <li key={s.grant.share_id}>
            <button type="button" onClick={() => onPick(s.grant)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-gray-50">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-gray-900">{what(s)}</span>
                <span className="block text-xs text-gray-500">{t('Shared until {when}', { when: format.dateTime(s.grant.ends_at) })}</span>
              </span>
              <span aria-hidden="true" className="text-brand-700">→</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="border-t border-gray-100 px-4 py-2">
        <button type="button" onClick={onClose} className="text-sm text-gray-600 hover:underline">{t('Cancel')}</button>
      </div>
    </div>
  );
}
