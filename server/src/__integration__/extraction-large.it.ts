import { expect, it } from 'vitest';
import { describeLive } from './support/live.js';
import { getChatLlm } from 'spine-core/llm/index.js';

/**
 * A long panel of results, read by the real model. Extraction asks for low thinking so that a long answer keeps its room: a document with a hundred
 * values once came back cut off at the token cap, which the relay said as "unavailable", so the upload waited to be read again for good. Asserted: the
 * answer parses and holds nearly every result, whatever the model says besides. The values are invented.
 */
const TESTS = Array.from({ length: 140 }, (_, i) => ({ name: `Test parameter ${String(i + 1).padStart(3, '0')}`, value: (10 + (i * 37) % 90) / 10, unit: ['g/dL', 'mg/dL', 'U/L', 'mmol/L'][i % 4]!, low: 1, high: 9 }));
const PANEL = [
  'EXAMPLE CLINIC LABORATORY',
  'Patient: Test Person        Date: 2026-03-04',
  'Biochemistry and haematology panel',
  ...TESTS.map(t => `${t.name}   ${t.value.toFixed(1)} ${t.unit}   (${t.low.toFixed(1)} - ${t.high.toFixed(1)})`),
  'Validated by Dr. Example Doctor',
].join('\n');

describeLive('a long panel of results', () => {
  it('is read in full, in one answer, with the thinking kept low', async () => {
    const started = Date.now();
    const result = await getChatLlm().extractFields(PANEL, [], [], null, 3);
    console.info(`extraction of ${TESTS.length} results took ${((Date.now() - started) / 1000).toFixed(1)} s, ${result.measurements.length} measurements, ${JSON.stringify(result).length} characters of answer for ${PANEL.length} of text`);
    expect(result.ai_summary).not.toMatch(/Extraction failed/);
    expect(result.doc_type).toBe('lab_result');
    expect(result.measurements.length).toBeGreaterThanOrEqual(Math.floor(TESTS.length * 0.9));
  }, 240_000);
});
