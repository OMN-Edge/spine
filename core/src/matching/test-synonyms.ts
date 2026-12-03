/**
 * Names the reading gives one test in different words, for the tests a thyroid, a blood count, a lipid sheet and a basic chemistry hold
 * (measured on invented papers from five laboratories in five languages, 2026-11-26: the model called TSH "tsh", "thyrotropin" and "thyroid
 * stimulating hormone", free T4 "free t4" and "free thyroxine"). Lower case, as canonical names are. Two names in one group are put to the
 * owner as a question ("the same test?"), never joined by themselves: a unit or a specimen can still make them two (glucose in urine is not
 * glucose in blood, and is a group of its own; neutrophils as a percentage are not a count).
 */
export const TEST_SYNONYMS: readonly (readonly string[])[] = [
  ['tsh', 'thyrotropin', 'thyroid stimulating hormone', 'thyroid-stimulating hormone', 'tirotropina'],
  ['free t4', 'free thyroxine', 'ft4', 'free t4 (thyroxine)'],
  ['free t3', 'free triiodothyronine', 'ft3'],
  ['thyroid peroxidase antibodies', 'anti-thyroid peroxidase antibodies', 'anti-tpo antibodies', 'anti-tpo', 'tpo antibodies', 'anti-thyroid peroxidase antibody'],
  ['glucose', 'fasting glucose', 'blood glucose', 'serum glucose', 'plasma glucose', 'fasting blood glucose'],
  ['urine glucose', 'urinary glucose', 'glucose urine', 'glucose in urine'],
  ['total cholesterol', 'cholesterol', 'serum cholesterol'],
  ['ldl cholesterol', 'ldl', 'ldl-c', 'low-density lipoprotein cholesterol'],
  ['hdl cholesterol', 'hdl', 'hdl-c', 'high-density lipoprotein cholesterol'],
  ['triglycerides', 'serum triglycerides'],
  ['hemoglobin', 'haemoglobin', 'hb', 'hgb'],
  ['white blood cell count', 'white cell count', 'wbc', 'leukocytes', 'leukocyte count', 'white blood cells'],
  ['platelet count', 'platelets', 'plt', 'thrombocytes'],
  ['neutrophils absolute', 'absolute neutrophils count', 'absolute neutrophils', 'neutrophils count', 'neutrophil count', 'absolute neutrophil count'],
  ['neutrophils percentage', 'neutrophils relative', 'relative neutrophils', 'neutrophils %', 'neutrophil percentage'],
  ['creatinine', 'serum creatinine'],
  ['25-hydroxyvitamin d', 'calcidiol', 'vitamin d', '25-oh vitamin d', 'vitamin d (25-oh)'],
  ['c-reactive protein', 'reactive protein', 'crp'],
  ['alanine aminotransferase', 'alt', 'alt (sgpt)', 'sgpt'],
  ['aspartate aminotransferase', 'ast', 'ast (sgot)', 'sgot'],
  ['ferritin', 'serum ferritin'],
];

const groupOf = new Map<string, number>();
TEST_SYNONYMS.forEach((names, i) => { for (const n of names) groupOf.set(n, i); });

/** Whether two canonical names are listed as one test's. */
export function sameTestBySynonym(a: string, b: string): boolean {
  const [ga, gb] = [groupOf.get(a.trim().toLowerCase()), groupOf.get(b.trim().toLowerCase())];
  return ga !== undefined && ga === gb;
}
