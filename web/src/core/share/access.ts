import { useCallback, useEffect, useRef, useState } from 'react';
import { reader, readingShare } from '../client';
import { newVisitorKeys, sharePassCheck, unwrapShareKey } from './keys';
import { visitorCode } from 'spine-core/share-code';

/** Where the recipient's page stands with a link: found out from the server, then, with the key, opened in the page's own core. */
/** `limit`: the owner's plan has used up the month's views or bytes of its links (the link opens again next month). `paused`: a fair-use ceiling, said without a reason or a time. */
/** `gone`: the link has ended (revoked or past its time); `unknown`: the server does not know it (never made, or ended long ago and forgotten). */
export type ShareAccess = 'checking' | 'gone' | 'unknown' | 'needed' | 'pending' | 'denied' | 'open' | 'broken' | 'limit' | 'paused';


const keyName = (id: string) => `spine-share-key:${id}`;
const requestName = (id: string) => `spine-share-request:${id}`;

/** What is kept for this tab only, so a reload does not ask the owner again. */
const remember = (name: string, value: string | null) => {
  try { if (value === null) sessionStorage.removeItem(name); else sessionStorage.setItem(name, value); } catch { /* a private window: the page asks again after a reload */ }
};
const recall = (name: string): string | null => {
  try { return sessionStorage.getItem(name); } catch { return null; }
};

/** The key in the address after the `#`: read once and taken out of the address bar, so it is not copied along with the page. */
function takeKeyFromAddress(): string | null {
  const hash = window.location.hash.replace(/^#/, '');
  if (!hash) return null;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return /^[A-Za-z0-9_-]{43}$/.test(hash) ? hash : null;
}

export function useShareAccess(shareId: string | undefined): { state: ShareAccess; ask: (note: string) => Promise<void>; error: string; code: string } {
  const [state, setState] = useState<ShareAccess>('checking');
  const [error, setError] = useState('');
  // The code this browser's key makes, which the visitor reads to the owner so the owner can tell the request is theirs (SECURITY.md S-40).
  const [code, setCode] = useState('');
  const live = useRef(true);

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
    for (;;) {
      if (!live.current) return;
      const res = await fetch(`/api/shared/${encodeURIComponent(id)}/access-request/${encodeURIComponent(request.rid)}`);
      if (res.status === 410 || res.status === 404) { setState(res.status === 410 ? 'gone' : 'unknown'); return; }
      if (res.ok) {
        const answer = (await res.json()) as { status: 'pending' | 'approved' | 'denied'; wrapped_key: string | null };
        if (answer.status === 'denied') { setState('denied'); return; }
        if (answer.status === 'approved' && answer.wrapped_key) {
          const key = await unwrapShareKey(answer.wrapped_key, request);
          if (!key) { setState('broken'); return; }
          // The request is kept: when the key changes, this browser finds the new one there, or that it was not given it (SECURITY.md S-92).
          await open(id, key);
          return;
        }
      }
      await new Promise(r => setTimeout(r, 3000));
    }
  }, [open]);

  useEffect(() => {
    live.current = true;
    if (!shareId) return;
    const id = shareId;
    void (async () => {
      const meta = await fetch(`/api/shared/${encodeURIComponent(id)}/meta`).catch(() => null);
      if (!live.current) return;
      if (!meta || meta.status === 404 || meta.status === 410) { setState(meta?.status === 410 ? 'gone' : 'unknown'); return; }
      if (!meta.ok) { setState('broken'); return; }
      const needsApproval = ((await meta.json()) as { approval: boolean }).approval;
      const key = takeKeyFromAddress() ?? recall(keyName(id));
      if (key && ((await open(id, key)) || !needsApproval)) return;
      if (!needsApproval) { setState('broken'); return; }
      if (recall(requestName(id))) { setState('pending'); await poll(id); return; }
      setState('needed');
    })();
    return () => { live.current = false; };
  }, [shareId, open, poll]);

  const ask = useCallback(async (note: string) => {
    if (!shareId) return;
    setError('');
    const keys = await newVisitorKeys();
    const res = await fetch(`/api/shared/${encodeURIComponent(shareId)}/access-request`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: keys.publicKey, note }) });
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

  return { state, ask, error, code };
}
