import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ANSWERS, answersText, languageChoices, spokenText } from './practice-words';

const german: Record<string, string> = { 'Usually within a day': 'In der Regel innerhalb eines Tages' };
const t = (s: string) => german[s] ?? s;

/** A doctor typed their languages with commas and a sentence for when they answer, and every reader met both as typed (the review of 2026-12-11). */
describe('a practice profile’s languages and answering time', () => {
  it('names the languages in the reader’s language, and one typed before there was a list as it was typed', () => {
    expect(spokenText(['ro', 'en'], 'de')).toBe('Rumänisch, Englisch');
    expect(spokenText(['ro', 'en'], 'en')).toBe('Romanian, English');
    expect(spokenText(['Romanian', 'en'], 'de')).toBe('Romanian, Englisch');
  });

  it('says a ready sentence in the reader’s words and the doctor’s own words as written', () => {
    expect(answersText('within-a-day', t)).toBe('In der Regel innerhalb eines Tages');
    expect(answersText('Weekdays, usually within a day', t)).toBe('Weekdays, usually within a day');
    expect(ANSWERS.map(a => a.code)).toEqual(['within-a-day', 'within-days', 'working-days', 'no-messages']);
  });

  it('offers every language once, by name', () => {
    const choices = languageChoices('en');
    expect(choices.find(c => c.value === 'ro')?.label).toBe('Romanian');
    expect(new Set(choices.map(c => c.value)).size).toBe(choices.length);
  });

  it('is what the form, the profile and the patient’s conversation all use, with nothing typed with commas', () => {
    const page = readFileSync(new URL('./pages/Practice.tsx', import.meta.url), 'utf8');
    expect(page).toContain('spokenText(practice.languages, lang)');
    expect(page).toContain('answersText(practice.hours, t)');
    expect(page).not.toContain("split(',')");
    expect(readFileSync(new URL('./components/practice/Doctors.tsx', import.meta.url), 'utf8')).toContain('answersText(connection.doctor.hours, t)');
  });
});
