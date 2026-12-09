import { useCallback, useEffect, useRef, useState } from 'react';
import { reader, readingShare } from '../client';
import { newVisitorKeys, sharePassCheck, unwrapShareKey } from './keys';
import { visitorCode } from 'spine-core/share-code';
import { jsonInit } from '../../http';

/**
 * Where the recipient's page stands with a link: found out from the server, then, with the key, opened in the page's own core. `gone`: the link has ended (revoked or past
 * its time); `unknown`: the server does not know it (never made, or ended long ago and forgotten). `limit`: the owner's plan has used up the month's views or bytes of its
 * links (the link opens again next month). `paused`: a fair-use ceiling, said without a reason or a time. `broken`: the address carries a key that is not one.
 * `later`: a link for an appointment that opens only from a time (`opensAt`), before which the server gives nothing; the address is left as it is, key and all.
 * `keyless`: it carries none, and this tab holds none: the key was taken out of the address when the link was opened, and the tab's storage that kept it
 * is gone (the tab closed, or a phone put it away), or the address was copied from the bar. Nothing is damaged: the link opens again from where it was sent.
 */
export type ShareAccess = 'checking' | 'later' | 'gone' | 'unknown' | 'needed' | 'pending' | 'denied' | 'open' | 'broken' | 'keyless' | 'limit' | 'paused';


const keyName = (id: string) => `spine-share-key:${id}`;
const requestName = (id: string) => `spine-share-request:${id}`;

/** What is kept for this tab only, so a reload does not ask the owner again. */
const remember = (name: string, value: string | null) => {
  try { if (value === null) sessionStorage.removeItem(name); else sessionStorage.setItem(name, value); } catch { /* a private window: the page asks again after a reload */ }
};
const recall = (name: string): string | null => {
  try { return sessionStorage.getItem(name); } catch { return null; }
};

/** What the part of an address after the `#` holds: a link's key, something that is not one (`given` but no key), or nothing. */
export function keyIn(hash: string): { key: string | null; given: boolean } {
  const value = hash.replace(/^#/, '');
  return { key: /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null, given: value !== '' };
}

/**
 * What to do when the address's `#` changes while the page is open: a phone's browser that finds the link's page already open in a tab brings that tab
 * back with the new address, a key in it, without loading the page again (iPhone's Safari does). A page not open yet tries again with it; an open one
 * takes it out of the bar, as on the way in; an address with nothing after the `#` changes nothing.
 */
export function onAddressChange(state: ShareAccess, hash: string): 'try-again' | 'take-out' | 'nothing' {
  if (!keyIn(hash).given) return 'nothing';
  return state === 'open' ? 'take-out' : 'try-again';
}

/** The key in the address after the `#`: read once and taken out of the address bar, so it is not copied along with the page. */
function takeKeyFromAddress(): { key: string | null; given: boolean } {
  const found = keyIn(window.location.hash);
  if (found.given) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return found;
}

/**
 * Asks at `url` what became of a visitor's request, every few seconds, until it has an answer or `live` says the page has gone (null).
 * A request that fails (the network gone for a moment, a phone waking) is asked again at the next turn: one such once stopped the waiting
 * for good, and the visitor stayed on "waiting" after the owner had approved.
 */
export async function waitForAnswer(
  url: string,
  live: () => boolean,
  { fetcher = fetch, pause = () => new Promise<void>(r => setTimeout(r, 3000)) }: { fetcher?: typeof fetch; pause?: () => Promise<void> } = {},
): Promise<{ status: 'gone' | 'unknown' | 'denied' } | { status: 'approved'; wrappedKey: string } | null> {
  for (;;) {
    if (!live()) return null;
    const res = await fetcher(url).catch(() => null);
    if (res && (res.status === 410 || res.status === 404)) return { status: res.status === 410 ? 'gone' : 'unknown' };
    if (res?.ok) {
      const answer = (await res.json().catch(() => null)) as { status: 'pending' | 'approved' | 'denied'; wrapped_key: string | null } | null;
      if (answer?.status === 'denied') return { status: 'denied' };
      if (answer?.status === 'approved' && answer.wrapped_key) return { status: 'approved', wrappedKey: answer.wrapped_key };
    }
    await pause();
  }
}

export function useShareAccess(shareId: string | undefined): { state: ShareAccess; ask: (note: string) => Promise<void>; error: string; code: string; opensAt: string | null } {
  const [state, setState] = useState<ShareAccess>('checking');
  const [opensAt, setOpensAt] = useState<string | null>(null);
  const [error, setError] = useState('');
  // The code this browser's key makes, which the visitor reads to the owner so the owner can tell the request is theirs (SECURITY.md S-40).
  const [code, setCode] = useState('');
  const live = useRef(true);
  /** Raised when a key arrives in the address of a page already open (`onAddressChange`), so the link is opened again with it. */
  const [attempt, setAttempt] = useState(0);
  const stateNow = useRef<ShareAccess>('checking');
  stateNow.current = state;
  useEffect(() => {
    const changed = () => {
      const what = onAddressChange(stateNow.current, window.location.hash);
      if (what === 'take-out') window.history.replaceState(null, '', window.location.pathname + window.location.search);
      if (what === 'try-again') { setState('checking'); setAttempt(n => n + 1); }
    };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);

  /** Whether the key is the link's: false once it was changed (approval turned on, someone else's access withdrawn). */
  const open = useCallback(async (id: string, key: string): Promise<boolean> => {
    try {
      await reader.openShare(id, key);
      readingShare(id, await sharePassCheck(key, id));
      remember(keyName(id), key);
      if (live.current) setState('open');
      return true;
    } catch (err) {
      remember(keyName(id), null);
      const status = (err as { status?: number }).status;
      if (live.current) setState(status === 410 ? 'gone' : status === 404 ? 'unknown' : status === 429 ? ((err as { code?: string }).code === 'fair_use' ? 'paused' : 'limit') : 'broken');
      return status !== 403;
    }
  }, []);

  /** Asks the server what became of this browser's request; an approval carries the key sealed to it. */
  const poll = useCallback(async (id: string) => {
    const stored = recall(requestName(id));
    if (!stored) return;
    const request = JSON.parse(stored) as { rid: string; publicKey: string; privateKey: string };
    void visitorCode(request.publicKey).then(c => { if (live.current) setCode(c); });
    const answer = await waitForAnswer(`/api/shared/${encodeURIComponent(id)}/access-request/${encodeURIComponent(request.rid)}`, () => live.current);
    if (!answer || !live.current) return;
    if (answer.status !== 'approved') { setState(answer.status); return; }
    const key = await unwrapShareKey(answer.wrappedKey, request);
    if (!key) { if (live.current) setState('broken'); return; }
    // The request is kept: when the key changes, this browser finds the new one there, or that it was not given it (SECURITY.md S-92).
    await open(id, key);
  }, [open]);

  useEffect(() => {
    live.current = true;
    if (!shareId) return;
    const id = shareId;
    void (async () => {
      const meta = await fetch(`/api/shared/${encodeURIComponent(id)}/meta`).catch(() => null);
      if (!live.current) return;
      if (!meta || meta.status === 404 || meta.status === 410) { setState(meta?.status === 410 ? 'gone' : 'unknown'); return; }
      if (meta.status === 403) {
        const said = (await meta.json().catch(() => ({}))) as { code?: string; opens_at?: string };
        if (said.code === 'not_yet' && said.opens_at && !Number.isNaN(Date.parse(said.opens_at))) { setOpensAt(said.opens_at); setState('later'); return; }
      }
      if (!meta.ok) { setState('broken'); return; }
      const needsApproval = ((await meta.json()) as { approval: boolean }).approval;
      const address = takeKeyFromAddress();
      const key = address.key ?? recall(keyName(id));
      if (key && ((await open(id, key)) || !needsApproval)) return;
      // An address with no key at all is not a damaged one: the tab that took the key out of it has forgotten it, or the address was copied from the bar.
      if (!needsApproval) { setState(address.given ? 'broken' : 'keyless'); return; }
      if (recall(requestName(id))) { setState('pending'); await poll(id); return; }
      setState('needed');
    })();
    return () => { live.current = false; };
  }, [shareId, open, poll, attempt]);

  const ask = useCallback(async (note: string) => {
    if (!shareId) return;
    setError('');
    const keys = await newVisitorKeys();
    const res = await fetch(`/api/shared/${encodeURIComponent(shareId)}/access-request`, jsonInit('POST', { key: keys.publicKey, note }));
    if (res.status === 410) { setState('gone'); return; }
    const body = (await res.json().catch(() => ({}))) as { request_id?: string; error?: string };
    if (!res.ok || !body.request_id) { setError(body.error ?? 'Could not send the request'); return; }
    remember(requestName(shareId), JSON.stringify({ rid: body.request_id, ...keys }));
    setCode(await visitorCode(keys.publicKey));
    setState('pending');
    void poll(shareId);
  }, [shareId, poll]);

  // Once open, the link is asked about again every half minute and when the tab comes back to the front: revoked or expired, the copy is
  // closed (the page's core stops, the key is forgotten) and the page says the link is no longer active. What was already on the screen was
  // seen; nothing more is read, translated or asked from it after that.
  useEffect(() => {
    if (state !== 'open' || !shareId) return;
    const id = shareId;
    let stopped = false;
    const check = async () => {
      if (stopped || document.visibilityState !== 'visible') return;
      const meta = await fetch(`/api/shared/${encodeURIComponent(id)}/meta`, { cache: 'no-store' }).catch(() => null);
      if (stopped || !meta || (meta.status !== 404 && meta.status !== 410)) return;
      stopped = true;
      remember(keyName(id), null);
      readingShare(null);
      await reader.lock(true).catch(() => undefined);
      if (live.current) setState('gone');
    };
    const timer = window.setInterval(() => void check(), 30_000);
    const onVisible = () => void check();
    document.addEventListener('visibilitychange', onVisible);
    return () => { stopped = true; window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [state, shareId]);

  return { state, ask, error, code, opensAt };
}
