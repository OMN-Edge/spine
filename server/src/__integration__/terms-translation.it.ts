import { beforeAll, expect, it } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { describeLive } from './support/live.js';
import { OWNER_ID, startWorld } from './support/world.js';
import { getStore } from 'spine-core/store/index.js';
import { keptTerms } from 'spine-core/translation.js';
import { seedDocument } from '../__tests__/helpers/seed.js';

/**
 * The names a share's Trends list and a test's page show a reader, in the reader's language (T-64, T-182): a test's name is a medical term and is translated, only its
 * abbreviation kept. Asserted against the real model on names a review found left in Romanian for an Italian doctor. Invented values.
 */
describeLive('the names of tests, in the reader’s language', () => {
  beforeAll(async () => {
    await startWorld();
    const d = await seedDocument({ docType: 'lab_result', docDate: '2025-09-16', provider: null, aiSummary: 'Buletin de analize: profil tiroidian' });
    for (const [name, canonical, value] of [['Tirotropină (TSH)', 'tsh', '2.40'], ['Glucoză serică', 'glucose', '90'], ['Feritină', 'ferritin', '20']] as const) {
      await getStore().measurements.create(OWNER_ID, { id: uuidv4(), documentId: d.id, pageId: d.pageId!, name, canonical, valueText: value, valueNum: Number(value), unit: 'u', refLow: null, refHigh: null, flag: null, takenOn: '2025-09-16', sourceSnippet: null, bbox: null, confidence: 1 });
    }
  });

  it('translates a Romanian test name for an Italian reader and keeps the abbreviation', async () => {
    await keptTerms(OWNER_ID, 'it', undefined, { wait: true });
    const { tests } = await keptTerms(OWNER_ID, 'it');
    const tsh = tests['Tirotropină (TSH)'] ?? '';
    expect(tsh, JSON.stringify(tests)).toMatch(/\(TSH\)/);
    // No Romanian letter left in any of them: the name is Italian, not the Romanian one kept.
    for (const name of ['Tirotropină (TSH)', 'Glucoză serică', 'Feritină']) expect(tests[name] ?? name, JSON.stringify(tests)).not.toMatch(/[ăâîșț]/i);
  });
});
