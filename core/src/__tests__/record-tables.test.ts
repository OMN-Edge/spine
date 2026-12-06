import { describe, it, expect } from 'vitest';
import { REPLICATED } from '../store/sync.js';
import { RECORD_TABLES } from '../store/sqlite/users.js';
import { DOCUMENT_CHILDREN } from '../store/sqlite/document-children.js';
import { openDatabase } from '../store/sqlite/connection.js';
import { openNative } from '../testing/driver-native.js';
import { createSqliteStoreWith } from '../store/sqlite/store.js';
import { accountsSchema } from '../store/sqlite/schema-accounts.js';
import { recordsSchema } from '../store/sqlite/schema-records.js';

/** A user's deletion and wipe empty every table of records, children first: a table missing from the list failed both on a foreign key (a reminder, a guide mark). */
describe('the records a user’s deletion empties', () => {
  it('names every replicated table', () => {
    expect(REPLICATED.filter(t => !RECORD_TABLES.includes(t))).toEqual([]);
  });

  it('knows every table that holds rows of a document, so deleting one or clearing an upload leaves none behind', () => {
    const db = openDatabase(':memory:', openNative, undefined, 'full');
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(t => t.name);
    const holding = tables.filter(t => (db.prepare(`SELECT "table", on_delete FROM pragma_foreign_key_list('${t}')`).all() as Array<{ table: string; on_delete: string }>)
      .some(fk => fk.table === 'documents' && fk.on_delete !== 'CASCADE'));
    expect(holding).toContain('extracted_fields');
    expect(holding.filter(t => !DOCUMENT_CHILDREN.some(([table]) => table === t)).sort()).toEqual([]);
    db.close();
  });

  it('deletes and wipes a user who has a reminder and a guide mark', async () => {
    const store = createSqliteStoreWith({ adapter: 'sqlite', location: ':memory:' }, () => openDatabase(':memory:', openNative, undefined, 'full'), `${accountsSchema}\n${recordsSchema}`);
    const user = async (id: string) => {
      await store.users.create({ id, email: `${id}@invalid.example`, passwordHash: 'x', createdAt: '2026-11-01T00:00:00.000Z', verifiedAt: '2026-11-01T00:00:00.000Z', starterTags: false });
      await store.sourceFiles.create(id, { id: `${id}-sf`, uploadedAt: '2026-11-01T00:00:00.000Z', originalFilename: 'scan.pdf', filePath: '/tmp/x.pdf', mimeType: 'application/pdf', checksum: `${id}-sum` });
      await store.documents.create(id, { id: `${id}-doc`, sourceFileId: `${id}-sf`, pageStart: 1, pageEnd: 1, title: 'Scrisoare medicală', aiSummary: null, docType: 'discharge_note', language: 'ro' });
      await store.reminders.propose(id, `${id}-doc`, [{ id: `${id}-r`, text: 'Control la cardiologie', dueOn: '2027-01-10', sourcePage: 1 }], '2026-11-02T00:00:00.000Z');
      await store.guide.done(id, 'timeline', '2026-11-02T00:00:00.000Z');
    };
    await user('u1');
    await user('u2');
    await store.users.wipe('u1');
    await store.users.delete('u2');
    expect(await store.users.findById('u2')).toBeNull();
  });
});
