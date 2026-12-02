import { useCallback, useEffect, useState } from 'react';
import { browserOf } from 'spine-core/browser-name';
import { api, ApiError, type SupportKind, type SupportRequestRow } from '../../api';
import { vaultState } from '../../crypto/vault-state';
import { keyCode, newRequest, openMessage, requestKeyForPerson, sealMessage } from '../../crypto/support';
import { pinSupportKey, supportKeyChanged } from '../../crypto/support-pin';
import { BUILD_VERSION } from '../../build-info';
import { device } from '../../core/client';

/**
 * A person's requests for help, opened on this device (SECURITY.md M-58): each request's key is sealed under the account's key, so any of the person's
 * devices reads them, and nobody else's. Loaded when the chat panel is open, and every few minutes otherwise, for the dot on the chat's button.
 */
export interface OpenedSupportMessage { seq: number; author: 'person' | 'support'; kind: SupportKind; at: string; name: string | null; text: string | null; payload: Record<string, unknown> | null }
export interface OpenedSupportRequest { row: SupportRequestRow; key: Uint8Array | null; topic: string | null; messages: OpenedSupportMessage[]; unread: boolean }

/** What goes with a request, listed to the person before they send it, and exactly this (section 2 of the design). Nothing from the records. */
export interface SupportContext { page: string; device: string; browser: string; version: string; language: string; records_open: boolean; help_shown: string[] }

export function supportContext(page: string, language: string, helpShown: string[]): SupportContext {
  const phone = window.matchMedia('(max-width: 767px)').matches || /iphone|android.*mobile/i.test(navigator.userAgent);
  return { page, device: phone ? 'a phone' : 'a computer', browser: browserOf(navigator.userAgent), version: BUILD_VERSION, language, records_open: device.isOpen(), help_shown: helpShown.slice(0, 8) };
}

const unlocked = () => vaultState.session()?.unlocked ?? null;

async function openRow(row: SupportRequestRow): Promise<OpenedSupportRequest> {
  const keys = unlocked();
  const key = keys ? await requestKeyForPerson(keys, row.id, row.wrapped_user) : null;
  const messages = await Promise.all(row.messages.map(async m => {
    const payload = key ? await openMessage<Record<string, unknown>>(key, row.id, m.author, m.kind, m.body) : null;
    return { seq: m.seq, author: m.author, kind: m.kind, at: m.at, name: m.name, text: typeof payload?.text === 'string' ? payload.text : null, payload };
  }));
  const first = messages.find(m => m.author === 'person' && m.kind === 'text');
  const unread = row.last_from === 'support' && (!row.person_seen_at || row.person_seen_at < row.last_at);
  return { row, key, topic: first?.text ?? null, messages, unread };
}

export function useSupport(active: boolean) {
  const [key, setKey] = useState<{ id: string; public_key: string } | null | undefined>(undefined);
  const [records, setRecords] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [requests, setRequests] = useState<OpenedSupportRequest[] | null>(null);
  const [hours, setHours] = useState<{ now: boolean; next: string | null } | null>(null);
  const refresh = useCallback(async () => {
    if (!unlocked()) return;
    const [k, r] = await Promise.all([api.support.key().catch(() => null), api.support.requests().catch(() => null)]);
    setKey(k?.key ?? null);
    setRecords(!!k?.records);
    if (k?.key) setCode(await keyCode(k.key.public_key, 'support'));
    if (r) setRequests(await Promise.all(r.requests.map(openRow)));
  }, []);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, active ? 30_000 : 300_000);
    return () => window.clearInterval(timer);
  }, [refresh, active]);
  const loadHours = useCallback(async () => { setHours(await api.support.hours().catch(() => null)); }, []);

  /** Writes to a person: into the open request if there is one, else a new one with what goes with it. */
  const write = useCallback(async (text: string, context: SupportContext): Promise<string> => {
    const keys = unlocked();
    if (!keys) throw new ApiError('Open your records first.', 0);
    const open = requests?.find(r => r.row.state !== 'closed' && r.key);
    if (open?.key) {
      await api.support.write(open.row.id, 'text', await sealMessage(open.key, open.row.id, 'person', 'text', { text }));
      await refresh();
      return open.row.id;
    }
    const k = key ?? (await api.support.key()).key;
    if (!k) throw new ApiError('Nobody answers here yet.', 0, 'no_key');
    // Not sealed to a key other than the one this browser wrote to before until the person has compared its code (S-80).
    if (supportKeyChanged(keys.publicKey, k.public_key)) throw new ApiError('The support key has changed.', 0, 'key_changed');
    const made = await newRequest(keys, k, text, context);
    await api.support.open({ id: made.id, key_id: made.key_id, wrapped_user: made.wrapped_user, wrapped_support: made.wrapped_support, context: made.context, body: made.body });
    pinSupportKey(keys.publicKey, k.public_key);
    await refresh();
    return made.id;
  }, [requests, key, refresh]);

  /** The person's answer in a request (a reply, or the records' yes, no or stop). */
  const answer = useCallback(async (r: OpenedSupportRequest, kind: SupportKind, payload: Record<string, unknown>) => {
    if (!r.key) return;
    await api.support.write(r.row.id, kind, await sealMessage(r.key, r.row.id, 'person', kind, payload));
    await refresh();
  }, [refresh]);

  /** The person compared the new key's code with the one support gave them, and they match: this browser writes to it from now on. */
  const acceptKey = useCallback(() => {
    const keys = unlocked();
    if (keys && key) pinSupportKey(keys.publicKey, key.public_key);
  }, [key]);

  const seen = useCallback(async (id: string) => { await api.support.seen(id).catch(() => undefined); setRequests(rs => rs?.map(r => (r.row.id === id ? { ...r, unread: false } : r)) ?? rs); }, []);
  const remove = useCallback(async (id: string) => { await api.support.remove(id); await refresh(); }, [refresh]);
  return { key, code, records, requests, hours, loadHours, refresh, write, answer, acceptKey, seen, remove, unread: requests?.filter(r => r.unread).length ?? 0 };
}
