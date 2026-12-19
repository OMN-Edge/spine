import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { api, demoLanguageOf, type AuthOptions } from '../api';
import { frontPage, useAuth } from '../auth';
import CompanyLine from './CompanyLine';
import { SalBadge } from './SalBadge';
import { useOperator } from '../operator';
import { LogoMark } from './Logo';
import { useI18n } from '../i18n';
import { LanguageSwitcher } from './LanguageSwitcher';
import { ThemeSwitcher } from './ThemeSwitcher';
import { SpineRail } from './SpineRail';
import { BUILD_COMMIT } from '../build-info';

/**
 * The pages a visitor reads before they have an account: the front page, how Spine works, how records are protected, and Spine for
 * families. One header and one footer, the instance's options read once, and the type and spacing they share. Every claim on these pages
 * is one SECURITY.md, the README or the help text (core/src/help.ts) makes; change one only together with the document it comes from.
 * The headings are set in Literata, bundled with the app (main.tsx) and used for every page's title (the policy allows fonts from this origin only).
 */
export type PublicOptions = Pick<AuthOptions, 'registration' | 'instance' | 'billing' | 'waitlist'>;

export function usePublicOptions(): PublicOptions {
  const [options, setOptions] = useState<PublicOptions>({ registration: 'operator', instance: 'public', billing: false, waitlist: false });
  useEffect(() => {
    api.auth.options().then(o => setOptions({ registration: o.registration, instance: o.instance, billing: o.billing, waitlist: o.waitlist })).catch(() => {});
  }, []);
  return options;
}

/** `rail` is the spine of vertebrae down the left edge, one for each section marked `data-rail`; a page with its own list of parts turns it off. */
export function PublicPage({ options, children, rail = true }: { options: PublicOptions; children: ReactNode; rail?: boolean }) {
  const { t } = useI18n();
  const { authenticated } = useAuth();
  const operator = useOperator();
  const [menuOpen, setMenuOpen] = useState(false);
  const links = [
    { to: '/how-it-works', label: t('How it works') },
    { to: '/protection', label: t('Protection') },
    { to: '/families', label: t('Families') },
    { to: '/for-doctors', label: t('For doctors') },
    ...(options.billing ? [{ to: '/pricing', label: t('Plans and prices') }] : []),
  ];
  const navClass = ({ isActive }: { isActive: boolean }) =>
    `rounded px-3 py-1.5 hover:text-ink hover:underline hover:underline-offset-8 ${isActive ? 'font-medium text-ink' : 'text-ink/70'}`;
  return (
    // Clipped at the screen's edge: the drawn papers are tilted, and a corner past it would let a phone pull the whole page sideways.
    <div className="min-h-screen overflow-x-clip bg-paper text-ink antialiased">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-10 focus:rounded focus:bg-surface focus:px-4 focus:py-2">{t('Skip to the content')}</a>
      <header className="border-b border-ink/10">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link to={frontPage(authenticated)} aria-label={t('Spine, home')} className="inline-flex shrink-0 items-center gap-2 rounded py-1 pr-2">
            <LogoMark className="h-7 w-7 shrink-0 text-accent" />
            <span className="font-display text-xl">Spine</span>
          </Link>
          <nav aria-label={t('Pages')} className="hidden items-center gap-1 text-sm lg:flex">
            {links.map(l => <NavLink key={l.to} to={l.to} className={navClass}>{l.label}</NavLink>)}
          </nav>
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            {/* On a phone the language and the look are in the menu, so the name and Sign in keep their room. */}
            <span className="hidden sm:contents"><LanguageSwitcher list="screens" /><ThemeSwitcher /></span>
            <Link to={authenticated ? '/' : '/login'} className="border-b-[1.5px] border-ink px-1 py-1.5 text-sm font-medium hover:text-accent hover:border-accent">
              {/* On a phone the short words, so the name and the menu keep their room. */}
              {authenticated ? <><span className="sm:hidden">{t('Your records')}</span><span className="hidden sm:inline">{t('Open your records')}</span></> : t('Sign in')}
            </Link>
            <button
              type="button" onClick={() => setMenuOpen(o => !o)} aria-expanded={menuOpen} aria-controls="public-menu"
              aria-label={menuOpen ? t('Close menu') : t('Open menu')}
              className="-mr-2 rounded p-2 text-ink/70 hover:bg-ink/5 lg:hidden"
            >
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
                {menuOpen ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
              </svg>
            </button>
          </div>
        </div>
        {menuOpen && (
          <div id="public-menu" className="border-t border-ink/10 lg:hidden">
            <nav aria-label={t('Pages')} className="mx-auto flex max-w-6xl flex-col px-2 py-2 text-base sm:px-4">
              {links.map(l => <NavLink key={l.to} to={l.to} onClick={() => setMenuOpen(false)} className={navClass}>{l.label}</NavLink>)}
            </nav>
            <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 pb-3 sm:hidden"><LanguageSwitcher list="screens" /><ThemeSwitcher /></div>
          </div>
        )}
      </header>

      {rail && <SpineRail />}
      <main id="main">{children}</main>

      <footer className="mt-8 border-t border-ink/10">
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-10 text-sm text-ink/65 sm:px-6 md:grid-cols-[1.2fr_1fr_1fr]">
          <div>
            <span className="inline-flex items-center gap-2 text-ink">
              <LogoMark className="h-5 w-5 text-accent" />
              <span className="font-display text-lg">Spine</span>
            </span>
            <p className="mt-3 max-w-xs leading-relaxed">{t('Open-source software, licensed under the AGPL-3.0.')}</p>
          </div>
          <nav aria-label={t('About Spine')} className="flex flex-col gap-2">
            {links.map(l => <Link key={l.to} to={l.to} className="hover:text-ink hover:underline">{l.label}</Link>)}
            <Link to="/encryption" className="hover:text-ink hover:underline">{t('Encryption, in detail')}</Link>
            <Link to="/security-checks" className="hover:text-ink hover:underline">{t('Security checks, for specialists')}</Link>
            <Link to="/developers" className="hover:text-ink hover:underline">{t('For clinic app developers')}</Link>
          </nav>
          <nav aria-label={t('The rules')} className="flex flex-col gap-2">
            <Link to="/privacy" className="hover:text-ink hover:underline">{t('Privacy notice')}</Link>
            <Link to="/terms" className="hover:text-ink hover:underline">{t('Terms of use')}</Link>
            <Link to="/purpose" className="hover:text-ink hover:underline">{t('What Spine is for')}</Link>
            <Link to="/refunds" className="hover:text-ink hover:underline">{t('Refund policy')}</Link>
            <Link to="/trust" className="hover:text-ink hover:underline">{t('How to check this app')}</Link>
            <span className="font-mono text-xs text-ink/50" title={BUILD_COMMIT}>{BUILD_COMMIT.slice(0, 7)}{BUILD_COMMIT.endsWith('-dirty') ? '-dirty' : ''}</span>
          </nav>
        </div>
        {/* Who sells, and where a consumer can take a dispute: both only where a seller is named, so no empty strip otherwise. */}
        {operator && (
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 pb-8 sm:px-6">
            <CompanyLine className="text-ink/50" />
            <SalBadge operator={operator} />
          </div>
        )}
      </footer>
    </div>
  );
}

/** A page's opening: its title and the sentence that says what it is about. */
export function PageIntro({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div data-rail={title} className="mx-auto max-w-6xl px-4 pb-8 pt-14 sm:px-6 sm:pt-20">
      <h1 className="max-w-3xl font-display text-[clamp(2.1rem,4.2vw,3.1rem)] font-normal leading-[1.12] tracking-[-0.012em]">{title}</h1>
      {children && <p className="mt-5 max-w-2xl text-lg leading-relaxed text-ink/70">{children}</p>}
    </div>
  );
}

/**
 * A section of a page: a heading, and text kept to a readable width. `id` makes it a place a link can point to. On a wide screen the heading
 * stands in the margin and the text beside it, as on a printed form, so the left column reads as the page's outline; `wide` (a table, a
 * drawing) keeps the whole width under its heading.
 */
export function Section({ id, title, lead, children, wide = false }: { id?: string; title: string; lead?: ReactNode; children?: ReactNode; wide?: boolean }) {
  return (
    <section id={id} data-rail={title} className="scroll-mt-6 border-t border-ink/15">
      <div className={`mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-16 ${wide ? '' : 'lg:grid lg:grid-cols-12 lg:gap-x-10'}`}>
        <h2 className={`max-w-3xl font-display text-[clamp(1.7rem,3.2vw,2.4rem)] font-normal leading-[1.14] tracking-[-0.01em] ${wide ? '' : 'lg:col-span-4 lg:text-[1.9rem]'}`}>{title}</h2>
        <div className={wide ? '' : 'lg:col-span-8'}>
          {lead && <p className={`mt-4 max-w-2xl text-lg leading-relaxed text-ink/70 ${wide ? '' : 'lg:mt-1'}`}>{lead}</p>}
          {children && <div className={`mt-6 ${wide ? '' : `max-w-2xl ${lead ? '' : 'lg:mt-1.5'}`}`}>{children}</div>}
        </div>
      </div>
    </section>
  );
}

/** The last section of a page: the one sentence and the two ways in. The same on every public page. */
export function Closing({ options, title }: { options: PublicOptions; title: string }) {
  return (
    <section className="border-t border-ink/15">
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-8 px-4 py-20 sm:px-6 lg:flex-row lg:items-end">
        <h2 className="max-w-xl font-display text-[clamp(2.1rem,4.2vw,3.2rem)] font-normal leading-[1.1] tracking-[-0.012em]">{title}</h2>
        <Actions options={options} note={false} />
      </div>
    </section>
  );
}

/** A paragraph of the pages' running text. */
export function P({ children }: { children: ReactNode }) {
  return <p className="mt-4 leading-relaxed text-ink/80 first:mt-0">{children}</p>;
}

const TEXT_LINK = 'font-medium text-accent underline decoration-accent/40 decoration-[1.5px] underline-offset-4 hover:decoration-[3px]';

/** A link inside running text, in the accent. */
export function TextLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className={TEXT_LINK}>{children}</Link>;
}

/** The same, to an address outside the app (the code, the docs, the security record: redirects to the repository), in a new tab. */
export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>{children}</a>;
}

/** The page's main button: squarer than the app's, filled with the ink, and the accent when it is pointed at. */
export const BUTTON = 'rounded border-[1.5px] border-ink bg-ink px-6 py-3.5 font-medium text-paper hover:border-accent hover:bg-accent disabled:opacity-50';
/** The other way on: a plain underlined link, so there is one button on the page and one that is not. */
export const BUTTON_LINK = 'px-2 py-3.5 font-medium text-ink underline decoration-[1.5px] underline-offset-[6px] hover:text-accent disabled:opacity-50';

/** Signing up or in, and the demo: the app itself with invented records, in this browser only, with no account. */
export function Actions({ options, className = '', note = true }: { options: PublicOptions; className?: string; note?: boolean }) {
  const { t, lang } = useI18n();
  const open = options.registration !== 'operator';
  const asks = options.registration === 'approval';
  // Which loop brought the visitor (a shared page, a doctor's recommendation) goes on to the sign-up, where it is counted.
  const ref = new URLSearchParams(window.location.search).get('ref');
  const signUp = ref && /^[a-z]{1,16}$/.test(ref) ? `/register?ref=${ref}` : '/register';
  const { authenticated, startDemo } = useAuth();
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const solid = BUTTON;
  const outline = BUTTON_LINK;
  const tryDemo = async () => {
    setStarting(true); setFailed(false);
    try { await startDemo(demoLanguageOf(lang)); navigate('/'); } catch (err) { console.warn('the demo could not start:', (err as Error)?.message); setFailed(true); }
    setStarting(false);
  };
  // Someone signed in goes to their own records: the demo is not opened beside them.
  if (authenticated) return <div className={className}><Link to="/" className={`inline-block ${BUTTON}`}>{t('Open your records')}</Link></div>;
  return (
    <div className={className}>
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={() => void tryDemo()} disabled={starting} className={solid}>{starting ? t('Opening…') : t('Try the demo')}</button>
        {open && <Link to={signUp} className={outline}>{asks ? t('Ask for an account') : t('Create an account')}</Link>}
        {!open && <Link to="/login" className={outline}>{t('Sign in')}</Link>}
      </div>
      {note && <p className="mt-3 max-w-md text-sm leading-relaxed text-ink/60">{t('Invented records, in this browser only. No account, nothing saved.')}</p>}
      {failed && <p role="alert" className="mt-2 text-sm text-red-700">{t('The demo could not start in this browser. Try again, or another browser.')}</p>}
    </div>
  );
}
