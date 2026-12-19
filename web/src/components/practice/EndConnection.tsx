import { useI18n } from '../../i18n';
import { action } from '../buttons';

/**
 * The doctor ends a connection (SECURITY.md M-60): the second step, after the quiet "End the connection" in the conversation's header, saying
 * what it does before it is done. A connection the doctor ended stays ended: the patient cannot connect again on their own.
 */
export default function EndConnection({ busy, onEnd, onCancel }: { busy: boolean; onEnd: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  return (
    <div className="border-b border-gray-100 px-4 py-3">
      <p className="text-sm text-gray-800">{t('The patient will no longer be able to write to you, and Open records will no longer open what they shared. The links themselves stop opening the next time the patient opens Spine, when their device ends them. They cannot connect with you again. What was written stays here for you to read.')}</p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button type="button" disabled={busy} onClick={onEnd} className={action({ kind: 'danger', size: 'sm' })}>{t('End the connection')}</button>
        <button type="button" onClick={onCancel} className="text-sm text-gray-600 hover:underline">{t('Cancel')}</button>
      </div>
    </div>
  );
}
