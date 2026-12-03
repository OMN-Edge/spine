import { useState, type FormEvent } from 'react';
import { api, type DeskKeyView } from '../../api';
import { vaultState, OpenError } from '../../crypto/vault-state';
import type { UnlockedKeys } from '../../crypto/keys';
import { openSupportKey, receiveSupportKey, sealSupportKey, type SupportKeyPair } from '../../crypto/support';
import { useI18n } from '../../i18n';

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

/** "Requests are sealed. Enter your password to read them." with the field. */
export function PasswordPrompt({ unlock, text }: { unlock: (password: string) => Promise<boolean>; text: string }) {
  const { t } = useI18n();
  const [password, setPassword] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'wrong' | 'failed'>('idle');
  const go = async (e: FormEvent) => {
    e.preventDefault();
    setState('busy');
    try { setState((await unlock(password)) ? 'idle' : 'wrong'); } catch { setState('failed'); }
  };
  return (
    <form onSubmit={e => void go(e)} className="max-w-md rounded-lg border border-gray-200 bg-white p-5">
      <p className="text-sm text-gray-800">{text}</p>
      <input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} aria-label={t('Password')} className="mt-3 w-full rounded border border-gray-300 px-3 py-1.5 text-sm" />
      {state === 'wrong' && <p role="alert" className="mt-2 text-sm text-red-700">{t('That is not the password.')}</p>}
      {state === 'failed' && <p role="alert" className="mt-2 text-sm text-red-700">{t('Could not open. Check your connection and try again.')}</p>}
      <button type="submit" disabled={state === 'busy' || !password} className="mt-3 rounded bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40">{state === 'busy' ? t('Opening…') : t('Open')}</button>
    </form>
  );
}

/**
 * Every support key this person holds, opened: the current one and the retired ones (older requests are sealed to those). A key given to them in a box is
 * opened with the giver's public key and kept sealed under their own account key from then on.
 */
export async function openDeskKeys(view: DeskKeyView, unlocked: UnlockedKeys): Promise<Map<string, SupportKeyPair>> {
  const out = new Map<string, SupportKeyPair>();
  for (const m of view.mine) {
    const key = view.keys.find(k => k.id === m.key_id);
    if (!key) continue;
    if (m.sealed) {
      const pair = await openSupportKey(unlocked, key.id, key.public_key, m.sealed);
      if (pair) out.set(key.id, pair);
    } else if (m.boxed && m.giver_public_key) {
      const pair = await receiveSupportKey(unlocked, key.id, key.public_key, m.boxed, m.giver_public_key);
      if (pair) {
        out.set(key.id, pair);
        await api.desk.keep(key.id, await sealSupportKey(unlocked, pair)).catch(() => undefined);
      }
    }
  }
  return out;
}
