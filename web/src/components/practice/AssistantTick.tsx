import { useI18n } from '../../i18n';

/**
 * Whether a link given to a doctor lets them ask Spine's assistant about what it holds: on by default, a tick the patient can take off. It is the
 * link's own "allow questions" (`allow_chat`): the assistant sees only what the link shares, and the questions are counted on the patient's account, as
 * any reader's do (docs/doctors.md).
 */
export default function AssistantTick({ name, checked, onChange }: { name: string; checked: boolean; onChange: (v: boolean) => void }) {
  const { t } = useI18n();
  return (
    <label className="mt-4 flex items-start gap-2 text-sm text-gray-800">
      <input type="checkbox" className="mt-1" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span>
        {t('Let {name} ask Spine’s assistant about these', { name })}
        <span className="block text-xs text-gray-500">{t('The assistant reads only what you share here. The questions are counted on your account, like any reader’s.')}</span>
      </span>
    </label>
  );
}
