import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildTestApp } from './helpers/app.js';
import { seedDocument, OWNER_ID } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';

/** The clinics a person's documents name, as the clinics list and the assistant's library see them: those of shown documents (SECURITY.md S-142), counted as the timeline's filter counts them. */
let app: FastifyInstance;
beforeAll(async () => { app = await buildTestApp(); });
afterAll(async () => { await app.close(); });

describe('the clinics of the documents', () => {
  it('leaves out a document set aside: its clinic is neither listed nor counted', async () => {
    const store = getStore();
    await seedDocument({ provider: 'Clinica Văzută' });
    await seedDocument({ provider: 'Clinica Văzută' });
    // Each seeded document is an upload of its own with one page: hiding that page sets the document aside.
    for (const provider of ['Clinica Ascunsă', 'Clinica Văzută']) await store.pages.setHidden(OWNER_ID, (await seedDocument({ provider })).pageId!, true);
    const listed = await store.documents.providers(OWNER_ID);
    expect(listed.find(p => p.name === 'Clinica Ascunsă')).toBeUndefined();
    expect(listed.find(p => p.name === 'Clinica Văzută')?.document_count).toBe(2);
  });
});
