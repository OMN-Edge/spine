import { PDFDocument } from 'pdf-lib';
import { renderPdf, type Body, type Page } from './render.js';
import { DOCTORS, PATIENT, PROVIDERS } from './specs.js';

/**
 * A very mixed upload, for "Sort the pages automatically": eight invented documents of one patient, five of them several pages long, cut into pages and shuffled
 * into one PDF, with the document each page came from. Two letters come from the same clinic, and three documents carry no "pag. k/n" on their pages, so the
 * signals alone cannot sort everything. The shuffle is seeded, so a seed gives the same PDF every time. Nothing here is a real person's.
 */
const sec = (heading: string, text: string) => ({ heading, text });
const f = (...pairs: Array<[string, string]>) => pairs;

interface MixedDoc { id: string; provider: keyof typeof PROVIDERS; doctor: keyof typeof DOCTORS | null; date: string; docNo: string; pageMarks?: boolean; body: Body }

export const MIXED_DOCS: MixedDoc[] = [
  { id: 'cardio-discharge', provider: 'spital', doctor: 'popescu', date: '2026-05-14', docNo: 'FO-2026-07731',
    body: { kind: 'discharge', title: 'Foaie de externare — Cardiologie', fields: f(['Data internării', '09.05.2026'], ['Data externării', '14.05.2026'], ['Secția', 'Cardiologie'], ['Nr. foaie', 'FO-2026-07731']), pages: [
      [sec('Diagnostic la internare', 'Fibrilație atrială paroxistică cu alură ventriculară rapidă, debut de 6 ore. Hipertensiune arterială grad II.'), sec('Istoric', 'Pacient cunoscut hipertensiv, sub tratament cu amlodipină, se prezintă pentru palpitații și dispnee de efort apărute brusc în cursul dimineții. Nu a avut episoade similare.'), sec('Examen clinic la internare', 'TA 158/94 mmHg, AV 138/min neregulată, SpO₂ 96%. Fără edeme gambiere. Murmur vezicular prezent bilateral.')],
      [sec('Investigații', 'ECG: fibrilație atrială cu AV 136/min, fără modificări ischemice acute. Ecocardiografie: FEVS 55%, atriul stâng ușor dilatat (42 mm), fără valvulopatii semnificative. TSH 1,8 mUI/L. Troponină negativă la 0 și 3 ore.'), sec('Evoluție', 'S-a administrat amiodaronă intravenos cu conversie la ritm sinusal după 14 ore. Anticoagulare inițiată cu apixaban după calculul scorului CHA₂DS₂-VASc = 1 (hipertensiune). Evoluție favorabilă, fără recidivă pe monitorizarea Holter de 48 de ore.')],
      [sec('Diagnostic la externare', 'Fibrilație atrială paroxistică convertită farmacologic la ritm sinusal. Hipertensiune arterială grad II, controlată.'), sec('Recomandări la externare', 'Apixaban 5 mg de 2 ori pe zi. Bisoprolol 2,5 mg dimineața. Amlodipină 5 mg seara. Control cardiologic cu Holter ECG peste 1 lună. Se evită efortul fizic intens 2 săptămâni.')]] } },

  { id: 'endo-letter', provider: 'poli', doctor: 'anghel', date: '2026-04-02', docNo: 'POL-26-11408',
    body: { kind: 'discharge', title: 'Scrisoare medicală — Endocrinologie', fields: f(['Data consultației', '02.04.2026'], ['Medic', 'Dr. Anghel Carmen'], ['Specialitate', 'Endocrinologie']), pages: [
      [sec('Motivul prezentării', 'Control periodic pentru hipotiroidism autoimun, diagnosticat în 2021, sub tratament substitutiv. Pacientul acuză oboseală și creștere în greutate de 3 kg în ultimele 4 luni.'), sec('Antecedente', 'Tiroidită Hashimoto. Hipertensiune arterială. Nu fumează. Mama cu hipotiroidism.'), sec('Examen obiectiv', 'Tiroida nepalpabilă, nedureroasă. Tegumente uscate. Greutate 86 kg, talie 178 cm, TA 132/82 mmHg.')],
      [sec('Rezultate', 'TSH 6,9 mUI/L (crescut), FT4 0,92 ng/dL, anticorpi anti-TPO 412 UI/mL. Ecografie tiroidiană: glandă hipoecogenă difuz, fără noduli.'), sec('Concluzii', 'Hipotiroidism autoimun insuficient substituit.'), sec('Recomandări', 'Levotiroxină crescută de la 75 la 88 µg zilnic, dimineața pe stomacul gol. Repetă TSH și FT4 peste 8 săptămâni. Revine la control cu rezultatele.')]] } },

  { id: 'ct-report', provider: 'radio', doctor: 'toma', date: '2026-02-11', docNo: 'CT-26-00519',
    body: { kind: 'discharge', title: 'Buletin de examinare CT torace', fields: f(['Data examinării', '11.02.2026'], ['Trimis de', 'Dr. Neagu Sorin, pneumologie'], ['Substanță de contrast', 'Da, 80 ml iodată']), pages: [
      [sec('Tehnică', 'Examinare CT torace cu secțiuni axiale de 1 mm, înainte și după administrarea intravenoasă a substanței de contrast, cu reconstrucții multiplanare.'), sec('Descriere — parenchim pulmonar', 'Nodul pulmonar solid în lobul superior drept, segmentul posterior, cu diametrul de 7 mm, contur regulat, fără calcificări. Fără alte leziuni nodulare. Fără consolidări sau revărsat pleural.')],
      [sec('Descriere — mediastin', 'Fără adenopatii mediastinale sau hilare peste 10 mm în axul scurt. Cord de dimensiuni normale. Aorta toracică de calibru normal.'), sec('Concluzie', 'Nodul pulmonar solid de 7 mm în lobul superior drept, probabil benign. Conform recomandărilor Fleischner, se recomandă CT de control la 6–12 luni.')]] } },

  { id: 'uro-letter', provider: 'uro', doctor: 'stan', date: '2026-06-23', docNo: 'UM-2026-3381', pageMarks: false,
    body: { kind: 'discharge', title: 'Scrisoare medicală — Urologie', fields: f(['Data consultației', '23.06.2026'], ['Medic', 'Dr. Stan Gabriel'], ['Specialitate', 'Urologie']), pages: [
      [sec('Motivul prezentării', 'Colică renală dreaptă recidivantă, al doilea episod în 3 luni. Durere lombară dreaptă iradiată inghinal, debut nocturn, fără febră.'), sec('Antecedente', 'Litiază renală dreaptă tratată prin litotriție extracorporeală în martie 2026. Consum redus de lichide declarat de pacient.')],
      [sec('Examen obiectiv', 'Manevra Giordano pozitivă în dreapta. Abdomen suplu, nedureros la palpare. Afebril.'), sec('Investigații', 'Ecografie renală: calcul de 6 mm în calicele inferior drept, fără dilatație pielocaliceală. Sumar de urină: hematurie microscopică, nitriți negativi. Creatinină 0,94 mg/dL.')],
      [sec('Concluzii', 'Litiază renală dreaptă recidivată, calcul caliceal inferior de 6 mm, fără obstrucție.'), sec('Recomandări', 'Hidratare minimum 2,5 litri pe zi. Tamsulosin 0,4 mg seara, 4 săptămâni. Analiza chimică a calculului la eliminare. Control urologic cu ecografie peste 6 săptămâni.')]] } },

  { id: 'cardio-letter', provider: 'poli', doctor: 'popescu', date: '2026-06-18', docNo: 'POL-26-15922', pageMarks: false,
    body: { kind: 'discharge', title: 'Scrisoare medicală — Cardiologie', fields: f(['Data consultației', '18.06.2026'], ['Medic', 'Dr. Popescu Ion'], ['Specialitate', 'Cardiologie']), pages: [
      [sec('Motivul prezentării', 'Control la o lună după externarea pentru fibrilație atrială paroxistică, cu rezultatul monitorizării Holter ECG.'), sec('Simptome', 'Fără palpitații de la externare. Toleranță bună la efort moderat. Fără sângerări sub anticoagulant.')],
      [sec('Holter ECG 24 de ore', 'Ritm sinusal pe toată durata înregistrării, AV medie 68/min. Extrasistole atriale izolate, 212 pe 24 de ore. Fără episoade de fibrilație atrială.'), sec('Recomandări', 'Continuă apixaban 5 mg de 2 ori pe zi și bisoprolol 2,5 mg. Ecocardiografie de control peste 6 luni. Revine de urgență la reapariția palpitațiilor.')]] } },

  { id: 'lipid-lab', provider: 'lab', doctor: 'marinescu', date: '2026-03-30', docNo: 'ML-26-48817',
    body: { kind: 'lab', title: 'Buletin de analize medicale', fields: f(['Data recoltării', '30.03.2026'], ['Data rezultatului', '30.03.2026'], ['Medic trimițător', 'Dr. Ionescu Maria, medicină de familie']), groups: [
      { heading: 'Profil lipidic', rows: [{ name: 'Colesterol total', value: '231', unit: 'mg/dL', ref: '< 200', flag: 'H' }, { name: 'LDL colesterol', value: '152', unit: 'mg/dL', ref: '< 116', flag: 'H' }, { name: 'HDL colesterol', value: '44', unit: 'mg/dL', ref: '> 40' }, { name: 'Trigliceride', value: '176', unit: 'mg/dL', ref: '< 150', flag: 'H' }] },
      { heading: 'Biochimie', rows: [{ name: 'Glicemie', value: '104', unit: 'mg/dL', ref: '70–100', flag: 'H' }, { name: 'Creatinină', value: '0,91', unit: 'mg/dL', ref: '0,7–1,2' }] }] } },

  { id: 'gp-note', provider: 'cabinet', doctor: 'ionescu', date: '2026-04-06', docNo: 'CMF-26-0912',
    body: { kind: 'letter', title: 'Bilet de trimitere', fields: f(['Data', '06.04.2026'], ['Către', 'Ambulatoriu de specialitate — Cardiologie']), sections: [
      sec('Diagnostic prezumtiv', 'Dislipidemie mixtă. Hipertensiune arterială grad II.'), sec('Motivul trimiterii', 'Valori crescute ale LDL colesterolului (152 mg/dL) și trigliceridelor la analizele din 30.03.2026, în contextul hipertensiunii. Se solicită evaluarea riscului cardiovascular și conduita terapeutică.')] } },

  { id: 'derm-rx', provider: 'poli', doctor: 'dumitru', date: '2026-05-27', docNo: 'POL-26-14077',
    body: { kind: 'rx', title: 'Prescripție medicală', fields: f(['Data', '27.05.2026'], ['Diagnostic', 'Dermatită seboreică facială']), items: [
      { drug: 'Ketoconazol cremă 2%', dose: 'aplicare locală', how: 'seara, 4 săptămâni' }, { drug: 'Șampon cu ketoconazol 2%', dose: 'de 2 ori pe săptămână', how: '4 săptămâni' }] } },
];

/** A seeded shuffle (mulberry32 and Fisher–Yates): the same seed, the same order. */
function shuffled<T>(items: T[], seed: number): T[] {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out;
}

/** The mixed PDF and the truth: `truth[k]` is the document page k+1 came from, `pageOf[k]` which of its pages it was (from 1). */
export async function buildMixedUpload(seed = 7): Promise<{ bytes: Buffer; truth: string[]; pageOf: number[]; docs: Array<{ id: string; pages: number }> }> {
  const pdfs = await Promise.all(MIXED_DOCS.map(async d => {
    const page: Page = { provider: PROVIDERS[d.provider]!, patient: PATIENT, date: d.date, doctor: d.doctor ? DOCTORS[d.doctor] : null, body: d.body, docNo: d.docNo, pageMarks: d.pageMarks };
    return { id: d.id, pdf: await PDFDocument.load(await renderPdf(page)) };
  }));
  const pages = pdfs.flatMap(({ id, pdf }) => pdf.getPageIndices().map(i => ({ id, pdf, i })));
  const order = shuffled(pages, seed);
  const mixed = await PDFDocument.create();
  for (const p of order) mixed.addPage((await mixed.copyPages(p.pdf, [p.i]))[0]!);
  return { bytes: Buffer.from(await mixed.save()), truth: order.map(p => p.id), pageOf: order.map(p => p.i + 1), docs: pdfs.map(({ id, pdf }) => ({ id, pages: pdf.getPageCount() })) };
}

// `tsx core/src/testing/clinic/mixed.ts <out.pdf> [seed]` writes the mixed PDF, and the truth beside it as <out>.json, for a browser check.
if (process.argv[1]?.endsWith('mixed.ts') && process.argv[2]) {
  const { writeFileSync } = await import('node:fs');
  const out = process.argv[2];
  buildMixedUpload(Number(process.argv[3] ?? 7)).then(({ bytes, truth, pageOf, docs }) => {
    writeFileSync(out, bytes);
    writeFileSync(out.replace(/\.pdf$/, '.json'), JSON.stringify({ truth, pageOf, docs }));
  });
}
