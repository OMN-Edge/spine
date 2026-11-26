import { describe, expect, it } from 'vitest';
import { episodeName } from './episode';

const t = (s: string, v?: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v?.[k] ?? ''));

describe('an untitled episode’s name', () => {
  it('says the kinds of document it holds, the place and the dates; the owner’s title wins', () => {
    const ep = { title: '', provider: 'Spitalul Exemplu', first_date: '2022-01-10', last_date: '2022-01-21', kinds: ['consultation_note', 'discharge_note', 'lab_result'] };
    expect(episodeName(ep, t)).toBe('Consultation, discharge note and lab result · Spitalul Exemplu · 2022-01-10 – 2022-01-21');
    expect(episodeName({ ...ep, kinds: ['lab_result'] }, t)).toBe('Lab result · Spitalul Exemplu · 2022-01-10 – 2022-01-21');
    expect(episodeName({ ...ep, title: 'Colică renală' }, t)).toBe('Colică renală');
  });
});
