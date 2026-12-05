import { expect, it } from 'vitest';
import { describeLive } from './support/live.js';
import { investigationsOf } from 'spine-core/investigations.js';
import { getChatLlm } from 'spine-core/llm/index.js';

/**
 * An investigation is read as one, and as the kind it is, so a doctor finds the ECGs and the MRIs (a doctor's feedback, 2026-12-04): whoever signs it, and a spirometry too, which was
 * taken for a consultation. A visit that only mentions an ECG stays a visit. Invented papers.
 */

const paper = (clinic: string, title: string, doctor: string, body: string) => `--- page 1 ---\n${clinic}\nPacient: Popa Mihai-Andrei\nData: 12.05.2026\n${title}\n${body}\nMedic: ${doctor}\n`;
const PAPERS: Array<[string, string]> = [
  ['ecg', paper('Policlinica Exemplu', 'Electrocardiogramă de repaus', 'Dr. Popescu Ion, cardiologie', 'Ritm sinusal, AV 76/min, ax QRS normal, PR 160 ms, fără modificări ST-T.\nConcluzie: EKG în limite normale.')],
  ['ecg', paper('Cabinet Cardio Exemplu', 'Raport monitorizare Holter 24 h', 'Dr. Popescu Ion, cardiologie', 'Ritm sinusal, AV medie 72/min, 14 extrasistole supraventriculare izolate.\nConcluzie: fără tulburări de ritm semnificative.')],
  ['ultrasound', paper('Cabinet Cardio Exemplu', 'Ecocardiografie transtoracică', 'Dr. Popescu Ion, cardiologie', 'VS 48 mm, FEVS 62%, valve fără modificări.\nConcluzie: aspect normal.')],
  ['ultrasound', paper('Radio Exemplu', 'Buletin ecografic abdominal', 'Dr. Toma Victor, radiologie', 'Ficat omogen, colecist fără calculi, rinichi normali.\nConcluzie: fără modificări.')],
  ['mri', paper('Radio Exemplu', 'Rezultat examinare', 'Dr. Toma Victor, radiologie', 'Examen RMN coloană lombară, secvențe T1, T2, STIR.\nProtruzie discală L4-L5 fără compresie radiculară.\nConcluzie: discopatie L4-L5.')],
  ['ct', paper('Radio Exemplu', 'Examen CT toracic nativ', 'Dr. Toma Victor, radiologie', 'Fără opacități, fără adenopatii. Comparativ cu radiografia din 02.09.2025.\nConcluzie: aspect normal.')],
  ['xray', paper('Radio Exemplu', 'Examen radiologic', 'Dr. Toma Victor, radiologie', 'Rx pumn drept față și profil. Fără traiect de fractură.\nConcluzie: fără leziuni osoase.')],
  ['endoscopy', paper('Clinica Gastro Exemplu', 'Endoscopie digestivă superioară', 'Dr. Matei Oana, gastroenterologie', 'Esofag normal, mucoasă antrală hiperemică.\nConcluzie: gastrită antrală eritematoasă.')],
  ['other', paper('Cabinet Pneumo Exemplu', 'Spirometrie', 'Dr. Neagu Sorin, pneumologie', 'FVC 4.6 L (101%), FEV1 3.7 L (99%), FEV1/FVC 80%.\nConcluzie: funcție ventilatorie normală.')],
  ['other', paper('Clinica Neuro Exemplu', 'Electroencefalogramă', 'Dr. Sava Dan, neurologie', 'Ritm alfa 10 Hz, fără grafoelemente epileptiforme.\nConcluzie: traseu EEG normal.')],
  ['visit', paper('Policlinica Exemplu', 'Fișă de consultație — Cardiologie', 'Dr. Popescu Ion, cardiologie', 'Motivul prezentării: dureri toracice.\nExamen clinic: TA 136/84 mmHg.\nEKG efectuat astăzi: ritm sinusal.\nDiagnostic: dislipidemie.\nRecomandări: regim, control peste 3 luni.')],
];

describeLive('what an investigation is read as', () => {
  it.each(PAPERS)('%s: %s', async (kind, text) => {
    const read = await getChatLlm().extractFields(text);
    const modality = read.fields.filter(f => f.label === 'modality').map(f => f.value).join(', ');
    const said = `${read.doc_type} · ${read.title} · ${modality}`;
    expect(read.doc_type, said).toBe(kind === 'visit' ? 'consultation_note' : 'imaging');
    if (kind !== 'visit') expect(investigationsOf({ title: read.title, modality }), said).toEqual([kind]);
  }, 60_000);
});
