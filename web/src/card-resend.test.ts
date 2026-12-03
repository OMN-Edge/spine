import { describe, expect, it, vi } from 'vitest';
import { rememberCard, sendWaitingCard } from './card-resend';

/** A card whose person was renamed while their records were closed is sent again when they are opened. */
describe('the card of a person changed from another person’s records', () => {
  const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };

  it('is sent once, at their next opening, and not at another person’s', async () => {
    const storage = store(); const send = vi.fn(async () => undefined);
    rememberCard('ana', storage);
    await sendWaitingCard('ion', send, storage);
    expect(send).not.toHaveBeenCalled();
    await sendWaitingCard('ana', send, storage);
    await sendWaitingCard('ana', send, storage);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('is kept for the next opening when it could not be sent', async () => {
    const storage = store();
    rememberCard('ana', storage);
    await sendWaitingCard('ana', async () => { throw new Error('offline'); }, storage);
    const send = vi.fn(async () => undefined);
    await sendWaitingCard('ana', send, storage);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
