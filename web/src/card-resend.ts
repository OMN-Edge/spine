/**
 * The emergency card starts from its person's name and birth date. When those are changed while another person's records are open, the card cannot be sent again
 * then: it is in the records that are closed. The person is remembered in this browser, and their card, if it is on, is sent when their records are next opened.
 */
const slot = (profile: string) => `spine.card-to-send:${profile}`;
type Kept = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function rememberCard(profile: string, storage: Kept = localStorage): void {
  try { storage.setItem(slot(profile), '1'); } catch { /* remembered nowhere: the card follows when it is next saved */ }
}

/** After a person's records are opened: sends the card that waits for it, and forgets it only once it was sent. */
export async function sendWaitingCard(profile: string, send: () => Promise<unknown>, storage: Kept = localStorage): Promise<void> {
  try {
    if (storage.getItem(slot(profile)) !== '1') return;
    await send();
    storage.removeItem(slot(profile));
  } catch { /* not reached, or a store that cannot be read: tried again at the next opening */ }
}
