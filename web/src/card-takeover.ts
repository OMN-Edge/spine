/**
 * The emergency card of a person whose records this account took over. The card was published by the account that kept the records before, and moving it here
 * (`POST /api/emergency/take-over`) is asked once the records are this account's. When that fails the card stays with the old account, which can still change
 * it or turn it off: so the failure is remembered in this browser, by person, and the card's page asks again and says so until it has worked.
 */
const slot = (profile: string) => `spine.card-to-take:${profile}`;

interface Deps { takeOver: () => Promise<unknown>; storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> }
const kept = (deps: Deps) => deps.storage ?? localStorage;

/** After a take-over of the records: moves the card, and remembers it is still to be moved when that fails. Answers whether it moved. */
export async function takeCardOver(profile: string, deps: Deps): Promise<boolean> {
  try {
    await deps.takeOver();
    try { kept(deps).removeItem(slot(profile)); } catch { /* nothing was kept */ }
    return true;
  } catch {
    try { kept(deps).setItem(slot(profile), '1'); } catch { /* remembered nowhere: the card's page cannot ask again by itself */ }
    return false;
  }
}

/** On the card's page: 'moved' when there was nothing to do or it has now worked, 'waiting' when the card is still the old account's. */
export async function cardStillToTake(profile: string, deps: Deps): Promise<'moved' | 'waiting'> {
  let waiting = false;
  try { waiting = kept(deps).getItem(slot(profile)) === '1'; } catch { /* a store that cannot be read remembers nothing */ }
  if (!waiting) return 'moved';
  return (await takeCardOver(profile, deps)) ? 'moved' : 'waiting';
}
