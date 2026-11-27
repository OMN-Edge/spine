import { describe, expect, it } from 'vitest';
import { episodeName, episodeSubject } from './episode';

const t = (s: string, v?: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v?.[k] ?? ''));

describe('an untitled episode’s name', () => {
  it('says the kinds of document it holds, the place and the dates; the owner’s title wins', () => {
    const ep = { title: '', provider: 'Spitalul Exemplu', first_date: '2022-01-10', last_date: '2022-01-21', kinds: ['consultation_note', 'discharge_note', 'lab_result'] };
    expect(episodeName(ep, t)).toBe('Consultation, discharge note and lab result · Spitalul Exemplu · 2022-01-10 – 2022-01-21');
    expect(episodeName({ ...ep, kinds: ['lab_result'] }, t)).toBe('Lab result · Spitalul Exemplu · 2022-01-10 – 2022-01-21');
    expect(episodeName({ ...ep, title: 'Colică renală' }, t)).toBe('Colică renală');
  });

  it('says what it was about in its papers’ own words, from the paper that says why, and leaves out a place that is only the first paper’s', () => {
    const ep = { title: '', provider: 'Cabinet Exemplu', first_date: '2025-03-12', last_date: '2025-03-19', kinds: ['lab_result', 'consultation_note', 'discharge_note'] };
    const docs = [
      { title: 'Buletin de analize: hemoleucogramă', doc_type: 'lab_result', provider: 'Cabinet Exemplu' },
      { title: 'Bilet de externare: colică renală stângă', doc_type: 'discharge_note', provider: 'Spitalul Exemplu' },
      { title: 'Consultație: urologie', doc_type: 'consultation_note', provider: 'Spitalul Exemplu' },
    ];
    expect(episodeName(ep, t, undefined, episodeSubject(docs))).toBe('Colică renală stângă · 2025-03-12 – 2025-03-19');
    const bare = docs.map(d => ({ ...d, title: d.title.split(':')[0] }));
    expect(episodeName(ep, t, undefined, episodeSubject(bare))).toBe('Lab result, consultation and discharge note · 2025-03-12 – 2025-03-19');
    expect(episodeName(ep, t, undefined, episodeSubject(bare.slice(0, 1)))).toBe('Lab result, consultation and discharge note · Cabinet Exemplu · 2025-03-12 – 2025-03-19');
    expect(episodeName({ ...ep, title: 'Rinichi' }, t, undefined, episodeSubject(docs))).toBe('Rinichi');
  });

  it('takes the subject after a dash between spaces too, as a title written "Kind — subject" gives it', () => {
    expect(episodeSubject([{ title: 'Urology consultation — painful urination', doc_type: 'consultation_note' }]).subject).toBe('Painful urination');
    expect(episodeSubject([{ title: 'Ultrasound', doc_type: 'imaging' }]).subject).toBeNull();
  });
});
