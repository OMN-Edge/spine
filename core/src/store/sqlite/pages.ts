import type { Database } from './driver.js';
import type { UnstructuredElement } from '../../types.js';
import type {
  GroundingContext,
  NewPage,
  PageRepository,
  PageSummary,
  PageWithoutPath,
} from '../types.js';
import { expectInserted, owner } from '../owner.js';
import { rotateBox, rotatePixelBox, type Turn } from '../../geometry.js';
import { countOf } from './sql.js';

/** Every statement filters by `user_id` (SECURITY.md P12). */
export function pageRepository(db: Database): PageRepository {
  // Inserts only if the source file is the user's, so a page cannot be attached
  // to someone else's upload.
  const insert = db.prepare(`
    INSERT INTO pages (
      id, user_id, source_file_id, page_number, source_page, image_path, image_width, image_height,
      raw_text, elements, extraction_source,
      is_continuation, continuation_confidence, continuation_reasoning, rotation
    )
    SELECT ?, ?, id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    FROM source_files WHERE id = ? AND user_id = ?
  `);

  const updateReading = db.prepare(
    'UPDATE pages SET raw_text = ?, elements = ?, extraction_source = ? WHERE id = ? AND user_id = ?',
  );
  const listForSourceFile = db.prepare(`
    SELECT id, page_number, source_page, raw_text, is_continuation, continuation_confidence, image_width, image_height, extraction_source, hidden, rotation
    FROM pages WHERE source_file_id = ? AND user_id = ? ORDER BY page_number
  `);

  // Explicit columns: image_path is an absolute server path and no client has a
  // use for it (S-8).
  const listForDocument = db.prepare(`
    SELECT p.id, p.source_file_id, p.page_number, p.source_page, p.image_width, p.image_height, p.raw_text,
           p.elements, p.extraction_source, p.is_continuation, p.continuation_confidence,
           p.continuation_reasoning, p.reviewed, p.hidden, p.rotation
    FROM documents d
    JOIN pages p
      ON p.source_file_id = d.source_file_id
     AND p.page_number BETWEEN d.page_start AND d.page_end
    WHERE d.id = ? AND d.user_id = ? AND p.user_id = ? AND p.hidden = 0
    ORDER BY p.page_number
  `);

  const sourceFileOf = db.prepare('SELECT source_file_id FROM pages WHERE id = ? AND user_id = ?');
  const shiftNumbers = db.prepare('UPDATE pages SET page_number = page_number + 1000000 WHERE source_file_id = ? AND user_id = ?');
  const setNumber = db.prepare('UPDATE pages SET page_number = ? WHERE id = ? AND source_file_id = ? AND user_id = ?');
  const countFor = db.prepare('SELECT COUNT(*) AS n FROM pages WHERE source_file_id = ? AND user_id = ?');
  const setHidden = db.prepare('UPDATE pages SET hidden = ? WHERE id = ? AND user_id = ?');
  const holding = db.prepare(`
    SELECT d.id FROM pages p
    JOIN documents d
      ON d.source_file_id = p.source_file_id AND d.user_id = p.user_id
     AND p.page_number BETWEEN d.page_start AND d.page_end
    WHERE p.id = ? AND p.user_id = ?
    ORDER BY d.page_start
  `);

  const setHiddenForDocument = db.prepare(`
    UPDATE pages SET hidden = ?
    WHERE user_id = ?
      AND source_file_id = (SELECT source_file_id FROM documents WHERE id = ? AND user_id = ?)
      AND page_number BETWEEN (SELECT page_start FROM documents WHERE id = ? AND user_id = ?)
                          AND (SELECT page_end FROM documents WHERE id = ? AND user_id = ?)
  `);

  const findGrounding = db.prepare(
    'SELECT elements, image_width, image_height FROM pages WHERE id = ? AND user_id = ?',
  );
  const findRotationState = db.prepare('SELECT elements, rotation, image_width, image_height FROM pages WHERE id = ? AND user_id = ?');
  const setRotation = db.prepare('UPDATE pages SET elements = ?, image_width = ?, image_height = ?, rotation = ? WHERE id = ? AND user_id = ?');
  const setSize = db.prepare('UPDATE pages SET elements = ?, image_width = ?, image_height = ? WHERE id = ? AND user_id = ?');
  // The boxes of what was read from a page move with it. Both tables name the page and carry the same four columns.
  const boxed = (table: 'extracted_fields' | 'measurements') => ({
    list: db.prepare(`SELECT id, bbox_x0 AS x0, bbox_y0 AS y0, bbox_x1 AS x1, bbox_y1 AS y1 FROM ${table} WHERE page_id = ? AND user_id = ? AND bbox_x0 IS NOT NULL`),
    set: db.prepare(`UPDATE ${table} SET bbox_x0 = ?, bbox_y0 = ?, bbox_x1 = ?, bbox_y1 = ? WHERE id = ? AND user_id = ?`),
  });
  const boxedTables = [boxed('extracted_fields'), boxed('measurements')];
  const findImagePath = db.prepare('SELECT image_path FROM pages WHERE id = ? AND user_id = ?');

  return {
    async create(userId, page: NewPage) {
      const uid = owner(userId);
      const result = insert.run(
        page.id,
        uid,
        page.pageNumber,
        page.pageNumber, // in the file: where the page is until someone moves it
        page.imagePath,
        page.imageWidth,
        page.imageHeight,
        page.rawText,
        JSON.stringify(page.elements),
        page.extractionSource,
        page.isContinuation === null ? null : page.isContinuation ? 1 : 0,
        page.continuationConfidence,
        page.continuationReasoning,
        page.rotation ?? 0,
        page.sourceFileId,
        uid,
      );
      expectInserted(result.changes, 'source file');
    },

    async rotate(userId, pageId, turn: Turn, size) {
      const uid = owner(userId);
      const row = findRotationState.get(pageId, uid) as { elements: string | null; rotation: number; image_width: number; image_height: number } | undefined;
      if (!row) return false;
      const elements = (row.elements ? JSON.parse(row.elements) : []) as UnstructuredElement[];
      // An element's box is in the picture's pixels; a field's and a result's is a fraction of the page.
      const was = { width: row.image_width, height: row.image_height };
      const moved = elements.map(e => (e.bbox ? { ...e, bbox: rotatePixelBox(e.bbox, turn, was, size) } : e));
      setRotation.run(JSON.stringify(moved), size.width, size.height, (row.rotation + turn) % 360, pageId, uid);
      for (const table of boxedTables) {
        for (const b of table.list.all(pageId, uid) as Array<{ id: string; x0: number; y0: number; x1: number; y1: number }>) {
          const n = rotateBox(b, turn);
          table.set.run(n.x0, n.y0, n.x1, n.y1, b.id, uid);
        }
      }
      return true;
    },

    async remeasure(userId, pageId, size) {
      const uid = owner(userId);
      const row = findGrounding.get(pageId, uid) as { elements: string | null; image_width: number; image_height: number } | undefined;
      if (!row) return false;
      const kx = row.image_width > 0 ? size.width / row.image_width : 1;
      const ky = row.image_height > 0 ? size.height / row.image_height : 1;
      const elements = (row.elements ? JSON.parse(row.elements) : []) as UnstructuredElement[];
      // The text layer's boxes were scaled to the stored size (`parser/adapters/sidecar.ts`) and follow it; OCR's are the picture's own pixels and stay.
      const moved = elements.map(e => (e.bbox && e.source === 'native_text' ? { ...e, bbox: { x0: e.bbox.x0 * kx, y0: e.bbox.y0 * ky, x1: e.bbox.x1 * kx, y1: e.bbox.y1 * ky } } : e));
      setSize.run(JSON.stringify(moved), size.width, size.height, pageId, uid);
      // A box placed from the text layer was a fraction of the stored size and is right already. One placed from OCR's pixels against a size
      // too large is a speck in the corner: it is the one that, taken as a fraction of the true size, is still a box on the page.
      for (const table of boxedTables) {
        for (const b of table.list.all(pageId, uid) as Array<{ id: string; x0: number; y0: number; x1: number; y1: number }>) {
          const n = { x0: b.x0 / kx, y0: b.y0 / ky, x1: b.x1 / kx, y1: b.y1 / ky };
          if (kx < 1 && ky < 1 && n.x1 <= 1.001 && n.y1 <= 1.001) table.set.run(n.x0, n.y0, n.x1, n.y1, b.id, uid);
        }
      }
      return true;
    },

    async updateReading(userId, pageId, reading) {
      const uid = owner(userId);
      // A reading of the PDF's own text layer comes back in the file's orientation; the image may have been turned since. Boxes
      // from OCR are of the image as it is, and a model's reading has none.
      // The reading scaled those boxes to the turned picture's size, so they are turned within it.
      const state = findRotationState.get(pageId, uid) as { rotation: number; image_width: number; image_height: number } | undefined;
      const turned = state?.rotation ?? 0;
      const size = { width: state?.image_width ?? 0, height: state?.image_height ?? 0 };
      const elements = turned === 0 ? reading.elements : reading.elements.map(e => (e.bbox && e.source === 'native_text' ? { ...e, bbox: rotatePixelBox(e.bbox, turned as Turn, size, size) } : e));
      return updateReading.run(reading.rawText, JSON.stringify(elements), reading.extractionSource, pageId, uid).changes === 1;
    },

    async listForSourceFile(userId, sourceFileId) {
      return listForSourceFile.all(sourceFileId, owner(userId)) as PageSummary[];
    },

    async count(userId) {
      // Every page of the person, not only those shown: the plan counts what is kept.
      return countOf(db.prepare('SELECT COUNT(*) AS n FROM pages WHERE user_id = ?'), owner(userId));
    },

    async listForDocument(userId, documentId) {
      const uid = owner(userId);
      return listForDocument.all(documentId, uid, uid) as PageWithoutPath[];
    },

    async setHidden(userId, pageId, hidden) {
      const uid = owner(userId);
      if (setHidden.run(hidden ? 1 : 0, pageId, uid).changes !== 1) return null;
      return (holding.all(pageId, uid) as Array<{ id: string }>).map(row => row.id);
    },

    async sourceFileOf(userId, pageId) {
      const row = sourceFileOf.get(pageId, owner(userId)) as { source_file_id: string } | undefined;
      return row?.source_file_id ?? null;
    },

    async renumber(userId, sourceFileId, orderedPageIds) {
      const uid = owner(userId);
      const total = countOf(countFor, sourceFileId, uid);
      if (total !== orderedPageIds.length || new Set(orderedPageIds).size !== total) {
        throw new Error('renumber must name every page of the upload exactly once');
      }
      // The numbers are unique per upload, and a statement is checked row by row, so everything moves out of
      // the way first and then lands where it is going. The caller's transaction makes this one change.
      shiftNumbers.run(sourceFileId, uid);
      orderedPageIds.forEach((id, index) => {
        if (setNumber.run(index + 1, id, sourceFileId, uid).changes !== 1) throw new Error('a page to renumber is not part of this upload');
      });
    },

    async setHiddenForDocument(userId, documentId, hidden) {
      const uid = owner(userId);
      return setHiddenForDocument.run(hidden ? 1 : 0, uid, documentId, uid, documentId, uid, documentId, uid).changes;
    },

    async findGroundingContext(userId, pageId): Promise<GroundingContext | null> {
      const row = findGrounding.get(pageId, owner(userId)) as
        | { elements: string | null; image_width: number; image_height: number }
        | undefined;
      if (!row) return null;

      return {
        elements: row.elements ? (JSON.parse(row.elements) as UnstructuredElement[]) : [],
        imageWidth: row.image_width,
        imageHeight: row.image_height,
      };
    },

    async findImagePathFor(userId, pageId) {
      const row = findImagePath.get(pageId, owner(userId)) as { image_path: string } | undefined;
      return row?.image_path ?? null;
    },
  };
}
