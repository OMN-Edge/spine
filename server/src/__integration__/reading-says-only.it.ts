import { expect, it } from 'vitest';
import { describeLive } from './support/live.js';
import { getChatLlm } from 'spine-core/llm/index.js';
import { normaliseMeasurements } from 'spine-core/ingestion/measurements.js';

/**
 * Reading puts down only what the paper says: a role with no name is not a doctor, "medic" alone is not a specialty, a date the paper does
 * not print is not made up, a medicine's strength on a receipt is not a result, and a new tag is written as words. Invented papers.
 */
const REFERRAL = `--- page 1 ---
CABINET MEDICAL INDIVIDUAL EXEMPLU
Bilet de trimitere către ambulatoriul de specialitate
Data: 02.09.2025
Pacient: Ana Exemplu
Trimis de: medic de familie
Către: Endocrinologie
Diagnostic prezumtiv: Tiroidită cronică autoimună
Motivul trimiterii: TSH crescut la controlul anual
Medic: Dr. Ioana Model, parafa X10101`;

const LETTER = `--- page 1 ---
SPITALUL CLINIC INVENTAT
Scrisoare medicală
Data externării: 14.05.2025
Pacient: Ana Exemplu
Diagnostic: Pneumonie comunitară, vindecată
Tratament la externare: Amoxicilină 1 g, 1 cp la 12 ore, 5 zile
Recomandări: control la medicul de familie
Medic curant: Dr. Radu Specimen, medicină internă, parafa X20202`;

const RECEIPT = `--- page 1 ---
FARMACIA EXEMPLU SRL
Bon fiscal nr. 4521   Data: 18.09.2025
Levotiroxină 50 µg, 30 cp      1 buc    18,40 lei
Vitamina D3 2000 UI, 60 caps   1 buc    42,50 lei
TOTAL                                    60,90 lei`;

describeLive('reading puts down only what the paper says', () => {
  it('leaves out a doctor that is only a role, and gives no specialty the paper does not print', async () => {
    const result = await getChatLlm().extractFields(REFERRAL, [], ['lab', 'endocrinology']);
    const names = result.doctors.map(d => d.name);
    expect(names.some(n => /model/i.test(n))).toBe(true);
    // Every doctor is a person's name, capitalised, not the words of a role.
    for (const n of names) expect(n).toMatch(/^\p{Lu}/u);
    expect(names.some(n => /familie/i.test(n))).toBe(false);
    const model = result.doctors.find(d => /model/i.test(d.name))!;
    expect(model.specialty ?? '').not.toMatch(/^(medic|doctor|physician)$/i);
  });

  it('gives no admission date for a letter that prints only the discharge date', async () => {
    const result = await getChatLlm().extractFields(LETTER, [], []);
    expect(result.fields.some(f => /admission/i.test(f.label))).toBe(false);
    expect(result.measurements.filter(m => /amoxicil/i.test(m.name))).toHaveLength(0);
    // A tag says what it is about, never its kind (T-80).
    expect(result.suggested_tags.filter(t => /^(discharge note|lab result|prescription|scrisoare|bilet)/i.test(t))).toEqual([]);
  });

  it('takes no result from a pharmacy receipt, and writes a new tag as words', async () => {
    const result = await getChatLlm().extractFields(RECEIPT, [], ['lab']);
    expect(normaliseMeasurements(result.measurements, result.doc_date)).toHaveLength(0);
    expect(result.doc_type).toBe('other'); // a receipt is not a prescription (T-80)
    for (const tag of result.suggested_tags) expect(tag).not.toMatch(/[-_]/);
  });
});
