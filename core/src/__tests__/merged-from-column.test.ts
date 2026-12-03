import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { openDatabase } from '../store/sqlite/connection.js';
import { openNative } from '../testing/driver-native.js';

/** `measurements.merged_from` is a new column with no value: where a value was before a join, so "Separate" can take it back. A database made without it is brought forward on open. */
describe('measurements.merged_from', () => {
  const columns = (db: ReturnType<typeof openDatabase>) =>
    (db.prepare("SELECT name FROM pragma_table_info('measurements')").all() as Array<{ name: string }>).map(c => c.name);

  it('is added to a database made without it, with nothing said of the values already in it', () => {
    const location = path.join(mkdtempSync(path.join(tmpdir(), 'spine-col-')), 'old.db');
    const fresh = openDatabase(location, openNative, undefined, 'full');
    fresh.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES ('u', 'a@b.c', 'x', 'now')").run();
    fresh.prepare("INSERT INTO source_files (id, user_id, original_filename, file_path, checksum, status, uploaded_at) VALUES ('f', 'u', 'a.pdf', '/x', 'c', 'done', 'now')").run();
    fresh.prepare("INSERT INTO documents (id, user_id, source_file_id, page_start, page_end) VALUES ('d', 'u', 'f', 1, 1)").run();
    fresh.prepare("INSERT INTO pages (id, user_id, source_file_id, page_number, image_path, image_width, image_height) VALUES ('p', 'u', 'f', 1, '/p.png', 10, 10)").run();
    fresh.prepare("INSERT INTO measurements (id, user_id, document_id, page_id, name, canonical, value_text) VALUES ('m', 'u', 'd', 'p', 'TSH', 'tsh', '2.1')").run();
    fresh.exec('ALTER TABLE measurements DROP COLUMN merged_from');
    expect(columns(fresh)).not.toContain('merged_from');
    fresh.close();

    const reopened = openDatabase(location, openNative, undefined, 'full');
    expect(columns(reopened)).toContain('merged_from');
    expect(reopened.prepare("SELECT canonical, merged_from FROM measurements WHERE id = 'm'").get()).toEqual({ canonical: 'tsh', merged_from: null });
    reopened.close();
  });
});
