import { useState } from 'react';
import type { CardContent } from 'spine-core/emergency';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { copyLink, savePicture } from '../share-link';
import { drawLockPicture, LOCK_DEFAULT, lockLines, lockStamp, madeOf, type LockLine } from '../lock-picture';

const TICKS_KEY = 'spine.lock-lines';
const MADE_KEY = 'spine.lock-made';
const read = <T,>(key: string, fallback: T): T => { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) as T : fallback; } catch { return fallback; } };
const write = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* remembered for this visit only */ } };

/**
 * The card on the phone itself (T-58, DESIGN-6 section 4; the owner chose this over a wallet pass, which needs the phone unlocked). Two things:
 * the phone's own emergency page, which a helper can open on a locked phone, with the steps for an iPhone and for Android and the card's text to
 * paste in; and a picture for the lock screen, made on this device from the lines the owner ticks. Nothing is sent anywhere.
 */
export default function LockScreen({ card, text, code }: { card: CardContent; text: string; code: string | null }) {
  const { t } = useI18n();
  const format = useFormat();
  const [ticked, setTicked] = useState<LockLine[]>(() => read(TICKS_KEY, LOCK_DEFAULT));
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [made, setMade] = useState<{ on: string; stamp: string } | null>(() => { const kept = read<{ on: string; stamp: string } | null>(MADE_KEY, null); const mark = madeOf(kept); if (mark !== kept) write(MADE_KEY, mark); return mark; });
  const labels = { allergies: t('Allergies'), contact: t('Contact'), medications: t('Medications'), conditions: t('Conditions'), blood: t('Blood type') };
  const lines = lockLines(card, ticked, labels);
  const withCode = ticked.includes('code') && !!code;
  const stamp = lockStamp(card.name, lines, withCode ? code : null);
  const toggle = (line: LockLine) => setTicked(prev => { const next = prev.includes(line) ? prev.filter(x => x !== line) : [...prev, line]; write(TICKS_KEY, next); return next; });

  const save = async () => {
    setBusy(true); setFailed(false);
    try {
      const ratio = window.devicePixelRatio || 1;
      const blob = await drawLockPicture({
        width: Math.round(window.screen.width * ratio), height: Math.round(window.screen.height * ratio),
        heading: t('Emergency card'), name: card.name, lines, code: withCode ? code : null, codeLine: t('Scan with a phone’s camera for the full card'),
      });
      if (!await savePicture(new File([blob], 'spine-emergency-card.png', { type: 'image/png' }))) return;
      const record = { on: new Date().toISOString(), stamp };
      write(MADE_KEY, record); setMade(record);
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  const tick = (line: LockLine, label: string, disabled = false) => (
    <label key={line} className={`flex items-center gap-2 text-sm ${disabled ? 'text-gray-500' : 'text-gray-700'}`}>
      <input type="checkbox" disabled={disabled} checked={ticked.includes(line) && !disabled} onChange={() => toggle(line)} />{label}
    </label>
  );

  return (
    <section className="bg-white border border-gray-200 rounded-lg p-5 mt-6">
      <h2 className="font-medium text-gray-900 mb-1">{t('On your phone’s lock screen')}</h2>

      <h3 className="mt-3 text-sm font-medium text-gray-800">{t('The phone’s own emergency page')}</h3>
      <p className="text-xs text-gray-500 mt-1">{t('A helper can open it on a locked phone, without you.')}</p>
      <div className="mt-2 grid gap-3 sm:grid-cols-2 text-sm text-gray-700">
        <div><p className="font-medium">iPhone</p><ol className="list-decimal pl-5 text-xs text-gray-600 space-y-0.5"><li>{t('Open Health, then your picture, then Medical ID.')}</li><li>{t('Press Edit and paste the card’s text into Medical Notes.')}</li><li>{t('Turn on Show When Locked.')}</li></ol></div>
        <div><p className="font-medium">Android</p><ol className="list-decimal pl-5 text-xs text-gray-600 space-y-0.5"><li>{t('Open Settings, then Safety and emergency, then Medical information.')}</li><li>{t('Paste the card’s text into the notes.')}</li><li>{t('Let it show on the lock screen, where the phone asks.')}</li></ol></div>
      </div>
      <button type="button" className="mt-2 text-sm text-brand-600 hover:underline" onClick={() => void copyLink(text).then(ok => setCopied(ok))}>{copied ? t('Copied') : t('Copy the card’s text')}</button>

      <h3 className="mt-5 text-sm font-medium text-gray-800">{t('A picture for the lock screen')}</h3>
      <p className="text-xs text-gray-500 mt-1">{t('Your name is always on it. Anyone who sees your phone sees these lines.')}</p>
      <div className="mt-2 grid grid-cols-2 gap-1">
        {tick('allergies', t('Allergies'))}{tick('contact', t('Contact'))}{tick('code', t('The code that opens the card'), !code)}
        {tick('medications', t('Medications'))}{tick('conditions', t('Conditions'))}{tick('blood', t('Blood type'))}
      </div>
      <button type="button" disabled={busy} onClick={() => void save()} className="mt-3 rounded border border-gray-300 px-4 py-1.5 text-sm text-gray-800 hover:bg-gray-50 disabled:opacity-50">{t('Save the picture')}</button>
      {failed && <p role="alert" className="mt-2 text-xs text-red-700">{t('The picture could not be made. Try again.')}</p>}
      {made && made.stamp !== stamp && <p role="status" className="mt-2 text-xs text-amber-800">{t('Your lock-screen picture is from {date} and the card has changed since. Make it again.', { date: format.date(made.on) })}</p>}
      <ol className="mt-3 list-decimal pl-5 text-xs text-gray-600 space-y-0.5">
        <li>{t('Open the picture you saved.')}</li>
        <li>{t('Choose to use it as wallpaper (on an iPhone: Share, then Use as Wallpaper).')}</li>
        <li>{t('Set it for the lock screen.')}</li>
      </ol>
    </section>
  );
}
