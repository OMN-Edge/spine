import { createContext, useContext } from 'react';

export interface AuthContextValue {
  authenticated: boolean;
  /** Who is signed in — shown in the nav, since an instance can have several users. */
  email: string;
  setAuthenticated: (v: boolean, email?: string) => void;
  /** What the account still has to agree to before the app shows anything; null when it has agreed. */
  consentNeeded: { health: boolean; terms: boolean } | null | undefined;
  consentGiven: () => void;
  /** The language the account is set to (its mail is written in it, and the screens and a new share link start in it), or null while none is. */
  language: string | null;
  /** The account has no vault yet and is asked to make one. */
  vaultNeeded: boolean;
  vaultMade: () => void;
  /** Whether the records are open on this device (the vault is opened with a key made from the password). */
  deviceState: 'starting' | 'locked' | 'open';
  deviceOpened: () => void;
  /** The demo is open: sample records in this browser's memory, with no account and no vault behind them. */
  demo: boolean;
  /** Starts the demo and loads the sample records; throws if the core could not start. */
  startDemo: (language: import('./api').DemoLanguage) => Promise<void>;
  /** Ends the demo; what was in it is gone. */
  leaveDemo: () => Promise<void>;
  /** The demo was opened at `/demo` from a browser signed in to an account (a tab of its own): leaving it goes back to that account's records. */
  demoFromAccount: boolean;
  /** What the visitor may upload of their own in the demo, or null where the operator has not let them (SECURITY.md M-39). */
  demoUploads: { uploads: number; pages: number } | null;
  /** Whether the visitor has agreed, in this demo, to their files being read by the model; asked before the first upload. */
  demoAgreed: boolean;
  agreeDemo: () => void;
}

export const AuthContext = createContext<AuthContextValue>({
  authenticated: false,
  email: '',
  setAuthenticated: () => {},
  consentNeeded: null,
  consentGiven: () => {},
  language: null,
  vaultNeeded: false,
  vaultMade: () => {},
  deviceState: 'open',
  deviceOpened: () => {},
  demo: false,
  startDemo: async () => {},
  leaveDemo: async () => {},
  demoFromAccount: false,
  demoUploads: null,
  demoAgreed: false,
  agreeDemo: () => {},
});

export const useAuth = () => useContext(AuthContext);

/**
 * A one-time link carries its token in the URL fragment, which the server never
 * sees. Read it once and remove it from the address bar, so it does not sit in
 * the history or get copied along with the page.
 */
export function takeTokenFromUrl(): string {
  const token = window.location.hash.replace(/^#/, '');
  if (token) window.history.replaceState(null, '', window.location.pathname);
  return token;
}

/** Where the logo of a page outside the records leads: the front page, which is not "/" for someone signed in (their records are). */
export const frontPage = (authenticated: boolean): string => (authenticated ? '/home' : '/');
