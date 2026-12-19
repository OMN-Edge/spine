import { useI18n } from '../../i18n';
import { useScreenOn } from '../../screen-on';
import CardQr from '../CardQr';
import Modal from '../Modal';

/**
 * A practice's code alone on the whole screen, for a doctor who holds their phone out to a patient (the review of 2026-12-11: on a phone the
 * code was a small picture under the list, and the only thing to do with it was print). White in both themes, as a scanner needs; the screen
 * stays on while it is shown; a press anywhere, Escape or Close ends it. It is the browser's own dialog, so the app's bar and the assistant's
 * button are under it.
 */
export default function CodeScreen({ name, practises, address, code, onClose }: { name: string; practises: string; /** What the code holds: the profile's address with the key's print. */ address: string; code: string; onClose: () => void }) {
  const { t } = useI18n();
  useScreenOn(true);
  return (
    <Modal onClose={onClose} label={t('Your practice’s code')} className="m-0 h-full max-h-none w-full max-w-none bg-snow p-0 text-center text-sheet-ink">
      {/* The whole screen closes it: the doctor is holding the phone out, not aiming at a button. */}
      <div onClick={onClose} className="flex min-h-full flex-col items-center justify-center gap-4 px-6 py-8">
        <div>
          <p className="font-display text-3xl">{name}</p>
          {practises && <p className="mt-1 font-mono text-sm opacity-70">{practises}</p>}
        </div>
        <CardQr text={address} label={t('Your practice’s code')} className="h-[min(86vw,60vh)] w-[min(86vw,60vh)]" />
        <div>
          <p className="font-mono text-sm">{t('Scan with Spine to connect')}</p>
          {code && <p className="mt-1 font-mono text-xs opacity-70">{t('Key code {code}', { code })}</p>}
        </div>
        {/* Its press reaches the screen around it, which closes. */}
        <button type="button" className="rounded border border-sheet-ink/30 px-4 py-2 text-sm">{t('Close')}</button>
      </div>
    </Modal>
  );
}
