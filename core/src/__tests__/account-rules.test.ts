import { describe, it, expect } from 'vitest';
import { personMessage, reminderDatesPlan, seatRefusal, sharePut } from '../store/account-rules.js';
import { MAX_CARDS } from '../store/account-rows.js';

/** The decisions both adapters of the accounts ask (store/account-rules.ts): each refusal in the order the routes have always met them. */
describe('the accounts’ rules', () => {
  const NOW = '2026-06-01T00:00:00.000Z';
  const rules = { seats: 6, cooldownDays: 30 };
  const seat = { organizerId: 'org', alreadyMember: false, isOrganizer: false, left: null, seatsTaken: 2 };

  it('give a seat, or say why not, the code first and the seats last', () => {
    expect(seatRefusal(seat, NOW, rules)).toBeNull();
    expect(seatRefusal({ ...seat, organizerId: null, alreadyMember: true }, NOW, rules)).toBe('invalid');
    expect(seatRefusal({ ...seat, alreadyMember: true, isOrganizer: true }, NOW, rules)).toBe('already_member');
    expect(seatRefusal({ ...seat, isOrganizer: true }, NOW, rules)).toBe('is_organizer');
    expect(seatRefusal({ ...seat, left: { organizer_id: 'another', left_at: '2026-05-20T00:00:00.000Z' } }, NOW, rules)).toBe('cooldown');
    expect(seatRefusal({ ...seat, left: { organizer_id: 'org', left_at: '2026-05-20T00:00:00.000Z' } }, NOW, rules)).toBeNull(); // back to the same plan
    expect(seatRefusal({ ...seat, left: { organizer_id: 'another', left_at: '2026-04-01T00:00:00.000Z' } }, NOW, rules)).toBeNull();
    expect(seatRefusal({ ...seat, seatsTaken: 5 }, NOW, rules)).toBe('full'); // the organizer holds the sixth
  });

  it('put a share where nothing was, replace the owner’s own, and refuse an address that ended, another’s, or a card too many', () => {
    const none = { have: null, ended: false, liveCards: 0 };
    expect(sharePut(none, 'a', 'share')).toBe('insert');
    expect(sharePut({ ...none, ended: true }, 'a', 'share')).toBe('revoked');
    expect(sharePut({ ...none, liveCards: MAX_CARDS }, 'a', 'card')).toBe('too_many_cards');
    expect(sharePut({ ...none, liveCards: MAX_CARDS }, 'a', 'share')).toBe('insert');
    const mine = { user_id: 'a', kind: 'share', revoked_at: null };
    expect(sharePut({ ...none, have: mine }, 'a', 'share')).toBe('replace');
    expect(sharePut({ ...none, have: mine }, 'b', 'share')).toBe('taken');
    expect(sharePut({ ...none, have: mine }, 'a', 'card')).toBe('taken');
    expect(sharePut({ ...none, have: { ...mine, revoked_at: NOW } }, 'a', 'share')).toBe('revoked');
  });

  it('reopen a request on the person’s own text, only touch it on their answer about the records, and refuse what is not theirs', () => {
    const open = { user_id: 'a', state: 'answered' as const };
    const closed = { user_id: 'a', state: 'closed' as const };
    expect(personMessage(open, 'a', 'text', true)).toBe('reopen');
    expect(personMessage(closed, 'a', 'text', false)).toBe('reopen');
    expect(personMessage(closed, 'a', 'text', true)).toBeNull(); // another is open: that one is where to write
    expect(personMessage(open, 'a', 'records_grant', false)).toBe('touch');
    expect(personMessage(closed, 'a', 'records_grant', false)).toBeNull();
    expect(personMessage(open, 'b', 'text', false)).toBeNull();
    expect(personMessage(null, 'a', 'text', false)).toBeNull();
  });

  it('replace one profile’s reminder dates, counting the others against the ceiling', () => {
    expect(reminderDatesPlan(5, ['x', 'y'], [{ id: 'y' }, { id: 'z' }], 5)).toEqual({ drop: ['x'] });
    expect(reminderDatesPlan(5, ['x', 'y'], [{ id: 'y' }, { id: 'z' }, { id: 'w' }], 5)).toBe('too_many');
  });
});
