/**
 * Why the person whose records were open is no longer this account's to open: what the page tells the one it happened to. A guest's access was paused
 * or ended by the account that keeps the records; an owner's records were taken over by the person they are of (SECURITY.md M-51), who paused the
 * former owner's access with it. Read from the grants as the server now lists them (active and paused ones; an ended one is not listed).
 */
export interface Gone { name: string; why: 'paused' | 'ended' | 'taken'; by: string }

interface WasOpen { id: string; name: string; shared?: { owner: string } }
interface Grant { id: string; profile_id: string; owner_email: string; state: string }

/** `null` when nothing happened to anyone: the person was this account's own and is gone some other way (deleted on another device). */
export function whyGone(was: WasOpen, received: Grant[]): Gone | null {
  if (was.id.startsWith('grant:')) {
    const grant = received.find(g => `grant:${g.id}` === was.id);
    const by = grant?.owner_email ?? was.shared?.owner ?? '';
    return { name: was.name, why: grant?.state === 'paused' ? 'paused' : 'ended', by };
  }
  // Taking over leaves the former owner a paused grant of the same person, from the person's own account.
  const back = received.find(g => g.profile_id === was.id);
  return back ? { name: was.name, why: 'taken', by: back.owner_email } : null;
}

/**
 * Whether the strip that says so still stands as the page moves from `from` to `to`. A take-over is expected (the person turned eighteen), so
 * its strip goes by itself once the person has been on People, where the records are seen to be gone; a pause or an end stays until dismissed.
 */
export const goneStands = (gone: Gone, from: string, to: string): boolean => gone.why !== 'taken' || from !== '/profiles' || to === '/profiles';
