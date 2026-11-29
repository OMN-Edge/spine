import { describe, expect, it } from 'vitest';
import { goneStands, whyGone } from './person-gone';

const andreiHeld = { id: 'grant:g1', name: 'Matei Exemplu', shared: { owner: 'ioana@example.com' } };

describe('whyGone', () => {
  it('a guest whose access was paused is told it was paused, and by whom', () => {
    expect(whyGone(andreiHeld, [{ id: 'g1', profile_id: 'p1', owner_email: 'ioana@example.com', state: 'paused' }])).toEqual({ name: 'Matei Exemplu', why: 'paused', by: 'ioana@example.com' });
  });

  it('a guest whose access was ended (no longer listed) is told it ended', () => {
    expect(whyGone(andreiHeld, [])).toEqual({ name: 'Matei Exemplu', why: 'ended', by: 'ioana@example.com' });
  });

  it('an owner whose records the person took over is told so, by the person', () => {
    const ioanaHeld = { id: 'p2', name: 'Alex Exemplu' };
    expect(whyGone(ioanaHeld, [{ id: 'g9', profile_id: 'p2', owner_email: 'alex@example.com', state: 'paused' }])).toEqual({ name: 'Alex Exemplu', why: 'taken', by: 'alex@example.com' });
  });

  it('an own person gone with nothing granted back is not said to be taken over', () => {
    expect(whyGone({ id: 'p3', name: 'Gheorghe Exemplu' }, [])).toBeNull();
  });
});

describe('goneStands', () => {
  const taken = { name: 'Matei Exemplu', why: 'taken' as const, by: 'matei@example.com' };
  const paused = { name: 'Matei Exemplu', why: 'paused' as const, by: 'ioana@example.com' };

  it('a take-over is said until People has been seen, then goes by itself', () => {
    expect(goneStands(taken, '/', '/profiles')).toBe(true);
    expect(goneStands(taken, '/profiles', '/people/p2')).toBe(false);
    expect(goneStands(taken, '/', '/account')).toBe(true);
  });

  it('a pause or an end stays until dismissed', () => {
    expect(goneStands(paused, '/profiles', '/')).toBe(true);
    expect(goneStands({ ...paused, why: 'ended' }, '/profiles', '/')).toBe(true);
  });
});
