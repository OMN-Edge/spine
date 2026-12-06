import { useState, type FormEvent, type ReactNode } from 'react';
import { api, type DeskKeyView } from '../../api';
import { vaultState, OpenError } from '../../crypto/vault-state';
import type { UnlockedKeys } from '../../crypto/keys';
import { openSupportKey, receiveSupportKey, sealSupportKey, type SupportKeyPair } from '../../crypto/support';
import { useI18n } from '../../i18n';
import { Field } from '../AuthCard';
import { buttonClass } from '../buttons';

/**
 * The account's own keys on the operator's side, which stands outside the records' lock: the desk and the giving of the support key need them, the
 * other pages do not. Open when the records are open on this device; otherwise the password is asked once, and opens the records too.
 */
export function useUnlockedKeys(email: string | null): { unlocked: UnlockedKeys | null; unlock: (password: string) => Promise<boolean> } {
  const [unlocked, setUnlocked] = useState<UnlockedKeys | null>(() => vaultState.session()?.unlocked ?? null);
  const unlock = async (password: string) => {
    if (email && !vaultState.email()) vaultState.setEmail(email);
    try {
      const session = await vaultState.unlock(password);
      setUnlocked(session.unlocked);
      return true;
    } catch (err) {
      if (err instanceof OpenError) return false;
      throw err;
    }
  };
  return { unlocked, unlock };
}

/** One thing to do before the desk opens, in the look of the card that opens the records. */
export function DeskCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mx-auto mt-6 max-w-md rounded-lg border border-gray-200 bg-white p-6 shadow-[0_1px_2px_rgb(22_24_29/0.04),0_8px_24px_-12px_rgb(22_24_29/0.12)] sm:mt-14 sm:p-8">
      <h1 className="font-display text-[1.75rem] font-normal leading-tight text-gray-900 text-balance">{title}</h1>
      <div className="mt-4 text-sm text-gray-600">{children}</div>
    </div>
  );
}

/** Why the password is asked, and its field: in a card of its own (`DeskCard`) or inside a panel that is already there. */
export function PasswordPrompt({ unlock, text }: { unlock: (password: string) => Promise<boolean>; text: string }) {
  const { t } = useI18n();
  const [password, setPassword] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'wrong' | 'failed'>('idle');
  const go = async (e: FormEvent) => {
    e.preventDefault();
    setState('busy');
    try { setState((await unlock(password)) ? 'idle' : 'wrong'); } catch { setState('failed'); }
  };
  const error = state === 'wrong' ? t('That is not your password.') : state === 'failed' ? t('Could not open. Check your connection and try again.') : undefined;
  return (
    <form onSubmit={e => void go(e)} className="max-w-md">
      <p className="mb-4 text-sm text-gray-600">{text}</p>
      <Field label={t('Password')} type="password" autoFocus autoComplete="current-password" value={password} error={error}
        onChange={e => { setPassword(e.target.value); if (state !== 'busy') setState('idle'); }} />
      <button type="submit" disabled={state === 'busy' || !password} className={`${buttonClass} mt-1`}>{state === 'busy' ? t('Opening…') : t('Open')}</button>
    </form>
  );
}

/** Every support key this person holds, opened: the current one and the retired ones (older requests are sealed to those). One in a box is not theirs yet (`offeredKey`). */
export async function openDeskKeys(view: DeskKeyView, unlocked: UnlockedKeys): Promise<Map<string, SupportKeyPair>> {
  const out = new Map<string, SupportKeyPair>();
  for (const m of view.mine) {
    const key = view.keys.find(k => k.id === m.key_id);
    const pair = key && m.sealed ? await openSupportKey(unlocked, key.id, key.public_key, m.sealed) : null;
    if (pair) out.set(pair.id, pair);
  }
  return out;
}

/**
 * The current support key, when it came to this person in a box. Who made the box is only the server's word, so the key is taken (`takeKey`) after its code was
 * compared with the one the administrator's desk shows of the key it holds (SECURITY.md S-118).
 */
export async function offeredKey(view: DeskKeyView, unlocked: UnlockedKeys): Promise<SupportKeyPair | null> {
  const key = view.keys.find(k => k.id === view.current);
  const m = view.mine.find(h => h.key_id === view.current);
  return key && m?.boxed && m.giver_public_key ? receiveSupportKey(unlocked, key.id, key.public_key, m.boxed, m.giver_public_key) : null;
}

/** Keeps a key that was offered, sealed under this person's own account key from then on. */
export const takeKey = async (unlocked: UnlockedKeys, pair: SupportKeyPair) => api.desk.keep(pair.id, await sealSupportKey(unlocked, pair));
