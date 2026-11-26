import { describe, expect, it } from 'vitest';
import { autoLabel } from './NewShareLink';

/** A new link is named from what it shares, so the name is never asked for before the link can be made (T-59). Invented titles. */
const t = (s: string, v: Record<string, string | number> = {}) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''));
const none = { from: '', to: '', tag: '', stays: [], titles: [] };

describe('the name a new link starts with', () => {
  it('says what was chosen', () => {
    expect(autoLabel('all', none, t, 'en')).toBe('Everything');
    expect(autoLabel('tag', { ...none, tag: 'Thyroid' }, t, 'en')).toBe('Thyroid');
    expect(autoLabel('episode', { ...none, stays: ['Hospital stay, March 2025'] }, t, 'en')).toBe('Hospital stay, March 2025');
    expect(autoLabel('document_ids', { ...none, titles: ['Blood count', 'Discharge letter', 'Scan'] }, t, 'en')).toBe('Blood count +2 more');
    expect(autoLabel('', none, t, 'en')).toBe('');
  });

  it('names a whole year by the year, and a part of one by its months', () => {
    expect(autoLabel('date_range', { ...none, from: '2025-01-01', to: '2025-12-31' }, t, 'en')).toBe('2025');
    expect(autoLabel('date_range', { ...none, from: '2025-01-01', to: '2025-06-30' }, t, 'en')).toBe('Jan to Jun 2025');
    expect(autoLabel('date_range', { ...none, from: '2024-11-01', to: '2025-02-28' }, t, 'en')).toBe('Nov 2024 to Feb 2025');
  });
});
