import { useState, useEffect, useCallback, useRef } from 'react';
import { Routes, Route, Link, NavLink, useNavigate, useLocation, useParams, Navigate } from 'react-router-dom';
import { api, demoLanguageOf, type DemoLanguage } from './api';
import { AuthContext, useAuth } from './auth';
import Login from './pages/Login';
import Landing from './pages/Landing';
import Register from './pages/Register';
import Verify from './pages/Verify';
import Unsubscribe from './pages/Unsubscribe';
import Admin from './pages/Admin';
import Forgot from './pages/Forgot';
import Pair from './pages/Pair';
import Reset from './pages/Reset';
import Account from './pages/Account';
import Invoices from './pages/Invoices';
import FieldsToCheck from './pages/FieldsToCheck';
import Timeline from './pages/Timeline';
import Upload from './pages/Upload';
import UploadPages from './pages/UploadPages';
import ReviewQueue from './pages/ReviewQueue';
import DocumentPage from './pages/DocumentPage';
import Search from './pages/Search';
import Trends from './pages/Trends';
import Episodes from './pages/Episodes';
import Reminders from './pages/Reminders';
import Scan from './pages/Scan';
import Pricing from './pages/Pricing';
import Emergency from './pages/Emergency';
import Profiles from './pages/Profiles';
import Person from './pages/Person';
import ReaderGuard from './components/ReaderGuard';
import Plans from './pages/Plans';
import Checkout from './pages/Checkout';
import BillingReturned from './pages/BillingReturned';
import CheckoutDone from './pages/CheckoutDone';
import Invite from './pages/Invite';
import Family from './pages/Family';
import { pendingInvite } from './invite';
import { usePageLimit } from './billing';
import { pendingSeatInvite } from './seat';
import Working from './components/Working';
import { personLabel, readingOnly, useDueKeys, useProfiles, useWaitingGuest } from './profiles';
import { useInvitationFirst, usePersonGone, useSelfMark } from './layout-hooks';
import ForDoctors from './pages/ForDoctors';
import Developers, { DeveloperGuide } from './pages/Developers';
import Practice from './pages/Practice';
import DoctorProfile, { ConnectWithDoctor } from './pages/DoctorProfile';
import ConnectApp from './pages/ConnectApp';
import SilentSignIn from './pages/SilentSignIn';
import { isSilent } from './app-requests';
import AppLink from './pages/AppLink';
import ClinicApps from './pages/ClinicApps';
import { usePractice } from './practice';
import HowItWorks from './pages/HowItWorks';
import Protection from './pages/Protection';
import SecurityChecks from './pages/SecurityChecks';
import Families from './pages/Families';
import Encryption from './pages/Encryption';
import Trust from './pages/Trust';
import LegalPage from './pages/LegalPage';
import ConsentGate from './pages/ConsentGate';
import VaultSetup from './pages/VaultSetup';
import { vaultState } from './crypto/vault-state';
import UnlockScreen from './components/UnlockScreen';
import SyncNotice from './components/SyncNotice';
import LeftOutNotice from './components/LeftOutNotice';
import MakingLinkNotice from './components/MakingLinkNotice';
import TopBar from './components/TopBar';
import SaveStatus from './components/SaveStatus';
import DemoBanner from './components/DemoBanner';
import DemoCarryOver from './components/DemoCarryOver';
import { PROFILE_CHANGED, UnsavedChangesError, device } from './core/client';
import PersonMenu from './components/PersonMenu';
import Doctors from './pages/Doctors';
import Library from './pages/Library';
import DoctorPage from './pages/DoctorPage';
import ShareLinks from './pages/ShareLinks';
import ChatPanel from './components/ChatPanel';
import DemoAsk from './components/DemoAsk';
import ReauthDialog from './components/ReauthDialog';
import { ChatProvider, useChat } from './components/ChatProvider';
import { GuideProvider } from './guide';
import ShareRouter from './pages/ShareRouter';
import ShareRequestPage from './pages/ShareRequest';
import ShareLinkDetail from './pages/ShareLinkDetail';
import NewShareLink from './pages/NewShareLink';
import { isLanguage, msg, onLanguageChosen, useI18n } from './i18n';
import { LanguageSwitcher } from './components/LanguageSwitcher';
import { ThemeSwitcher } from './components/ThemeSwitcher';
import { leftPayment, wherePersonWas } from './safe-path';
import { ScrollToHash } from './scroll-to-hash';
import { AccountMenu, MORE_LINKS, MoreMenu, ReviewBadge, useReviewCount } from './components/TopBarMenus';
import { UpgradeHost } from './components/UpgradeDialog';
import { action } from './components/buttons';

/** The pages in the bar itself, in the order of the work: what is kept, adding to it, checking it, showing it, finding in it. The rest are under More. */
/** The pages of a doctor's practice, in place of the records' while one is open (docs/doctors.md). */
const PRACTICE_LINKS = [
  { to: '/practice', label: msg('Patients') },
  { to: '/practice/conversations', label: msg('Conversations') },
  { to: '/practice/profile', label: msg('Profile') },
];
const NAV_LINKS = [
  { to: '/', label: msg('Timeline') },
  { to: '/upload', label: msg('Upload') },
  { to: '/review', label: msg('Review') },
  { to: '/share', label: msg('Share') },
  { to: '/search', label: msg('Search') },
];
/** What the demo leaves out: there is no account to upload into or to share from, nothing in it is kept, and it has no emergency card. */
// The pages whose route is closed in the demo (`inDemo={false}`): their links are left out, so none bounces back to the timeline.
const NOT_IN_DEMO = new Set(['/upload', '/share', '/emergency', '/reminders']);
/** What someone let in to read only is not offered: each changes the records, or (Share) makes a link only the records could hold. */
const NOT_FOR_READERS = new Set(['/upload', '/review', '/share', '/emergency']);

/**
 * Whether the person signed out on purpose, as opposed to a session that ended where they were. A session that ended sends them back to
 * the page they were on after they sign in again; signing out is a choice to leave, so the next sign-in starts at the home page. Said
 * here, in one place, so the answer does not depend on which of two redirects (the sign-out's own and the guard's) runs last.
 */
let signedOutOnPurpose = false;

function Layout({ children }: { children: React.ReactNode }) {
  const { email, setAuthenticated, demo, leaveDemo, demoUploads, demoFromAccount } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const chat = useChat();
  // The plan's limit on pages kept is held to by the core, which the server cannot tell by counting (`core/src/plan-limits.ts`).
  usePageLimit(!demo);
  // Whose records are open, always shown, with the others to switch to and the page where people are added and let in.
  const { people } = useProfiles(!demo);
  useSelfMark(demo, people);
  // Someone let in waits for this account to compare codes: every page says so until it is done (T-94).
  const waitingGuest = useWaitingGuest(!demo && !!people);
  useDueKeys(!demo && !!people);
  useInvitationFirst(demo, people);
  const { gone, dismiss: dismissGone } = usePersonGone();
  // A doctor's practice is one choice in the same menu as the people; its pages take the records' place in the bar while it is open.
  const { practice } = usePractice(!demo);
  const inPractice = location.pathname === '/practice' || location.pathname.startsWith('/practice/');

  // Signing out drops what is on this device, so it does not go ahead over changes the vault does not have: the person is asked.
  const [losing, setLosing] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  // Signing out first saves what the vault does not have yet and removes the copy on this device, a few seconds: the screen says so meanwhile.
  const [signingOut, setSigningOut] = useState(false);
  const logout = async (force = false) => {
    setSignOutFailed(false);
    setLosing(false);
    setSigningOut(true);
    try {
      await api.auth.logout(force);
    } catch (err) {
      setSigningOut(false);
      if (err instanceof UnsavedChangesError) { setLosing(true); return; }
      // Nothing was signed out: say so, rather than leave a click that appears to do nothing.
      setSignOutFailed(true);
      return;
    }
    setSigningOut(false);
    setLosing(false);
    signedOutOnPurpose = true;
    setAuthenticated(false);
    navigate('/login');
  };

  // A demo opened from an account goes back to it: the page is loaded again, and the account's records open as they do on any load.
  const [leaving, setLeaving] = useState(false);
  const leave = async () => {
    setLeaving(true);
    if (demoFromAccount) { window.location.assign('/'); return; }
    try { await leaveDemo(); } finally { setLeaving(false); }
    navigate('/');
  };
  // Where the operator lets visitors read files of their own, the demo has Upload too.
  const reading = readingOnly(people);
  const records = (demo ? NAV_LINKS.filter(link => !NOT_IN_DEMO.has(link.to) || (link.to === '/upload' && demoUploads)) : NAV_LINKS).filter(link => !reading || !NOT_FOR_READERS.has(link.to));
  const links = inPractice ? PRACTICE_LINKS : records;
  const more = inPractice ? [] : (demo ? MORE_LINKS.filter(link => !NOT_IN_DEMO.has(link.to)) : MORE_LINKS).filter(link => !reading || !NOT_FOR_READERS.has(link.to));
  // How many documents wait, beside Review (the demo's records are asked too).
  const waiting = useReviewCount(true);

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `inline-flex items-center text-sm whitespace-nowrap ${isActive ? 'text-gray-900 font-medium' : 'text-gray-600 hover:text-gray-900'}`;

  return (
    <div className="min-h-screen bg-gray-50">
      {signOutFailed && (
        <p role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-center text-sm text-red-700">
          {t('Could not sign out. Check your connection and try again.')}
          <button type="button" onClick={() => setSignOutFailed(false)} className="ml-3 underline">{t('Hide')}</button>
        </p>
      )}
      {signingOut && <Working text={t('Signing out…')} note={t('Your latest changes are saved to your vault first. This takes a few seconds.')} />}
      {leaving && <Working text={t('Leaving the demo…')} />}
      {losing && (
        <div role="alertdialog" aria-modal="true" aria-labelledby="losing-text" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-w-md rounded-lg bg-white p-5 shadow-lg">
            <p id="losing-text" className="text-sm text-gray-800">{t('Some of your latest changes are not saved yet. If you sign out now, they will be lost.')}</p>
            <div className="mt-4 flex flex-wrap justify-end gap-3">
              <button type="button" autoFocus onClick={() => setLosing(false)} className={action({ size: 'sm' })}>{t('Keep this page open')}</button>
              <button type="button" onClick={() => void logout(true)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Sign out and lose them')}</button>
            </div>
          </div>
        </div>
      )}
      <TopBar
        wide={<>
          {links.map(link => (
            <NavLink key={link.to} to={link.to} end={link.to === '/' || link.to === '/practice'} className={linkClass}>
              {t(link.label)}{link.to === '/review' && <ReviewBadge count={waiting} />}
            </NavLink>
          ))}
          {more.length > 0 && <MoreMenu links={more} />}
          <div className="ml-auto flex items-center gap-4">
            {people && <PersonMenu people={people} practice={practice ?? null} inPractice={inPractice} />}
            {demo ? (
              <>
                <LanguageSwitcher />
                <ThemeSwitcher />
                <button onClick={() => void leave()} className="text-sm text-gray-500 hover:text-gray-900 whitespace-nowrap">{t('Leave the demo')}</button>
              </>
            ) : (
              <AccountMenu email={email} onSignOut={() => void logout()} />
            )}
          </div>
        </>}
        narrow={people ? <PersonMenu people={people} practice={practice ?? null} inPractice={inPractice} /> : undefined}
        sheet={<>
          {links.map(link => (
            <NavLink
              key={link.to} to={link.to} end={link.to === '/' || link.to === '/practice'}
              className={({ isActive }) => `flex items-center py-3 text-base border-b border-gray-100 ${isActive ? 'text-gray-900 font-medium' : 'text-gray-600'}`}
            >
              {t(link.label)}{link.to === '/review' && <ReviewBadge count={waiting} />}
            </NavLink>
          ))}
          {!demo && !reading && !inPractice && (
            <NavLink to="/scan" className={({ isActive }) => `flex items-center py-3 text-base border-b border-gray-100 ${isActive ? 'text-gray-900 font-medium' : 'text-gray-600'}`}>
              {/* The same name as the Upload page's button for the camera. */}
              {t('Take a photo')}
            </NavLink>
          )}
          {more.length > 0 && <p className="pt-4 pb-1 text-xs font-medium uppercase tracking-wide text-gray-500">{t('More')}</p>}
          {more.map(link => (
            <NavLink
              key={link.to} to={link.to}
              className={({ isActive }) => `block py-3 text-base border-b border-gray-100 ${isActive ? 'text-gray-900 font-medium' : 'text-gray-600'}`}
            >
              {t(link.label)}
            </NavLink>
          ))}
          {!demo && (
            <>
              <p className="pt-4 pb-1 text-xs font-medium uppercase tracking-wide text-gray-500">{t('Account')}</p>
              <Link to="/account" className="block py-3 text-base text-gray-600 border-b border-gray-100 truncate">
                {t('Account')} <span className="text-gray-500">· {email}</span>
              </Link>
            </>
          )}
          <div className="py-3 flex items-center gap-2"><LanguageSwitcher /><ThemeSwitcher /></div>
          {demo
            ? <button onClick={() => void leave()} className="block w-full text-left py-3 text-base text-gray-600">{t('Leave the demo')}</button>
            : <button onClick={() => void logout()} className="block w-full text-left py-3 text-base text-gray-600">{t('Sign out')}</button>}
        </>}
      />
      {!demo && pendingInvite() && location.pathname !== '/profiles' && (
        <div className="bg-brand-50 border-b border-brand-100 px-4 sm:px-6 py-2 text-sm text-brand-800">
          {t('You have an invitation waiting.')} <Link to="/profiles#invitations" className="underline">{t('Open it')}</Link>
        </div>
      )}
      {waitingGuest && location.pathname !== '/profiles' && !location.pathname.startsWith('/people/') && (
        <div role="status" className="bg-brand-50 border-b border-brand-100 px-4 sm:px-6 py-2 text-sm text-brand-800">
          {t('{who} is waiting for you to compare a code.', { who: waitingGuest.who })} <Link to={`/people/${encodeURIComponent(waitingGuest.profileId)}`} className="underline">{t('Open')}</Link>
        </div>
      )}
      {!demo && pendingSeatInvite() && location.pathname !== '/account' && (
        <div className="bg-brand-50 border-b border-brand-100 px-4 sm:px-6 py-2 text-sm text-brand-800">
          {t('You have an invitation to a shared plan waiting.')} <Link to="/account#shared" className="underline">{t('Open it')}</Link>
        </div>
      )}
      {reading && gone === null && (
        <div role="status" className="bg-brand-50 border-b border-brand-100 px-4 sm:px-6 py-2 text-sm text-brand-800">
          {t('You are reading {name}’s records. {owner} keeps them.', { name: personLabel(reading.name, t), owner: reading.owner })}
        </div>
      )}
      {gone !== null && (
        <div role="status" className="bg-amber-50 border-b border-amber-100 px-4 sm:px-6 py-2 text-sm text-amber-900 flex items-center justify-between gap-3">
          <span>{gone.why === 'paused' ? t('{by} paused your access to {name}’s records, until they let you back in.', { by: gone.by, name: gone.name })
            : gone.why === 'ended' ? t('Your access to {name}’s records has ended.', { name: gone.name })
            : gone.name ? t('{name} took over their own records, so they are no longer in this account. Your access is paused until they let you back in.', { name: gone.name })
            : t('These records were taken over by the person they are of, so they are no longer in this account. Your access is paused until they let you back in.')}</span>
          <button type="button" onClick={dismissGone} className="shrink-0 underline">{t('Dismiss')}</button>
        </div>
      )}
      {demo && <DemoBanner />}
      {/* With the chat open beside it, the page gives it room instead of sitting under it. On a phone the room at the foot is the height of the
          assistant's round button and the space under it, so the last row can be scrolled clear of it. */}
      <main className={`max-w-6xl mx-auto px-4 sm:px-6 py-6 pb-40 sm:py-8 transition-[margin] duration-200 ${chat?.enabled && chat.open ? 'sm:mr-[26.5rem] sm:max-w-none' : ''}`}>{children}</main>
      <ChatPanel />
      {/* The demo has no model: its assistant is shown with one worked answer, and takes no new question. */}
      {demo && chat?.enabled === false && <DemoAsk />}
    </div>
  );
}

/** The document page used to live under /review; old links and bookmarks still arrive. */
function ReviewRedirect() {
  const { id } = useParams<{ id: string }>();
  return <Navigate to={`/documents/${id}`} replace />;
}

function PrivateRoute({ children, inDemo = true }: { children: React.ReactNode; inDemo?: boolean }) {
  const { t } = useI18n();
  const { authenticated, consentNeeded, consentGiven, vaultNeeded, vaultMade, deviceState, deviceOpened, setAuthenticated, demo } = useAuth();
  const location = useLocation();
  // The demo has no account: no consent, vault or sign-in to ask for, and the screens that need an account are not there.
  if (demo) return inDemo ? <Layout>{children}</Layout> : <Navigate to="/" replace />;
  // Where they were going, so signing in lands there: a mailed link to a request is the case that matters.
  // Until the server has said what this account still has to agree to, nothing is asked of it.
  if (authenticated && consentNeeded === undefined) return <div className="min-h-screen flex items-center justify-center text-gray-500">{t('Loading…')}</div>;
  if (authenticated && consentNeeded) return <ConsentGate need={consentNeeded} done={consentGiven} />;
  if (authenticated && vaultNeeded) return <VaultSetup done={vaultMade} />;
  // The records are sealed in the vault and open only on this device, with the key made from the password.
  if (authenticated && deviceState === 'starting') return <div className="min-h-screen flex items-center justify-center text-gray-500">{t('Opening…')}</div>;
  if (authenticated && deviceState === 'locked') return <UnlockScreen opened={deviceOpened} signOut={() => setAuthenticated(false)} notice={leftPayment(location) ? t('You left the payment page. Nothing was charged.') : undefined} />;
  return authenticated ? <Layout><SaveStatus /><SyncNotice /><LeftOutNotice /><MakingLinkNotice /><DemoCarryOver />{children}</Layout> : <Navigate to="/login" replace state={{ from: signedOutOnPurpose ? '/' : wherePersonWas(location) }} />;
}

/** The page an app sends a person to: the window, behind the gate that opens the records, or, when the app asked for no window (`prompt=none`), the silent answer, which needs none of it. */
function ConnectEntry() {
  const location = useLocation();
  return isSilent(location.search) ? <SilentSignIn /> : <PrivateRoute inDemo={false}><ConnectApp /></PrivateRoute>;
}

/** Signing in from the demo ends it first: the device's core is the demo's until then. */
function NotInDemo({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const { demo, leaveDemo } = useAuth();
  useEffect(() => { if (demo) void leaveDemo(); }, [demo, leaveDemo]);
  return demo ? <div className="min-h-screen flex items-center justify-center text-gray-500">{t('Loading…')}</div> : <>{children}</>;
}

/**
 * `/demo`: the demo in a tab of its own, as the empty timeline of an account opens it. The tab never opens the account's records (the app
 * starts it signed out), so the invented records and the person's own never meet in one archive.
 */
function DemoStart() {
  const { t, lang } = useI18n();
  const { authenticated, demo, startDemo } = useAuth();
  const navigate = useNavigate();
  const [failed, setFailed] = useState(false);
  const started = useRef(false);
  useEffect(() => {
    if (authenticated || started.current) return;
    if (demo) { navigate('/', { replace: true }); return; }
    started.current = true;
    startDemo(demoLanguageOf(lang)).then(() => navigate('/', { replace: true })).catch((err: unknown) => { console.warn('the demo could not start:', (err as Error)?.message); setFailed(true); });
  }, [authenticated, demo, startDemo, lang, navigate]);
  if (authenticated) return <Navigate to="/" replace />;
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-3 px-4 text-center text-sm">
      {failed ? <>
        <p role="alert" className="text-red-700">{t('The demo could not start in this browser. Try again, or another browser.')}</p>
        <a href="/demo" className="text-brand-600 hover:underline">{t('Try again')}</a>
      </> : <>
        <p className="text-gray-700">{t('Opening the demo…')}</p>
        <p className="text-gray-500">{t('Invented records, in this tab only.')}</p>
      </>}
    </div>
  );
}

export default function App() {
  const { t, applyLang } = useI18n();
  const [authenticated, setAuthenticatedState] = useState(false);
  // The language the account is set to: what its mail is written in, and where the screens and a new share link start.
  const [accountLanguage, setAccountLanguage] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(true);
  // What this account still has to agree to; asked for whenever a sign-in happens.
  const [consentNeeded, setConsentNeeded] = useState<{ health: boolean; terms: boolean } | null | undefined>(undefined);
  // An account with no vault is asked to make one (after consent, before anything else).
  const [vaultNeeded, setVaultNeeded] = useState(false);
  // Whether the records are open on this device: 'starting' while the key is handed to the core, 'locked' when it must be asked for.
  const [deviceState, setDeviceState] = useState<'starting' | 'locked' | 'open'>('starting');
  // Another person's records were opened: everything that holds records (the chat, the guide, each screen) starts over on the new ones.
  const [people, setPeople] = useState(0);
  useEffect(() => {
    const changed = () => setPeople(n => n + 1);
    window.addEventListener(PROFILE_CHANGED, changed);
    return () => window.removeEventListener(PROFILE_CHANGED, changed);
  }, []);
  // The demo: the device's core, started with no vault, holding the sample records until the page is left.
  const [demo, setDemo] = useState(false);
  // A tab loaded at /demo is the demo's alone: it stays signed out even where the browser is signed in, and remembers that it was, to go back.
  const [demoTab] = useState(() => window.location.pathname === '/demo');
  const [demoFromAccount, setDemoFromAccount] = useState(false);
  const [demoUploads, setDemoUploads] = useState<{ uploads: number; pages: number } | null>(null);
  const [demoAgreed, setDemoAgreed] = useState(false);
  const startDemo = useCallback(async (language: DemoLanguage) => {
    const limits = await device.openDemo();
    try { await api.demo.load(language); } catch (err) { await device.lock(true); throw err; }
    setDemoUploads(limits);
    setDemoAgreed(false);
    setDemo(true);
  }, []);
  const leaveDemo = useCallback(async () => { await device.lock(true); setDemo(false); setDemoUploads(null); setDemoAgreed(false); }, []);

  const setAuthenticated = (value: boolean, who = '') => {
    if (value) signedOutOnPurpose = false;
    setAuthenticatedState(value);
    setEmail(value ? who : '');
    if (value) vaultState.setEmail(who);
  };

  // The account's language wins over what this browser remembered, so a second device starts in it too.
  const takeLanguage = useCallback((language: string | null | undefined) => {
    setAccountLanguage(language ?? null);
    if (isLanguage(language)) applyLang(language);
  }, [applyLang]);

  useEffect(() => {
    api.auth.me()
      .then(r => {
        if (demoTab) { setDemoFromAccount(r.authenticated); return; }
        setAuthenticated(r.authenticated, r.email);
        if (r.authenticated) takeLanguage(r.language);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
    // Once, at load: a later sign-in reads it with the consent check below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // What the person picks with the language switcher is kept on the account, so the mail follows it. Not on a page that is a share link's
  // (the owner looking at their own link is a reader there), and not in the demo, which has no account.
  useEffect(() => {
    if (!authenticated || demo) return;
    onLanguageChosen(language => {
      if (window.location.pathname.startsWith('/share/')) return;
      setAccountLanguage(language);
      api.auth.setLanguage(language).catch(() => {});
    });
    return () => onLanguageChosen(null);
  }, [authenticated, demo]);

  // The zone this browser's clock is in, told once a session, so a mail about the account says a time as the reader reads it. Not in the demo, which has no account.
  useEffect(() => {
    // After the person has agreed to what they must (a refused call would not be sent again this session).
    if (!authenticated || demo || consentNeeded !== null) return;
    let zone = '';
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* a browser that cannot say: the mail says UTC */ }
    if (zone) api.auth.setTimeZone(zone).catch(() => {});
  }, [authenticated, demo, consentNeeded]);

  // Back in front (a phone switched back to the tab): a model call dropped while the page was in the background is asked again now, not in minutes.
  useEffect(() => {
    if (deviceState !== 'open') return;
    const back = () => { if (document.visibilityState === 'visible') api.sourceFiles.retryWaiting().catch(() => {}); };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [deviceState]);

  // Whenever someone is signed in, ask what they still have to agree to (a new account, or a text that changed).
  useEffect(() => {
    if (!authenticated) { setConsentNeeded(undefined); return; }
    api.auth.me()
      .then(r => {
        takeLanguage(r.language);
        setConsentNeeded(r.consent_needed && (r.consent_needed.health || r.consent_needed.terms) ? r.consent_needed : null);
        const needed = r.vault === false;
        setVaultNeeded(needed);
      })
      .catch(() => {});
  }, [authenticated, takeLanguage]);

  // The sign-in left the master key; once consent allows the request and there is a vault, open it with it.
  useEffect(() => {
    if (!authenticated) { setDeviceState('starting'); return; }
    if (consentNeeded !== null || vaultNeeded) return;
    vaultState.openStashed().catch(() => {});
    vaultState.startDevice().then(setDeviceState).catch(() => setDeviceState('locked'));
  }, [authenticated, consentNeeded, vaultNeeded]);

  if (loading) return <div className="min-h-screen flex items-center justify-center text-gray-500">{t('Loading…')}</div>;

  return (
    <AuthContext.Provider value={{ authenticated, email, setAuthenticated, consentNeeded, consentGiven: () => setConsentNeeded(null), language: accountLanguage, vaultNeeded, vaultMade: () => setVaultNeeded(false), deviceState, deviceOpened: () => setDeviceState('open'), demo, startDemo, leaveDemo, demoFromAccount, demoUploads, demoAgreed, agreeDemo: () => setDemoAgreed(true) }}>
      {/* Chat asks the device's core, which answers 423 until the vault is open: asked sooner, the panel is switched off for good. */}
      <ChatProvider key={people} authenticated={(authenticated && deviceState === 'open') || demo}>
      <GuideProvider enabled={authenticated && deviceState === 'open' && !demo}>
      <ReauthDialog />
      <ScrollToHash />
      <Routes>
        <Route path="/login" element={<NotInDemo><Login /></NotInDemo>} />
        <Route path="/register" element={<NotInDemo><Register /></NotInDemo>} />
        <Route path="/verify" element={<Verify />} />
        <Route path="/unsubscribe" element={<Unsubscribe />} />
        <Route path="/admin/*" element={<Admin />} />
        <Route path="/privacy" element={<LegalPage doc="privacy" />} />
        <Route path="/terms" element={<LegalPage doc="terms" />} />
        <Route path="/purpose" element={<LegalPage doc="purpose" />} />
        <Route path="/refunds" element={<LegalPage doc="refunds" />} />
        <Route path="/trust" element={<Trust />} />
        <Route path="/pricing" element={<Pricing />} />
        <Route path="/for-doctors" element={<ForDoctors />} />
        <Route path="/developers" element={<Developers />} />
        <Route path="/developers/:guide" element={<DeveloperGuide />} />
        <Route path="/dr/:slug" element={<DoctorProfile />} />
        <Route path="/connect-app" element={<ConnectEntry />} />
        <Route path="/app-link" element={<PrivateRoute inDemo={false}><AppLink /></PrivateRoute>} />
        <Route path="/clinic-apps" element={<PrivateRoute inDemo={false}><ClinicApps /></PrivateRoute>} />
        <Route path="/dr/:slug/connect" element={<PrivateRoute inDemo={false}><ConnectWithDoctor /></PrivateRoute>} />
        <Route path="/practice/*" element={<PrivateRoute inDemo={false}><Practice /></PrivateRoute>} />
        <Route path="/how-it-works" element={<HowItWorks />} />
        <Route path="/protection" element={<Protection />} />
        <Route path="/security-checks" element={<SecurityChecks />} />
        <Route path="/families" element={<Families />} />
        <Route path="/encryption" element={<Encryption />} />
        <Route path="/pair" element={<NotInDemo><Pair /></NotInDemo>} />
        <Route path="/forgot" element={<Forgot />} />
        <Route path="/reset" element={<Reset />} />
        <Route path="/share/:id" element={<ShareRouter />} />
        <Route path="/demo" element={<DemoStart />} />
        <Route path="/" element={authenticated || demo ? <PrivateRoute><Timeline /></PrivateRoute> : <Landing />} />
        {/* The front page for someone signed in, whose "/" is their records or the password that opens them: the logo leads here, and nothing is signed out or opened. */}
        <Route path="/home" element={authenticated ? <Landing /> : <Navigate to="/" replace />} />
        <Route path="/upload" element={<PrivateRoute inDemo={!!demoUploads}><ReaderGuard><Upload /></ReaderGuard></PrivateRoute>} />
        <Route path="/uploads/:id" element={<PrivateRoute><UploadPages /></PrivateRoute>} />
        <Route path="/review" element={<PrivateRoute><ReaderGuard><ReviewQueue /></ReaderGuard></PrivateRoute>} />
        <Route path="/review/fields" element={<PrivateRoute><FieldsToCheck /></PrivateRoute>} />
        <Route path="/documents/:id" element={<PrivateRoute><DocumentPage /></PrivateRoute>} />
        <Route path="/review/:id" element={<ReviewRedirect />} />
        <Route path="/trends" element={<PrivateRoute><Trends /></PrivateRoute>} />
        <Route path="/episodes" element={<PrivateRoute><Episodes /></PrivateRoute>} />
        <Route path="/reminders" element={<PrivateRoute inDemo={false}><Reminders /></PrivateRoute>} />
        <Route path="/scan" element={<PrivateRoute inDemo={false}><ReaderGuard><Scan /></ReaderGuard></PrivateRoute>} />
        <Route path="/doctors" element={<PrivateRoute><Doctors /></PrivateRoute>} />
        <Route path="/library" element={<PrivateRoute><Library /></PrivateRoute>} />
        <Route path="/doctors/:id" element={<PrivateRoute><DoctorPage /></PrivateRoute>} />
        <Route path="/search" element={<PrivateRoute><Search /></PrivateRoute>} />
        <Route path="/invite" element={<Invite />} />
        <Route path="/family" element={<Family />} />
        <Route path="/profiles" element={<PrivateRoute inDemo={false}><Profiles /></PrivateRoute>} />
        <Route path="/people/:id" element={<PrivateRoute inDemo={false}><Person /></PrivateRoute>} />
        <Route path="/plans" element={<PrivateRoute inDemo={false}><Plans /></PrivateRoute>} />
        <Route path="/checkout" element={<PrivateRoute inDemo={false}><Checkout /></PrivateRoute>} />
        {/* Drawn before the password is asked: it shows the plan and the invoice, which the server tells a signed-in session, and asks nothing of the core. */}
        <Route path="/checkout/done" element={<CheckoutDone />} />
        {/* The tab the payment provider's own pages come back to: it tells the tab Spine is open in, and closes. Nothing of the account is on it. */}
        <Route path="/billing/returned" element={<BillingReturned />} />
        <Route path="/emergency" element={<PrivateRoute inDemo={false}><ReaderGuard><Emergency /></ReaderGuard></PrivateRoute>} />
        <Route path="/share" element={<PrivateRoute inDemo={false}><ReaderGuard><ShareLinks /></ReaderGuard></PrivateRoute>} />
        <Route path="/share-links/new" element={<PrivateRoute inDemo={false}><ReaderGuard><NewShareLink /></ReaderGuard></PrivateRoute>} />
        <Route path="/share-links/:id" element={<PrivateRoute inDemo={false}><ShareLinkDetail /></PrivateRoute>} />
        <Route path="/share-requests/:id" element={<PrivateRoute inDemo={false}><ShareRequestPage /></PrivateRoute>} />
        <Route path="/account" element={<PrivateRoute inDemo={false}><Account /></PrivateRoute>} />
        <Route path="/account/invoices" element={<PrivateRoute inDemo={false}><Invoices /></PrivateRoute>} />
      </Routes>
      {authenticated && !demo && <UpgradeHost />}
      </GuideProvider>
      </ChatProvider>
    </AuthContext.Provider>
  );
}
