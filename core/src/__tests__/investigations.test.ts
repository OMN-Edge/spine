import { describe, expect, it } from 'vitest';
import { cleanSpecialty } from '../doctors.js';
import { investigationsOf } from '../investigations.js';
import { demoArchiveOf } from '../testing/clinic/restore.js';

/** What the real model wrote for each paper (`investigations.it.ts`, 2026-12-04), and the words of the other languages papers come in. */
describe('the kind of an investigation', () => {
  it.each([
    ['ecg', ['ECG', 'EKG', 'Holter ECG 24 h', 'Électrocardiogramme', 'Elettrocardiogramma', 'Langzeit-EKG']],
    ['ultrasound', ['ecografic', 'ecografie abdominală', 'Ecocardiografie transtoracică', 'Échographie', 'Ultraschall', 'Ultrasound', 'Eco-Doppler']],
    ['xray', ['Rx', 'Radiografie', 'X-ray', 'Röntgen', 'Radiographie', 'Mamografie']],
    ['ct', ['CT', 'Angio-CT', 'Tomografie computerizată', 'TAC', 'Scanner thoracique']],
    ['mri', ['RMN', 'IRM', 'MRT', 'RM', 'Rezonanță magnetică', 'Résonance magnétique']],
    ['endoscopy', ['Endoscopie digestivă superioară', 'Colonoscopie', 'Gastroskopie', 'Koloskopie']],
    ['other', ['EEG', 'Electroencefalogramă', 'Spirometrie']],
  ])('%s', (kind, words) => {
    for (const modality of words) expect(investigationsOf({ modality }), modality).toEqual([kind]);
  });

  it('is told by the title where nothing was read of it, and by what was read where the title names another', () => {
    expect(investigationsOf({ title: 'Electrocardiogramă de repaus', modality: null })).toEqual(['ecg']);
    expect(investigationsOf({ title: 'Control după radiografie', modality: 'CT' })).toEqual(['ct']);
    expect(investigationsOf({ title: null, modality: 'ECG, ecocardiografie' })).toEqual(['ecg', 'ultrasound']);
    expect(investigationsOf({ title: 'Rezultat' })).toEqual(['other']);
  });

  it('is every kind but a CT in the sample archive', () => {
    const kinds = demoArchiveOf().records.map(r => r.file.documents[0]!).filter(d => d.doc_type === 'imaging').flatMap(d => investigationsOf({ title: null, modality: d.fields.find(f => f.label === 'modality')?.value }));
    expect([...new Set(kinds)].sort()).toEqual(['ecg', 'endoscopy', 'mri', 'ultrasound', 'xray']);
  });
});

describe('a specialty', () => {
  it('is kept without the grade before it, as the real model read it on the sample (2026-12-04)', () => {
    expect(['medic primar endocrinologie', 'medic specialist în neurologie', 'medic de familie', 'cardiologie', 'medic radiolog', 'Medic primar'].map(cleanSpecialty))
      .toEqual(['endocrinologie', 'neurologie', 'medicină de familie', 'cardiologie', 'medic radiolog', null]);
  });

  // "Medic primar M.G." came back from the translation as "Primary care physician G.P." on the owner's shared link (2026-12-05).
  it('writes out a stamp’s short forms, with or without a grade before them', () => {
    expect(['Medic primar M.G.', 'MG', 'm.f.', 'medic specialist MF'].map(cleanSpecialty)).toEqual(['medicină generală', 'medicină generală', 'medicină de familie', 'medicină de familie']);
    expect(cleanSpecialty('MG cardiologie'), 'only where it is the whole of it').toBe('MG cardiologie');
  });
});
