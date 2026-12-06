import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { goneStands } from './core/person-gone';
import { PERSON_GONE, dismissPersonGone, personGone, type Gone } from './core/client';
import { pendingInvite } from './invite';
import { markSelf, selfQuestion, type useProfiles } from './profiles';

/** What the app's frame does on every page besides drawing it (`App.tsx`'s `Layout`), each a hook of its own. */
type People = ReturnType<typeof useProfiles>['people'];

/** The account holder's own person: an account made with one person, still named as it was made, is that person, marked once; any other is asked on the people page. */
export function useSelfMark(demo: boolean, people: People): void {
  useEffect(() => {
    const q = demo ? 'none' : selfQuestion(people?.profiles ?? null);
    if (typeof q === 'object') void markSelf({ id: q.mark }).catch(() => undefined);
  }, [demo, people]);
}

/** Signed in from an invitation's link: the invitation is the first thing shown, not empty records of one's own (T-94). */
export function useInvitationFirst(demo: boolean, people: People): void {
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    if (!demo && people && pendingInvite() && location.pathname === '/') navigate('/profiles#invitations', { replace: true });
  }, [demo, people, location.pathname, navigate]);
}

/**
 * The person whose records were open is not this account's to open any more (paused, ended, or taken over by them, SECURITY.md M-51): another person is
 * open now, and the page says which of these it was. A take-over's strip goes once People has been seen; a pause's or an end's waits for Dismiss.
 */
export function usePersonGone(): { gone: Gone | null; dismiss: () => void } {
  const location = useLocation();
  const [gone, setGone] = useState<Gone | null>(personGone());
  useEffect(() => {
    const said = (e: Event) => setGone((e as CustomEvent<Gone>).detail);
    window.addEventListener(PERSON_GONE, said);
    return () => window.removeEventListener(PERSON_GONE, said);
  }, []);
  const lastPath = useRef(location.pathname);
  useEffect(() => {
    if (gone && !goneStands(gone, lastPath.current, location.pathname)) { dismissPersonGone(); setGone(null); }
    lastPath.current = location.pathname;
  }, [gone, location.pathname]);
  return { gone, dismiss: () => { dismissPersonGone(); setGone(null); } };
}
