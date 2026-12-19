import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { lockPage } from '@omn-edge/chat-kit';
import { setNavOpen } from '../nav-open';
import { useI18n } from '../i18n';
import { Wordmark } from './Logo';

/**
 * The white bar at the top of the app and of the operator's side: Spine's name, what is in the bar on a wide screen, what stays in it on a phone, and the
 * menu button that opens a full sheet under it on a phone (with the page held still and scrolled to the top, where the bar is). One bar, so a person who
 * uses one side knows the other. The sheet closes when a link in it is followed.
 */
export default function TopBar({ home = '/', homeLabel, after, wide, narrow, sheet }: {
  home?: string;
  homeLabel?: string;
  /** A word beside the name ("Admin"). */
  after?: ReactNode;
  wide: ReactNode;
  narrow?: ReactNode;
  sheet: ReactNode;
}) {
  const { t } = useI18n();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [location.pathname]);
  // The floating pills hide while the menu is open (nav-open.ts).
  useEffect(() => { setNavOpen(document.body, open); return () => setNavOpen(document.body, false); }, [open]);
  // On a phone the menu is a panel under the top bar with a scroll of its own, over a page that is held still: it used to open inside the bar and push the page down, so a scroll went on into the
  // timeline below it. It opens with the page at the top, where the bar is.
  const bar = useRef<HTMLElement>(null);
  const [barBottom, setBarBottom] = useState(0);
  useEffect(() => {
    if (!open || !window.matchMedia('(max-width: 1023px)').matches) return;
    window.scrollTo(0, 0);
    setBarBottom(bar.current?.getBoundingClientRect().bottom ?? 0);
    return lockPage();
  }, [open]);

  return (
    <nav ref={bar} className="bg-white border-b border-gray-200">
      <div className="px-4 sm:px-6 py-3 flex items-center gap-6">
        <span className="mr-2 lg:mr-4 inline-flex items-center gap-2">
          <Link to={home} aria-label={homeLabel ?? t('Spine, home')}><Wordmark /></Link>
          {after}
        </span>
        {/* wide screens (1024px and up) */}
        <div className="hidden lg:flex items-center gap-6 flex-1">{wide}</div>
        {/* narrow screens: what stays in the bar, and a menu button */}
        {narrow && <div className="lg:hidden ml-auto">{narrow}</div>}
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          aria-expanded={open}
          aria-controls="nav-menu"
          aria-label={open ? t('Close menu') : t('Open menu')}
          className={`lg:hidden ${narrow ? '' : 'ml-auto'} -mr-2 p-2 rounded-lg text-gray-600 hover:bg-gray-100`}
        >
          <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
            {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
          </svg>
        </button>
      </div>
      {open && (
        <div id="nav-menu" style={{ top: barBottom }} className="fixed inset-x-0 bottom-0 z-40 overflow-y-auto overscroll-contain border-t border-gray-100 bg-white px-4 pb-8 lg:hidden">
          {sheet}
        </div>
      )}
    </nav>
  );
}
