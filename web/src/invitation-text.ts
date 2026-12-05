import type { DelegationRole } from 'spine-core/store/types';

/**
 * What an invitation says it is, on the page its link opens (signed out) and on the card that offers it (signed in): who invites, to whose
 * records, and what the one invited may do. `owner` is the name the one who invites goes by, with their address where it is known; `person`
 * is whose records, as the invitation's sealed note names them, or empty for an invitation that carries no names; `theirOwn` where the person
 * is the one who invites.
 */
export function invitationText(t: (english: string, values?: Record<string, string>) => string, role: DelegationRole, owner: string, person: string, theirOwn = false): string {
  if (role === 'self') return t('{owner} invites you into your own records, which they have kept until now. You will be able to read and change them.', { owner });
  if (!person) {
    return role === 'guardian'
      ? t('{owner} invites you to look after the records of someone they care for. You will be able to read and change them.', { owner })
      : t('{owner} invites you to read the records of someone they care for. You will not be able to change them.', { owner });
  }
  if (theirOwn) {
    return role === 'guardian'
      ? t('{owner} invites you to look after their own records. You will be able to read and change them.', { owner })
      : t('{owner} invites you to read their own records. You will not be able to change them.', { owner });
  }
  return role === 'guardian'
    ? t('{owner} invites you to look after {person}’s records. You will be able to read and change them.', { owner, person })
    : t('{owner} invites you to read {person}’s records. You will not be able to change them.', { owner, person });
}

/** Who invites, as the invitation names them: their own name with the address beside it where both are known. */
export const inviterName = (name: string | null | undefined, email: string | null | undefined, someone: string): string =>
  name && email ? `${name} (${email})` : name || email || someone;
