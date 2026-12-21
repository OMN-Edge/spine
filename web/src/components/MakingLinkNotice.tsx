import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { MAKING_LINK, linksBeingMade } from '../api/making-link';
import Working from './Working';

/** Shown only for a link that takes longer than this, so one made at once does not flash the screen. */
const AFTER_MS = 400;

/**
 * A link being made, whichever screen made it: the spinner over the page, what is happening, and to keep the page open, since a phone that sleeps
 * meanwhile stops it. Gone when the link is made or fails; the screen that made it says which.
 */
export default function MakingLinkNotice() {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const on = () => {
      if (linksBeingMade() > 0) { if (!timer) timer = setTimeout(() => setShown(true), AFTER_MS); return; }
      if (timer) { clearTimeout(timer); timer = null; }
      setShown(false);
    };
    window.addEventListener(MAKING_LINK, on);
    on();
    return () => { window.removeEventListener(MAKING_LINK, on); if (timer) clearTimeout(timer); };
  }, []);
  if (!shown) return null;
  return <Working text={t('Preparing the link…')} note={t('Its pages are sealed on this device before they are sent. Keep this page open, and the screen on, until it is ready.')} />;
}
