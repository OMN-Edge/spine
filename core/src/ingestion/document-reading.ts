import { v4 as uuidv4 } from 'uuid';
import { cleanSpecialty, normaliseLicenseCode } from '../doctors.js';
import { getStore, type NewExtractedField, type NewMeasurement, type PageSummary, type Store } from '../store/index.js';
import { normaliseMeasurements } from './measurements.js';
import { dayFirst } from './day-first.js';
import { extractFields, summariseParts } from './extraction.js';
import { proposeReminders } from '../reminders/index.js';
import { snippetBox } from './grounding.js';
import { AnswerCutError, EXTRACTION_FALLBACK, LlmBlockedError } from '../llm/types.js';
import { logger } from '../logger.js';
import { describeError } from '../failure.js';
import { modelWait } from '../llm/availability.js';
import { llmConcurrency, llmContextChars, llmExtractionCap } from '../config.js';
import { limiter, mapLimit } from '../concurrency.js';
import { partChars } from '../llm/answer-room.js';
import { pagesReadShort } from './reading-completeness.js';
import { cleanLanguageCode } from '../languages.js';
import { STARTER_TAGS } from '../tags.js';
import { scheduleSync } from '../similarity/index.js';
import { scheduleLinking } from '../linking/index.js';
import type { ExtractionResult, ReadFailure } from '../types.js';
import { fieldKey, fieldSlot, measurementKey, measurementSlot } from '../store/reading-keys.js';
import { pagesOf } from './upload-documents.js';
import { fold } from '../text-fold.js';
import { readingOfRecord, storedClinicRecord } from '../clinic-record.js';

/**
 * Reading one logical document: its pages' text goes to `extractFields` (text only, the
 * same egress as any upload), and every field it returns is grounded on its page. Shared
 * by ingestion and by regrouping, which reads the documents a split or join changed.
 *
 * A document is read whole, however long it is. What is limited is one answer (the task's cap) and one request (the context window), so
 * a document whose answer would not fit one is read in parts of whole pages (`partChars`, `llm/answer-room.ts`), several at a time, and
 * the parts' answers are put together (`mergeExtractions`) with one summary written from theirs. A part whose answer did not fit after
 * all is read as two halves of its pages, down to a single page. Nobody is asked to make a document shorter.
 *
 * A reading that left out most of a page's results says nothing of it, so the pages are looked at afterwards (`reading-completeness.ts`,
 * no model): one that prints many of the tests the reading named and has few results is asked about once more, alone.
 */

/** A page as the model sees it, under a marker with its number in the upload. */
function pageBlock(page: PageSummary, window: number): string {
  const head = `--- page ${page.page_number} ---\n`;
  const text = page.raw_text ?? '';
  // A single page larger than the whole window cannot be split further. This is the one place text is cut.
  return head + (text.length > window - head.length ? text.slice(0, window - head.length) : text);
}

/** What one request reads of a document: the text, how many pages it holds and which (the file's own page numbers), which the plan counts as pages read (`CallMeta`), and the pages themselves. */
interface Part { text: string; pages: number; sourcePages: number[]; of: PageSummary[] }

const partOf = (pages: PageSummary[], window: number): Part =>
  ({ text: pages.map(p => pageBlock(p, window)).join('\n\n'), pages: pages.length, sourcePages: pages.map(p => p.source_page), of: pages });

/** The document's pages in order, in groups that each hold `budget` characters at most. A page with more than that is a group of its own. */
function packPages(pages: PageSummary[], budget: number, window: number): PageSummary[][] {
  const groups: PageSummary[][] = [];
  let current: PageSummary[] = [];
  let size = 0;
  for (const page of pages) {
    const length = pageBlock(page, window).length;
    const added = current.length === 0 ? length : length + 2; // the blank line between pages
    if (current.length > 0 && size + added > budget) {
      groups.push(current);
      current = [page];
      size = length;
    } else {
      current.push(page);
      size += added;
    }
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

/**
 * The parts a document is read in: whole pages, `budget` characters to a part. One part for nearly every document. `window` is the most
 * one request can hold (the context window): only a single page with more text than that is cut, and a page between the two is a part alone.
 */
export function chunkPages(pages: PageSummary[], budget: number, window: number = budget): Part[] {
  return packPages(pages, budget, window).map(group => partOf(group, window));
}

/** What tells one printed result from another. Two parts are never given the same page, so the same one from two parts is one result named twice. */
const resultKey = (m: ExtractionResult['measurements'][number]): string => [m.page_number, m.name, m.value, m.unit ?? '', m.date ?? ''].join('|');

/**
 * One extraction from several. The title, date, provider, type, language and summary come from the first part (a document opens with
 * them); the tags, follow-ups, doctors, fields and results are gathered from every part, in the parts' order. Within a part nothing is
 * touched: it stays as one reading gave it. Between parts, a field of no row or a result that an earlier part already gave for the same
 * page is the same one named twice and is kept once; a doctor named in two parts is one doctor, with what either read of them; and each
 * part numbers its rows (`group`) from one, so a later part's are numbered on from the earlier ones' and no two parts' rows are joined.
 * If any part could not be read the whole thing counts as failed, since a document missing some of its pages would look complete.
 */
export function mergeExtractions(extractions: ExtractionResult[]): ExtractionResult {
  if (extractions.length === 1) return extractions[0];
  if (extractions.some(e => e === EXTRACTION_FALLBACK)) return EXTRACTION_FALLBACK;

  const fields: ExtractionResult['fields'] = [];
  const measurements: ExtractionResult['measurements'] = [];
  const doctors = new Map<string, ExtractionResult['doctors'][number]>();
  const seenFields = new Set<string>();
  const seenResults = new Set<string>();
  let rows = 0;
  for (const extraction of extractions) {
    const fieldKey = (f: ExtractionResult['fields'][number]) => `${f.page_number}|${f.label}|${f.value}`;
    const mine = extraction.fields.filter(f => f.group != null || !seenFields.has(fieldKey(f)));
    fields.push(...mine.map(f => (f.group == null ? f : { ...f, group: rows + f.group })));
    for (const f of extraction.fields) if (f.group == null) seenFields.add(fieldKey(f));
    rows += Math.max(0, ...extraction.fields.map(f => f.group ?? 0));

    measurements.push(...extraction.measurements.filter(m => !seenResults.has(resultKey(m))));
    for (const m of extraction.measurements) seenResults.add(resultKey(m));

    for (const doctor of extraction.doctors) {
      const name = doctor.name.trim().toLowerCase();
      const known = doctors.get(name);
      doctors.set(name, known ? { ...known, specialty: known.specialty ?? doctor.specialty, code: known.code ?? doctor.code } : doctor);
    }
  }
  return {
    ...extractions[0],
    suggested_tags: [...new Set(extractions.flatMap(e => e.suggested_tags))],
    follow_ups: [...new Map(extractions.flatMap(e => e.follow_ups ?? []).map(f => [f.text, f] as const)).values()],
    doctors: [...doctors.values()],
    fields,
    measurements,
  };
}

/** The page a field is on: the page number the model named, or failing that the nearest page of the document. */
function pageFor(pages: PageSummary[], pageNumber: number): PageSummary {
  return pages.find(p => p.page_number === pageNumber)
    ?? pages.reduce((best, p) => (Math.abs(p.page_number - pageNumber) < Math.abs(best.page_number - pageNumber) ? p : best));
}

export interface DocumentReading {
  extraction: ExtractionResult;
  fields: NewExtractedField[];
  /** Normalised and grounded, ready to store. */
  measurements: NewMeasurement[];
}

/** A small share of the context window: the list is a hint, and must never crowd out the document. */
const KNOWN_TESTS_SHARE = 0.05;
const KNOWN_TESTS_MAX = 300;

/** The canonical test names in this user's archive, most-used first, within a budget of characters. */
export async function knownTestNames(userId: string): Promise<string[]> {
  const budget = Math.floor(llmContextChars() * KNOWN_TESTS_SHARE);
  const names = (await getStore().measurements.names(userId)).sort((a, b) => b.count - a.count);
  const out: string[] = [];
  let used = 0;
  for (const { canonical } of names) {
    if (out.length >= KNOWN_TESTS_MAX || used + canonical.length + 2 > budget) break;
    out.push(canonical);
    used += canonical.length + 2;
  }
  return out;
}

/** Runs a model call when one of the places for them is free. */
type Slot = <T>(call: () => Promise<T>) => Promise<T>;

/**
 * What a document's parts gave, by the part's pages. Kept between the two tries of a document (`readDocumentsOrWait`), so the second asks
 * only about the parts the first did not read. `halve`: the part's answer did not fit the task's whole cap, and it is read as two halves.
 */
export type PartsRead = Map<string, ExtractionResult | 'halve'>;

/** What the readings of one run share: the places for model calls (documents and their parts together never take more than the setting), and what this document's parts gave so far. */
export interface ReadingRun { slot: Slot; parts: PartsRead }

/** Every one of them has ended before a failure is thrown, so what the others read is kept. A model that could not be asked comes first: it is what the caller waits on. */
async function allEnded<T>(running: Array<Promise<T>>): Promise<T[]> {
  const ended = await Promise.allSettled(running);
  const failures = ended.flatMap(e => (e.status === 'rejected' ? [e.reason as unknown] : []));
  if (failures.length > 0) throw failures.find(f => modelWait(f)) ?? failures[0];
  return ended.map(e => (e as PromiseFulfilledResult<T>).value);
}

export async function readDocument(
  userId: string,
  documentId: string,
  pages: PageSummary[],
  model?: string,
  /** What the plan charges these pages under: the upload's id, or a new key for a read someone asked for again (a page is charged once for a key). */
  readKey?: string,
  run: ReadingRun = { slot: limiter(llmConcurrency()), parts: new Map() },
): Promise<DocumentReading> {
  const store = getStore();

  // The tests already in the archive go with every part, so one test is named one way across labs.
  const knownTests = await knownTestNames(userId);
  // The person's own tags, so a category is not split into near-duplicates by the model's wording.
  const knownTags = (await store.tags.listFor(userId)).map(t => t.name);
  // What the owner wrote on this document helps a new reading, and is kept through it.
  const doc = await store.documents.findFor(userId, documentId);
  const ownerNotes = doc?.user_notes ?? null;
  const key = readKey ?? doc?.source_file_id;
  const window = llmContextChars();

  // A visit a clinic sent with its record: the record's values are the reading, and the file is not read. Only the record's free text goes to the
  // model, and what it finds is added where the clinic said nothing (`clinic-record.ts`). A model that cannot be asked is waited for, as for any
  // document; one whose answer cannot be used leaves the record as it is, which is already a reading. The record is one document's: the one that
  // holds the file's first page. A part the owner split off is read from its own pages, so a record's results are never on two documents.
  // The upload is looked up for every document, so documents read side by side reach the model in the same order whether or not one has a record.
  const upload = doc ? await store.sourceFiles.findFor(userId, doc.source_file_id) : null;
  const record = doc?.page_start === 1 ? storedClinicRecord(upload?.clinic_record) : null;
  if (record) {
    const first = pages[0]!;
    let read: ExtractionResult | null = null;
    if (record.text) {
      const text = record.text;
      try {
        const answer = await run.slot(() => extractFields(`--- page ${first.page_number} ---\n${text}`, knownTests, model, knownTags, ownerNotes, 1, key ? { upload: key, pages: [first.source_page] } : undefined));
        read = answer === EXTRACTION_FALLBACK ? null : answer;
      } catch (err) {
        if (modelWait(err)) throw err;
        logger.warn('the notes of a clinic\'s record could not be read; the record is kept as sent', { documentId, error: describeError(err) });
      }
    }
    const extraction = readingOfRecord(record, first.page_number, read);
    return { extraction, ...(await groundReading(userId, documentId, pages, extraction)) };
  }

  // Once the model could not be asked (an allowance, an outage), the parts still waiting for a place are not asked: the document waits whole.
  let waiting: unknown = null;
  const ask = (part: Part, room?: 'whole'): Promise<ExtractionResult> => run.slot(async () => {
    if (waiting) throw waiting;
    try {
      return await extractFields(part.text, knownTests, model, knownTags, ownerNotes, part.pages, key ? { upload: key, pages: part.sourcePages } : undefined, room);
    } catch (err) {
      if (modelWait(err)) waiting ??= err;
      throw err;
    }
  });
  const cutLong = (err: unknown): err is AnswerCutError => err instanceof AnswerCutError && err.kind === 'long';

  // The pages asked about by themselves. One of them read short is not asked again: the same question is no remedy.
  const alone = new Set<number>();

  /**
   * One part: asked in the room its text earns (`llm/answer-room.ts`); if the answer was only longer than that, at once with the task's
   * whole cap; if it does not fit that either, as two halves of its pages, each the same way. A single page whose answer does not fit
   * the cap is the one thing given up on, and its error is thrown. Nothing that ran away is asked for with more room.
   */
  const readPart = async (part: Part): Promise<ExtractionResult[]> => {
    const id = part.of.map(p => p.id).join(' ');
    if (part.pages === 1) alone.add(part.of[0]!.page_number);
    const known = run.parts.get(id);
    if (known && known !== 'halve') return [known];
    if (!known) {
      try {
        const read = await ask(part).catch((err: unknown) => {
          if (cutLong(err) && err.lowered) return ask(part, 'whole');
          throw err;
        });
        if (read !== EXTRACTION_FALLBACK) run.parts.set(id, read);
        return [read];
      } catch (err) {
        if (!cutLong(err) || part.pages < 2) throw err;
        run.parts.set(id, 'halve');
      }
    }
    const half = Math.ceil(part.pages / 2);
    return (await allEnded([part.of.slice(0, half), part.of.slice(half)].map(pages => readPart(partOf(pages, window))))).flat();
  };

  const extractions = (await allEnded(chunkPages(pages, Math.min(window, partChars(llmExtractionCap())), window).map(readPart))).flat();
  let extraction = await shortPagesReadAgain(documentId, pages, mergeExtractions(extractions), alone, page => readPart(partOf([page], window)));
  if (extractions.length > 1 && extraction !== EXTRACTION_FALLBACK) {
    // Each part summed up its own pages, and the first part's summary is not the document's: one more short call writes one from them all.
    const summary = await overallSummary(documentId, extractions.map(e => e.ai_summary.trim()).filter(Boolean), run.slot, model);
    if (summary) extraction = { ...extraction, ai_summary: summary };
  }
  if (extraction !== EXTRACTION_FALLBACK) {
    // A date read month first from a paper that prints it day first is put back as printed (`day-first.ts`).
    const text = pages.map(p => p.raw_text ?? '').join('\n');
    const asPrinted = <T extends string | null | undefined>(iso: T) => dayFirst(iso, text, extraction.language);
    extraction = { ...extraction, doc_date: asPrinted(extraction.doc_date), measurements: extraction.measurements.map(m => ({ ...m, date: asPrinted(m.date) })) };
  }

  return { extraction, ...(await groundReading(userId, documentId, pages, extraction)) };
}

/**
 * What a reading found, as rows to write: each field and result on the page the model names, with where on it its supporting phrase is.
 * Grounded before any write, so a caller's transaction holds only store calls.
 */
async function groundReading(userId: string, documentId: string, pages: PageSummary[], extraction: ExtractionResult): Promise<Pick<DocumentReading, 'fields' | 'measurements'>> {
  const store = getStore();
  // Where on its page a supporting phrase is, as a box; null when it cannot be pinned down. A page's elements are read once for all its fields and results.
  const contexts = new Map<string, ReturnType<typeof store.pages.findGroundingContext>>();
  const locate = async (pageId: string, snippet: string) => {
    if (!contexts.has(pageId)) contexts.set(pageId, store.pages.findGroundingContext(userId, pageId));
    const context = await contexts.get(pageId)!;
    return context ? snippetBox(snippet, context.elements, context.imageWidth, context.imageHeight) : null;
  };

  const fields = await Promise.all(
    extraction.fields.map(async (field): Promise<NewExtractedField> => {
      const page = pageFor(pages, field.page_number);
      return {
        id: uuidv4(),
        documentId,
        pageId: page.id,
        label: field.label,
        value: field.value,
        groupNo: field.group ?? null,
        sourceSnippet: field.source_snippet,
        bbox: await locate(page.id, field.source_snippet),
        confidence: field.confidence,
      };
    }),
  );

  const measurements = await Promise.all(
    normaliseMeasurements(extraction.measurements, extraction.doc_date, extraction.language).map(async (m): Promise<NewMeasurement> => {
      const page = pageFor(pages, m.page_number);
      const canonical = await store.measurements.resolveCanonical(userId, m.canonical);
      return {
        id: uuidv4(),
        documentId,
        pageId: page.id,
        name: m.name,
        // A name the owner has merged into another is filed under the other, and remembers it, so the join can be taken back.
        canonical,
        mergedFrom: canonical !== m.canonical ? m.canonical : null,
        valueText: m.value_text,
        valueNum: m.value_num,
        unit: m.unit,
        refLow: m.ref_low,
        refHigh: m.ref_high,
        flag: m.flag,
        takenOn: m.taken_on,
        sourceSnippet: m.source_snippet,
        bbox: await locate(page.id, m.source_snippet),
        confidence: m.confidence,
      };
    }),
  );
  return { fields, measurements };
}

/**
 * A page the reading passed over (`pagesReadShort`) is asked about once more, alone, and what that gives is the page's results when it is
 * more than the page had. A page of one test's name after another with no result (a list of tests to have done) is asked about once
 * for nothing, and that is all it costs. Never a reason for a document to fail or to wait: a page that could not be asked about, or
 * whose answer was no better, keeps what it has.
 */
async function shortPagesReadAgain(
  documentId: string,
  pages: PageSummary[],
  extraction: ExtractionResult,
  alone: ReadonlySet<number>,
  readAlone: (page: PageSummary) => Promise<ExtractionResult[]>,
): Promise<ExtractionResult> {
  if (extraction === EXTRACTION_FALLBACK) return extraction;
  const short = pagesReadShort(pages, extraction.measurements).filter(n => !alone.has(n));
  if (short.length === 0) return extraction;

  const better = new Map<number, ExtractionResult['measurements']>();
  await Promise.all(short.map(async number => {
    const had = extraction.measurements.filter(m => m.page_number === number).length;
    const [read] = await readAlone(pages.find(p => p.page_number === number)!).catch((err: unknown) => {
      logger.warn('a page read short could not be asked about again', { documentId, error: describeError(err) });
      return [];
    });
    if (read && read !== EXTRACTION_FALLBACK && read.measurements.length > had) {
      better.set(number, read.measurements.map(m => ({ ...m, page_number: number })));
    }
  }));
  logger.warn('pages of a document were read short and asked about again', { documentId, pages: short.length, better: better.size });
  if (better.size === 0) return extraction;
  const kept = extraction.measurements.filter(m => !better.has(m.page_number));
  const again = short.flatMap(number => better.get(number) ?? []);
  return { ...extraction, measurements: [...kept, ...again].sort((a, b) => a.page_number - b.page_number) };
}

/**
 * One summary of a document read in parts, written by the model from the parts' summaries (the `summary` task: no page and no field goes
 * with it). Null when there is nothing to join or it gave nothing: the document then keeps the first part's summary, and is not held
 * back or read again for want of this one, whatever the reason was.
 */
async function overallSummary(documentId: string, summaries: string[], slot: Slot, model?: string): Promise<string | null> {
  if (summaries.length < 2) return null;
  try {
    return (await slot(() => summariseParts(summaries, model)))?.trim() || null;
  } catch (err) {
    logger.warn('the summary of a document read in parts was not written', { documentId, error: describeError(err) });
    return null;
  }
}

/**
 * Everything a reading produced, written into one document: its fields, its measurements, and the
 * doctors it names (added to the directory if new, and linked). Called inside the caller's transaction.
 *
 * `ownerDate` is the document's date where the owner set it: a result the reading dated by the document takes that one, not the date they corrected.
 */
export async function storeReading(tx: Store, userId: string, documentId: string, reading: DocumentReading, ownerDate?: string | null): Promise<void> {
  // What the owner added, changed or removed is theirs: a new reading does not overwrite it, repeat it or bring it back.
  const [heldFields, heldMeasurements, removedFields, removedMeasurements] = await Promise.all([
    tx.fields.listForDocument(userId, documentId),
    tx.measurements.listForDocument(userId, documentId),
    tx.fields.removedKeys(userId, documentId),
    tx.measurements.removedKeys(userId, documentId),
  ]);
  const fieldSlots = new Set(heldFields.map(f => fieldSlot(f.label, f.group_no)));
  const measurementSlots = new Set(heldMeasurements.map(m => measurementSlot(m.canonical, m.taken_on)));
  for (const field of reading.fields) {
    if (removedFields.has(fieldKey(field.label, field.value)) || fieldSlots.has(fieldSlot(field.label, field.groupNo))) continue;
    await tx.fields.create(userId, field);
  }
  for (const m of reading.measurements) {
    const takenOn = ownerDate !== undefined && m.takenOn === reading.extraction.doc_date ? ownerDate : m.takenOn;
    // A result removed before the date was corrected is remembered under the date it had then.
    if ([m.takenOn, takenOn].some(on => removedMeasurements.has(measurementKey(m.canonical, m.valueText, on))) || measurementSlots.has(measurementSlot(m.canonical, takenOn))) continue;
    await tx.measurements.create(userId, { ...m, takenOn });
  }

  const now = new Date().toISOString();
  for (const doctor of reading.extraction.doctors) {
    const id = await tx.doctors.upsert(userId, { name: doctor.name, specialty: cleanSpecialty(doctor.specialty), clinic: reading.extraction.provider, licenseCode: doctor.code }, now);
    if (id) await tx.doctors.link(userId, documentId, id, doctor.role, 'text', normaliseLicenseCode(doctor.code));
  }
  // A follow-up the document asks for, as a reminder for the owner to confirm (`reminders/index.ts`): proposed, never made on its own.
  await proposeReminders(tx, userId, documentId, reading.extraction);
}

/** A reading that gave nothing to keep: why, and whether asking once more can change it. */
interface Unread { failed: ReadFailure; again: boolean }

/**
 * An existing document read from its pages' text again: the part that waits on the model, so documents can be read in parallel.
 * Nothing is written here, and a reading that gave nothing is never written at all: the document keeps what it had (a reading, or what a
 * regrouped document kept of the one it was cut from), and the caller decides what an unread one is told (`readDocumentsOrWait`).
 *
 * `Unread`: the model was asked and its answer could not be kept, or it refused. Thrown: the model could not be asked (`modelWait`), which
 * is not this document's fault. Null: the document or its pages are gone.
 */
async function readExisting(userId: string, documentId: string, run: ReadingRun, model?: string, fresh = false): Promise<DocumentReading | Unread | null> {
  const store = getStore();
  const doc = await store.documents.findFor(userId, documentId);
  if (!doc) return null;

  // Pages the owner set aside are not read: that is what hiding one is for.
  const pages = pagesOf(doc, await store.pages.listForSourceFile(userId, doc.source_file_id)).filter(p => !p.hidden);
  if (pages.length === 0) return null;

  try {
    const reading = await readDocument(userId, documentId, pages, model, fresh ? `${doc.source_file_id}-r${Date.now().toString(36)}` : doc.source_file_id, run);
    return reading.extraction === EXTRACTION_FALLBACK ? { failed: 'unreadable', again: true } : reading;
  } catch (err) {
    // The model could not be asked: the caller decides whether to wait.
    if (modelWait(err)) throw err;
    if (err instanceof AnswerCutError && err.kind === 'runaway') return { failed: 'runaway', again: true };
    // The answer about a single page did not fit the task's whole cap. There is nothing smaller to ask about, and the same ask gives the same.
    if (err instanceof AnswerCutError) {
      logger.warn('the answer about one page of a document did not fit the cap', { documentId });
      return { failed: 'unreadable', again: false };
    }
    if (err instanceof LlmBlockedError) return { failed: 'refused', again: false };
    // Anything else (the provider turned the request down, a fault here) is not said to the owner in more words than the others. Never the text.
    logger.warn('a document could not be read', { documentId, error: describeError(err) });
    return { failed: 'unreadable', again: true };
  }
}

/**
 * Replaces what was read from a document before: title, date, provider, type, summary, tags and
 * fields, except what the owner set, added or changed by hand (and what they removed stays removed). The owner's notes stay. It is left unreviewed, since what it holds changed. All
 * writes, one transaction.
 */
async function applyReading(userId: string, documentId: string, reading: DocumentReading): Promise<void> {
  const store = getStore();
  const { extraction } = reading;
  await store.transaction(async tx => {
    // The headline the owner set by hand is theirs: only the rest is filled in again.
    const edited = new Set(await tx.documents.editedColumns(userId, documentId));
    const headline = {
      title: distinguishedTitle(extraction) || undefined,
      doc_date: extraction.doc_date ?? undefined,
      provider: extraction.provider ?? undefined,
      doc_type: extraction.doc_type,
      ai_summary: extraction.ai_summary,
    };
    // Whose words the summary is goes with it: a clinic's record's, or a model's.
    const summaryBy = edited.has('ai_summary') ? {} : { summary_by: extraction.summary_by ?? null };
    for (const column of Object.keys(headline) as Array<keyof typeof headline>) if (edited.has(column)) delete headline[column];
    await tx.documents.update(userId, documentId, {
      ...headline,
      ...summaryBy,
      language: cleanLanguageCode(extraction.language) ?? undefined,
      reviewed: false,
      needs_reading: false,
      read_failure: null,
    });
    // The tags the owner set by hand on this document stay as they are; otherwise they are the reading's.
    if (!edited.has('tags')) await tx.tags.setForDocument(userId, documentId, await tagsAsWords(tx, userId, extraction.suggested_tags));
    await tx.fields.deleteUnedited(userId, documentId);
    await tx.measurements.deleteUnedited(userId, documentId);
    // The doctors likewise: the owner's list stays; otherwise the reading's replace them, but not what a signature stamp gave, which is not in the text.
    if (!edited.has('doctors')) await tx.doctors.unlinkRead(userId, documentId);
    const ownerDate = edited.has('doc_date') ? (await tx.documents.findFor(userId, documentId))?.doc_date : undefined;
    await storeReading(tx, userId, documentId, edited.has('doctors') ? { ...reading, extraction: { ...extraction, doctors: [] } } : reading, ownerDate);
  });
  scheduleSync(userId); // its meaning may have changed
  scheduleLinking(userId, [documentId]);
}

/**
 * A form's printed heading alone ("BULETIN DE ANALIZE MEDICALE", "Scrisoare medicală") names the same thing on many papers, so eight of them on one
 * timeline had one name. When the reading gives only that, the title is completed from what was read, with no model: a lab report's first tests,
 * otherwise its diagnosis or reason, after a colon ("Buletin de analize medicale: TSH, FT4, anti-TPO"). A title that says more is left as it is.
 */
const GENERIC_HEADING = /^(buletin(ul)? de analize( medicale)?|rezultat(e|ul)?( de laborator| analize(lor)?)?|raport medical|bilet de (trimitere|externare)|scrisoare medicala|fisa de consultatie|reteta( medicala)?|laboratory (report|results)|lab (report|results)|test results|medical report|discharge (letter|summary)|laborbefund|befund(bericht)?|arztbrief|entlassungsbrief|referto( di laboratorio)?|lettera di dimissione|compte rendu( d.analyses| de consultation)?|resultats? d.analyses|lettre de sortie)$/;
export function distinguishedTitle(extraction: Pick<ExtractionResult, 'title' | 'measurements' | 'fields'>): string | null {
  const title = extraction.title?.trim() ?? '';
  if (!title) return null;
  const plain = fold(title).replace(/[.:]+$/, '').replace(/\s+/g, ' ').trim();
  if (!GENERIC_HEADING.test(plain)) return title;
  const tests = [...new Set(extraction.measurements.map(m => m.name.trim()).filter(Boolean))].slice(0, 3);
  const said = extraction.fields.find(f => /^(diagnosis|reason_for_visit|diagnostic)$/i.test(f.label) && f.value.trim())?.value.trim();
  const more = tests.length > 0 ? tests.join(', ') : said ? said.slice(0, 60) : '';
  return more ? `${title}: ${more}` : title;
}

/**
 * A tag the model made up is written as words, as a person would ("discharge note", not the system's "discharge-note"); one the account
 * already has, or a starter one, is kept as it is spelled there.
 */
export async function tagsAsWords(store: Store, userId: string, tags: string[]): Promise<string[]> {
  const known = new Set([...STARTER_TAGS, ...(await store.tags.listFor(userId)).map(t => t.name)]);
  return tags.map(t => (known.has(t) ? t : t.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim())).filter(Boolean);
}

/** Reads one document again and, if that worked, replaces what it held. */
export async function rereadDocument(userId: string, documentId: string, model?: string): Promise<boolean> {
  // Asked for by the owner, who is told it did not work and can ask again; the document keeps what it had.
  return (await readDocumentsOrWait(userId, [documentId], model, true)).read[0] ?? false;
}

/**
 * Several documents read again. The model calls run in parallel, up to the concurrency
 * setting; the writes then happen one after another. Whether each one worked, in the order given.
 */
export async function rereadDocuments(userId: string, documentIds: string[], model?: string): Promise<boolean[]> {
  return (await readDocumentsOrWait(userId, documentIds, model, true)).read;
}

/**
 * The same, and also why the documents not read were not. `wait` is the error of one the model could not be asked about (a daily
 * limit, an outage), which asking again later can change, or null. `unread` are the documents given up on: the model was asked about each
 * twice and gave nothing to keep, and one never read is told why (`read_failure`), so the screens say it could not be read and offer to
 * read it again, and nothing asks the model about it until the owner does. A document not read keeps what it had, and one never read
 * stays `needs_reading`.
 *
 * Each document is written when its own reading ends, the writes one after another, and `onEach` is told then: a reading that takes
 * minutes holds back neither the ones that ended nor the next to start, and a page closed meanwhile keeps what was read.
 *
 * The second try is made alone, after the others: whatever made a reading fail once is likeliest to do it again, and it is not to hold a
 * place among the readings twice. It asks only about the parts of the document the first try did not read, in the same room
 * (`llm/answer-room.ts`); a text the model refused, and a single page whose answer did not fit the task's cap, are not asked about again.
 * No second try once the model could not be asked about some document: then the upload is read again later (`readLater`), and these with it.
 *
 * The documents and the parts of a long one share the places for model calls, so the setting is the most in flight whatever the upload holds.
 */
export async function readDocumentsOrWait(
  userId: string,
  documentIds: string[],
  model?: string,
  fresh = false,
  onEach?: (index: number, read: boolean) => void,
): Promise<{ read: boolean[]; wait: unknown; unread: string[] }> {
  let wait: unknown = null;
  let writing: Promise<void> = Promise.resolve();
  const write = async (id: string, reading: DocumentReading): Promise<void> => {
    const mine = writing.then(() => applyReading(userId, id, reading));
    writing = mine.catch(() => undefined); // one that fails stops the reading (below), not the writes already waiting behind it
    await mine;
  };
  const slot = limiter(llmConcurrency());
  const partsRead = new Map<string, PartsRead>();
  const partsOf = (id: string): PartsRead => partsRead.get(id) ?? partsRead.set(id, new Map()).get(id)!;
  const ask = (id: string) => readExisting(userId, id, { slot, parts: partsOf(id) }, model, fresh).catch((err: unknown) => {
    // Only the model being away is a wait (`readExisting` throws nothing else of the model's); any other fault, the store's, is said
    // here and the document stays unread, to be read at the next start, since a wait the caller cannot take is dropped with nothing said (S9).
    if (modelWait(err)) wait ??= err;
    else logger.error('a document could not be read', { documentId: id, error: describeError(err) });
    return null;
  });

  const again: Array<{ index: number; id: string; first: Unread }> = [];
  const read = await mapLimit(documentIds, llmConcurrency(), async (id, index) => {
    // Once the model could not be asked about one, the rest are not asked either: they wait with it, without a call each that fails the same way.
    const reading = wait ? null : await ask(id);
    if (reading && 'failed' in reading) {
      again.push({ index, id, first: reading }); // counted when its second try ends
      return false;
    }
    partsRead.delete(id);
    if (reading) await write(id, reading);
    onEach?.(index, reading !== null);
    return reading !== null;
  });

  const unread: string[] = [];
  for (const { index, id, first } of again.sort((a, b) => a.index - b.index)) {
    let last: DocumentReading | Unread | null = first;
    if (wait) last = null;
    else if (first.again) last = await ask(id);
    if (last && !('failed' in last)) {
      await write(id, last);
      read[index] = true;
    } else if (last && (await giveUp(userId, id, last.failed))) {
      unread.push(id);
    }
    onEach?.(index, read[index]);
  }
  return { read, wait, unread };
}

/**
 * Says on a document never read why it could not be. One that holds a reading keeps it and is told nothing: the owner asked for another
 * and was answered that it did not work. Whether it was said.
 */
async function giveUp(userId: string, documentId: string, why: ReadFailure): Promise<boolean> {
  const store = getStore();
  const doc = await store.documents.findFor(userId, documentId);
  if (!doc?.needs_reading) return false;
  await store.documents.update(userId, documentId, { read_failure: why });
  logger.warn('a document was left unread', { documentId, why });
  return true;
}
