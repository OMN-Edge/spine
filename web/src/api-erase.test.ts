import { afterEach, describe, expect, it, vi } from 'vitest';
import { vaultState } from './crypto/vault-state';
import * as sealed from './crypto/sealed-cache';
import { api } from './api';

/** After the records are erased on the server, this browser must not show them at the next sign-in: the open core is locked and the sealed copy dropped. */
describe('erasing the records', () => {
  afterEach(() => vi.restoreAllMocks());
  const arrange = () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ wiped: true, deleted: true, ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const lock = vi.spyOn(vaultState, 'lock').mockResolvedValue(undefined);
    const clear = vi.spyOn(sealed, 'clearSealedCache').mockResolvedValue(undefined);
    return { lock, clear };
  };

  it('a wipe locks the open core, whatever is unsaved, and drops the sealed copy', async () => {
    const { lock, clear } = arrange();
    await api.account.wipe('me@example.com');
    expect(lock).toHaveBeenCalledWith(true);
    expect(clear).toHaveBeenCalled();
  });

  it('deleting the account does the same', async () => {
    const { lock, clear } = arrange();
    await api.account.remove('me@example.com');
    expect(lock).toHaveBeenCalledWith(true);
    expect(clear).toHaveBeenCalled();
  });

  it('starting over from a reset link does, and a reset that keeps the records does not', async () => {
    const { lock, clear } = arrange();
    const change = { authValue: 'a', keys: {} as never };
    await api.auth.resetVault('t', change, false);
    expect(lock).not.toHaveBeenCalled();
    await api.auth.resetVault('t', change, true);
    expect(lock).toHaveBeenCalledWith(true);
    expect(clear).toHaveBeenCalled();
  });
});
