import { useEffect, useRef, useState } from 'react';
import EmailAddress from './EmailAddress';
import { Link, useNavigate } from 'react-router-dom';
import { openPerson, personLabel, type People } from '../profiles';
import { useI18n } from '../i18n';
import { TOP_BAR_CONTROL } from './LanguageSwitcher';
import VertebraMark from './VertebraMark';
import type { OwnPractice } from '../api';
import { doctorName } from '../practice';

/**
 * Whose records are open, always in the header: one tap shows the other people this account keeps or was let into, opens another, or goes
 * to the page where people are added, invited and let in. With only one person it still shows, so the page of people can be found. An account
 * that has a doctor's practice finds it here too, under the people: one menu for whose pages are open (docs/doctors.md).
 */
export default function PersonMenu({ people, practice = null, inPractice = false }: { people: People; practice?: OwnPractice | null; inPractice?: boolean }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const current = people.profiles.find(p => p.id === people.current);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', escape); };
  }, [open]);

  const choose = async (id: string) => {
    setOpen(false);
    if (id === people.current) { if (inPractice) navigate('/'); return; }
    // Something not saved yet: the page of people says so and lets the person decide.
    try { await openPerson(id); navigate('/'); } catch { navigate('/profiles'); }
  };

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        title={t('Whose records are open')}
        className={`flex items-center gap-2 max-w-[12rem] ${TOP_BAR_CONTROL}`}
      >
        {inPractice && practice ? <VertebraMark className="h-[11px] w-[18px]" /> : (
          <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-brand-600" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="8" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" />
          </svg>
        )}
        <span className="truncate font-medium text-gray-900">{inPractice && practice ? doctorName(practice) : current ? personLabel(current.name, t) : t('People')}</span>
        <span aria-hidden className="text-gray-500 text-xs">▾</span>
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-50 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-gray-200 bg-white py-1 text-sm shadow-lg">
          {people.profiles.map(p => (
            <button
              key={p.id} role="menuitemradio" aria-checked={p.id === people.current} type="button" onClick={() => void choose(p.id)}
              className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-gray-900 hover:bg-brand-50"
            >
              {/* Whose they are, the address on a line of its own and never cut: it is the one thing that says who keeps them. */}
              <span className="min-w-0">{personLabel(p.name, t)}{p.shared && <span className="block text-xs text-gray-500">{t('Kept by')}<EmailAddress email={p.shared.owner} className="block" /></span>}</span>
              {p.id === people.current && !inPractice && <span className="shrink-0 whitespace-nowrap text-xs text-green-700">{t('Open now')}</span>}
            </button>
          ))}
          {practice && (
            <>
              <p className="border-t border-gray-100 px-3 pb-1 pt-2 text-xs text-gray-500">{t('Your practice')}</p>
              <Link role="menuitemradio" aria-checked={inPractice} to="/practice" onClick={() => setOpen(false)} className="flex items-center gap-2 px-3 py-1.5 text-gray-900 hover:bg-brand-50">
                <VertebraMark state={practice.state === 'open' ? 'done' : 'waiting'} className="h-[11px] w-[18px]" />
                <span className="min-w-0 flex-1 truncate">{doctorName(practice)}</span>
                {inPractice && <span className="shrink-0 whitespace-nowrap text-xs text-green-700">{t('Open now')}</span>}
              </Link>
            </>
          )}
          <Link role="menuitem" to="/profiles" onClick={() => setOpen(false)} className="block whitespace-nowrap border-t border-gray-100 px-3 py-1.5 text-brand-700 hover:bg-brand-50">{t('Add or manage people')}</Link>
        </div>
      )}
    </div>
  );
}
