import { describe, expect, it } from 'vitest';
import { SPECIALTIES, SPECIALTY_NAMES, foldSpecialty, specialtyKey } from '../specialties.js';

describe('the list of specialties', () => {
  it('finds every name in every language, and every other wording, as its own entry and no other', () => {
    const seen = new Map<string, string>();
    for (const s of SPECIALTIES) for (const wording of [s.en, ...s.also]) {
      expect(specialtyKey(wording), `${wording} (${s.key})`).toBe(s.key);
      const folded = foldSpecialty(wording);
      expect(seen.get(folded) ?? s.key, `"${wording}" is written for two entries`).toBe(s.key);
      seen.set(folded, s.key);
    }
  });

  it('has sixty entries, and no English name twice', () => {
    expect(SPECIALTIES).toHaveLength(60);
    expect(new Set(SPECIALTY_NAMES).size).toBe(60);
  });

  it('knows the names other countries give a specialty as wordings of it', () => {
    expect(specialtyKey('Hals-Nasen-Ohrenheilkunde')).toBe('otorhinolaryngology');
    expect(specialtyKey('Anesthésie-réanimation')).toBe('anesthesia_intensive_care');
    expect(specialtyKey('Malattie dell’apparato digerente')).toBe('gastroenterology');
    expect(specialtyKey('Oftalmología')).toBe('ophthalmology');
  });

  it('reads a stamp as it is written: the grade, capitals, accents and full stops aside', () => {
    expect(specialtyKey('medic specialist cardiolog')).toBe('cardiology');
    expect(specialtyKey('Medic primar ORL')).toBe('otorhinolaryngology');
    expect(specialtyKey('O.R.L.')).toBe('otorhinolaryngology');
    expect(specialtyKey('ENDOCRINOLOGIE')).toBe('endocrinology');
    expect(specialtyKey('Specialist în obstetrică-ginecologie')).toBe('obstetrics_gynecology');
    expect(specialtyKey('Cardiology')).toBe('cardiology');
  });

  it('keeps general medicine and family medicine apart, as the owner asked', () => {
    expect(specialtyKey('Medic primar M.G.')).toBe('general_medicine');
    expect(specialtyKey('medicină generală')).toBe('general_medicine');
    expect(specialtyKey('medic de familie')).toBe('family_medicine');
    expect(specialtyKey('M.F.')).toBe('family_medicine');
  });

  it('is none for a wording that is not on the list, and never a part of one', () => {
    expect(specialtyKey('cardiologie intervențională')).toBeNull();
    expect(specialtyKey('homeopatie')).toBeNull();
    expect(specialtyKey('Medic')).toBeNull();
    expect(specialtyKey(null)).toBeNull();
  });
});
