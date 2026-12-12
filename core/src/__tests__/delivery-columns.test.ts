import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { openDatabase } from '../store/sqlite/connection.js';
import { openNative } from '../testing/driver-native.js';

/**
 * The visit a clinic's file came in (`source_files.delivery_id`), the visit that replaced it (`replaced_by`) and what an app's event adds to its kind
 * (`app_events.detail`), and when a window for sending a patient's history that the patient opened ends (`clinic_inboxes.history_until`) are new columns with no default needed, so a database made without them is brought forward on open with everything already in it kept, and nothing in it is replaced.
 */
describe('the columns of "Correcting a visit", of what an event adds and of the history window', () => {
  const names = (db: ReturnType<typeof openDatabase>, table: string) => (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as Array<{ name: string }>).map(c => c.name);

  it('are added to a database made without them, with the uploads, events and inboxes already in it as they were', () => {
    const location = path.join(mkdtempSync(path.join(tmpdir(), 'spine-col-')), 'old.db');
    const fresh = openDatabase(location, openNative, undefined, 'full');
    fresh.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES ('u', 'a@b.c', 'x', 'now')").run();
    fresh.prepare("INSERT INTO source_files (id, user_id, original_filename, file_path, checksum, status, uploaded_at, sent_by) VALUES ('f', 'u', 'a.pdf', '/x', 'c', 'done', 'now', 'Exemplu Dent')").run();
    fresh.prepare("INSERT INTO documents (id, user_id, source_file_id, page_start, page_end, title) VALUES ('d', 'u', 'f', 1, 1, 'Control')").run();
    // The indexes on the new columns go first (a column an index names cannot be dropped); the schema makes them again.
    fresh.exec('DROP INDEX idx_source_files_delivery');
    fresh.exec('DROP INDEX idx_source_files_replaced_by');
    fresh.exec('ALTER TABLE source_files DROP COLUMN delivery_id');
    fresh.exec('ALTER TABLE source_files DROP COLUMN replaced_by');
    fresh.exec('ALTER TABLE app_events DROP COLUMN detail');
    fresh.prepare("INSERT INTO clinic_inboxes (id, user_id, profile_id, public_key, sealed_private_key, token_hash, state, created_at) VALUES ('i', 'u', 'p', 'k', 's', 'h', 'open', 'now')").run();
    fresh.exec('ALTER TABLE clinic_inboxes DROP COLUMN history_until');
    expect(names(fresh, 'clinic_inboxes')).not.toContain('history_until');
    expect(names(fresh, 'app_events')).not.toContain('detail');
    expect(names(fresh, 'source_files')).not.toContain('delivery_id');
    expect(names(fresh, 'source_files')).not.toContain('replaced_by');
    fresh.close();

    const reopened = openDatabase(location, openNative, undefined, 'full');
    expect(names(reopened, 'source_files')).toEqual(expect.arrayContaining(['delivery_id', 'replaced_by']));
    expect(names(reopened, 'app_events')).toContain('detail');
    const indexes = (reopened.prepare("SELECT name FROM pragma_index_list('source_files')").all() as Array<{ name: string }>).map(i => i.name);
    expect(indexes).toEqual(expect.arrayContaining(['idx_source_files_delivery', 'idx_source_files_replaced_by']));
    expect(names(reopened, 'clinic_inboxes')).toContain('history_until');
    // The inbox from before has opened no window of its own: its first hours are what it had.
    expect(reopened.prepare("SELECT history_until FROM clinic_inboxes WHERE id = 'i'").get()).toEqual({ history_until: null });
    // The upload from before is in no visit and replaced by none: it is shown as it was.
    expect(reopened.prepare("SELECT sent_by, delivery_id, replaced_by FROM source_files WHERE id = 'f'").get()).toEqual({ sent_by: 'Exemplu Dent', delivery_id: null, replaced_by: null });
    reopened.close();
  });
});
