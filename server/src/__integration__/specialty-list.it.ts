import { expect, it } from 'vitest';
import { describeLive } from './support/live.js';
import { getChatLlm } from 'spine-core/llm/index.js';
import { specialtyKey } from 'spine-core/specialties.js';

/**
 * A consultation is filed under a name of Spine's list, however the paper writes the specialty and in whatever language (a grade before it, a short form, a practitioner's
 * title, a language the list is not written in), and its doctor's own specialty stays as the paper prints it: the owner found a line for every wording among the
 * consultations, and wanted the stamp kept as it is with what a consultation is filed under apart from it (2026-12-05). Invented papers, each a short consultation.
 */
const PAPERS: Array<[signature: string, key: string | null]> = [
  ['Dr. Ioana Model, medic primar ORL, parafa X10101', 'otorhinolaryngology'],
  ['Dr. Radu Specimen, medic specialist cardiolog, cod X20202', 'cardiology'],
  ['Dr. Ana Exemplu, Medic primar M.G., cod X30303', 'general_medicine'],
  ['Dr. Mihai Inventat — medic de familie, cod X40404', 'family_medicine'],
  ['Dr. Elena Probă, medic specialist ATI', 'anesthesia_intensive_care'],
  ['Dr. Dan Model, medic primar obstetrică-ginecologie', 'obstetrics_gynecology'],
  ['Dr. Maria Specimen, medic specialist BFT (recuperare, medicină fizică și balneologie)', 'physical_rehabilitation_medicine'],
  ['Dr. Paul Exemplu, medic primar boli infecțioase', 'infectious_diseases'],
  ['Dr. Irina Inventat, medic specialist diabet zaharat, nutriție și boli metabolice', 'diabetes_nutrition_metabolic_diseases'],
  ['Dr. Vlad Probă, medic stomatolog', 'dentistry'],
  ['Dr. med. Hans Muster, Facharzt für Hals-Nasen-Ohrenheilkunde', 'otorhinolaryngology'],
  ['Dr. med. Erika Beispiel, Fachärztin für Innere Medizin und Kardiologie', 'cardiology'],
  ['Dr. med. Karl Muster, Facharzt für Orthopädie und Unfallchirurgie', 'orthopedics_traumatology'],
  ['Dr Jeanne Exemple, Pneumologue', 'pneumology'],
  ['Dr Luc Modèle, Gynécologue-obstétricien', 'obstetrics_gynecology'],
  ['Dr. Minta Anna, kardiológus szakorvos', 'cardiology'],
  ['Dr. Példa Péter, bőrgyógyász szakorvos', 'dermatovenerology'],
  ['Mr John Sample, Consultant Urologist', 'urology'],
  ['Dott.ssa Maria Esempio, specialista in Malattie dell’apparato digerente', 'gastroenterology'],
  ['Dra. Ana Ejemplo, médica especialista en Oftalmología', 'ophthalmology'],
  // On no list: kept as printed, a name of the list is never put in its place.
  ['Dr. Sorin Model, medic specialist homeopatie', null],
];

const paper = (signature: string) => `--- page 1 ---
CLINICA EXEMPLU
Fișă de consultație / Consultation note
Data: 03.11.2025
Pacient: Ana Exemplu
Motivul prezentării: control periodic
Examen clinic: fără modificări
Recomandări: revine la control peste 6 luni
${signature}`;

/** The words of a signature that say the specialty, as a reader would know them again in what was kept as printed. */
const PRINTED: Record<string, RegExp> = { 'medic primar ORL': /orl/i, 'Medic primar M.G.': /m\.?\s?g/i, 'Hals-Nasen-Ohrenheilkunde': /hals|hno/i, kardiológus: /kardiol/i, Pneumologue: /pneumolog/i, 'Consultant Urologist': /urolog/i };

describeLive('a consultation is filed under a name of the list, and its doctor\'s specialty stays as printed', () => {
  it('files twenty consultations in six languages, makes no listed name of a specialty that is on no list, and does not rewrite the doctor\'s', async () => {
    const wrong: string[] = [];
    const rewritten: string[] = [];
    for (const [signature, key] of PAPERS) {
      const result = await getChatLlm().extractFields(paper(signature), [], []);
      const field = result.fields.find(f => f.label === 'specialty')?.value ?? null;
      const got = specialtyKey(field);
      if (got !== key) wrong.push(`"${signature}": field "${field}", filed ${got ?? 'nowhere'} (wanted ${key ?? 'nowhere'})`);
      const doctor = result.doctors[0]?.specialty ?? null;
      for (const [words, known] of Object.entries(PRINTED)) if (signature.includes(words) && !known.test(doctor ?? '')) rewritten.push(`"${signature}": the doctor's specialty was kept as "${doctor}"`);
    }
    console.log(`consultations filed: ${PAPERS.length - wrong.length} of ${PAPERS.length}${wrong.length ? `\n${wrong.join('\n')}` : ''}\ndoctors' specialties rewritten: ${rewritten.length}${rewritten.length ? `\n${rewritten.join('\n')}` : ''}`);
    // What must hold whatever the model says: nearly all are filed, the one on no list is given no listed name, and the doctor's own wording is the paper's.
    expect(wrong.filter(w => w.includes('homeopatie')), 'a specialty on no list is not made one of the list').toEqual([]);
    expect(wrong.length, wrong.join('\n')).toBeLessThanOrEqual(2);
    expect(rewritten.length, rewritten.join('\n')).toBeLessThanOrEqual(1);
  }, 600_000);
});
