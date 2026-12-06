import type { SeatRefusal, SupportKind, SupportState } from './types.js';
import { MAX_CARDS } from './account-rows.js';

/**
 * The decisions the accounts' repositories make, written once for both adapters (as `visibility.ts` is for the records). Each adapter gathers
 * the facts in its own transaction, with its own locks, and asks here what to do; neither decides a refusal of its own, so the two cannot
 * come to say different things of the same state.
 */

const DAY_MS = 24 * 3600e3;

/** What joining a family plan finds, read in the transaction that would take the seat. */
export interface SeatFacts {
  /** The invitation's organizer, or null when the code is wrong, used, expired or the organizer's own. */
  organizerId: string | null;
  alreadyMember: boolean;
  /** Others share this account's plan. */
  isOrganizer: boolean;
  /** The plan the account last left, and when. */
  left: { organizer_id: string; left_at: string } | null;
  /** The organizer's members now; the organizer holds a seat too. */
  seatsTaken: number;
}

/** Why a seat is refused, or null when it may be taken. */
export function seatRefusal(f: SeatFacts, now: string, rules: { seats: number; cooldownDays: number }): SeatRefusal | null {
  if (f.organizerId === null) return 'invalid';
  if (f.alreadyMember) return 'already_member';
  // An account others share cannot take a seat in another plan: they would be left on nothing.
  if (f.isOrganizer) return 'is_organizer';
  if (f.left && f.left.organizer_id !== f.organizerId && Date.parse(f.left.left_at) + rules.cooldownDays * DAY_MS > Date.parse(now)) return 'cooldown';
  if (f.seatsTaken + 1 >= rules.seats) return 'full';
  return null;
}

/** What sending a sealed share or card finds at its address. */
export interface SharePutFacts {
  /** The bundle there now, if any. */
  have: { user_id: string; kind: string; revoked_at: string | null } | null;
  /** The address was used by a share that ended (`ended_shares`); asked only when nothing is there. */
  ended: boolean;
  /** The account's live cards; counted only for a new card. */
  liveCards: number;
}

/** `insert` a new bundle, `replace` the one there, or why neither. */
export function sharePut(f: SharePutFacts, userId: string, kind: 'share' | 'card'): 'insert' | 'replace' | 'revoked' | 'taken' | 'too_many_cards' {
  if (!f.have) {
    // An address that ended is never used again: whoever kept an old link or card would be shown what someone else put there (S-90).
    if (f.ended) return 'revoked';
    // A card for each person the account keeps records for, and no more than a plan could have people.
    if (kind === 'card' && f.liveCards >= MAX_CARDS) return 'too_many_cards';
    return 'insert';
  }
  if (f.have.user_id !== userId || f.have.kind !== kind) return 'taken';
  if (f.have.revoked_at) return 'revoked';
  return 'replace';
}

/**
 * What a person's message does to their request: `reopen` asks for an answer again (their own text, which reopens a closed request when
 * they have no other open), `touch` only marks it seen (their yes or no to the records, which does not reopen one), and null refuses it.
 */
export function personMessage(request: { user_id: string; state: SupportState } | null, userId: string, kind: SupportKind, anotherOpen: boolean): 'reopen' | 'touch' | null {
  if (!request || request.user_id !== userId) return null;
  if (kind === 'records_grant' && request.state === 'closed') return null;
  if (kind !== 'text') return 'touch';
  if (request.state === 'closed' && anotherOpen) return null;
  return 'reopen';
}

/**
 * Of the reminder dates one profile holds, those a new list drops, or `too_many` when the account would hold more than `max`: the dates of
 * its other profiles count, this profile's are replaced by the list.
 */
export function reminderDatesPlan(total: number, held: string[], items: Array<{ id: string }>, max: number): { drop: string[] } | 'too_many' {
  if (total - held.length + items.length > max) return 'too_many';
  const named = new Set(items.map(i => i.id));
  return { drop: held.filter(id => !named.has(id)) };
}
