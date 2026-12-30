import { fileSystem } from '../files.js';
import type { HttpApp } from '../http.js';
import { readsByModel } from '../file-kind.js';
import path from 'path';
import { getStore } from '../store/index.js';
import { getJobStatus } from '../ingestion/pipeline.js';
import { retryFailedUpload } from '../ingestion/accept-upload.js';
import { restoreAgain } from '../archive/restore-again.js';
import { acceptParts, acceptPhotoParts } from '../ingestion/accept-parts.js';
import { similarityEnabled } from '../similarity/index.js';
import { removeUploadFiles } from '../ingestion/remove-upload.js';
import { removeKeptFile } from '../ingestion/kept-entry.js';
import { rawPhotoPath } from '../ingestion/raw-originals.js';
import { readDocumentsOrWait } from '../ingestion/document-reading.js';
import { repairPageSizes } from '../ingestion/page-size-repair.js';
import { scheduleLinking } from '../linking/index.js';
import { scheduleSync } from '../similarity/index.js';
import { aiReadingAllowed, getParser } from '../parser/index.js';
import { getAiReading, startAiReading } from '../ingestion/ai-reading.js';
import { activityOf, BUSY } from './upload-busy.js';
import { isId } from './inputs.js';
import { chatEnabled, linkingEnabled, loadLlmConfig, loadParserConfig, translationEnabled } from '../config.js';
import { chooseModel, modelCallsPossible } from '../llm/index.js';
import { requireAuth } from './middleware.js';
import { v4 as uuidv4 } from 'uuid';
import { applyRegroup, RegroupError } from '../ingestion/regroup.js';
import { openQuestions } from '../matching/index.js';
import { guessTitle } from '../ingestion/title-guess.js';
import { getReadingJob, isReadingUpload, readLater, startReadingUpload } from '../ingestion/read-upload.js';
import { forgetWaits, retryWaitingNow } from '../ingestion/model-wait.js';
import { arrangementOf, getRegroupJob, startRegroupAnalysis } from '../regroup/jobs.js';
import type { Document } from '../types.js';
import { ALL, documentsOfUpload } from '../ingestion/upload-documents.js';


/** What a client needs to name and place one document of an upload. */
function documentSummary(doc: Document) {
  return {
    id: doc.id, title: doc.title, doc_type: doc.doc_type, doc_date: doc.doc_date, provider: doc.provider,
    page_start: doc.page_start, page_end: doc.page_end, reviewed: doc.reviewed, needs_reading: !!doc.needs_reading,
    // Asked about and not read: the page says so and offers to read it again, where it would have said it is being read.
    read_failure: doc.needs_reading ? doc.read_failure ?? null : null,
  };
}

/** How far the reading of an upload's documents has got, while it runs: what the page says in place of a question. */
function readingProgress(sourceFileId: string): { read: number; documents: number } | null {
  const job = getReadingJob(sourceFileId);
  return job?.status === 'running' ? { read: job.read, documents: job.documents } : null;
}

/** One request cannot ask for an unbounded number of images to be sent. */
const MAX_PAGES_PER_READING = 200;

export async function sourceFileRoutes(app: HttpApp) {
  app.addHook('preHandler', requireAuth);

  // Every upload, newest first, with what it became, so the history can name each upload
  // by its documents and link to regrouping its pages.
  app.get('/api/source-files', async (req, reply) => {
    const store = getStore();
    const uploads = await store.sourceFiles.listFor(req.userId);
    // Those whose restore from an export failed and can be run again ("Restore again").
    const kept = new Set(await store.exportRestores.uploads(req.userId));
    // Two listings for all the uploads, not two for each: the upload's own screens show its documents before the owner has confirmed the grouping (only
    // set-aside ones are left out), and the documents whose every page the owner hid are counted, so an upload that is nothing but hidden pages can still be
    // opened and brought back.
    const byUpload = (documents: Document[]) => {
      const held = new Map<string, Document[]>();
      for (const d of documents) held.set(d.source_file_id, [...(held.get(d.source_file_id) ?? []), d]);
      return held;
    };
    const shown = byUpload(await store.documents.listFor(req.userId, { limit: ALL, offset: 0, includeUnconfirmed: true }));
    const everything = byUpload(await store.documents.listFor(req.userId, { limit: ALL, offset: 0, includeUnconfirmed: true, includeHidden: true }));
    const withDocuments = await Promise.all(
      uploads.map(async upload => {
        const documents = (shown.get(upload.id) ?? []).sort((a, b) => a.page_start - b.page_start).map(documentSummary);
        const hidden = (everything.get(upload.id) ?? []).length - documents.length;
        const waiting = getJobStatus(upload.id)?.waiting ?? getReadingJob(upload.id)?.waiting ?? null;
        // Whether the documents are being read now, so a list drawn just after the owner confirmed the grouping says so and does not ask again; how far that is.
        return { ...upload, documents, hidden_documents: hidden, waiting, reading_now: isReadingUpload(upload.id), reading_progress: readingProgress(upload.id), restorable: upload.status === 'error' && kept.has(upload.id) };
      }),
    );
    return reply.send(withDocuments.sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at)));
  });

  // One upload's pages and how they are grouped into documents: what the regrouping
  // screen draws. Page images come from /api/pages/:id/image, as everywhere else.
  app.get<{ Params: { id: string } }>('/api/source-files/:id', async (req, reply) => {
    const store = getStore();
    const upload = await store.sourceFiles.findFor(req.userId, req.params.id);
    if (!upload) return reply.status(404).send({ error: 'not found' });

    // A page stored with a size that is not its picture's is measured again here, once: the grid below is laid out by these.
    const pages = await repairPageSizes(req.userId, await store.pages.listForSourceFile(req.userId, upload.id));
    const documents = await documentsOfUpload(getStore(), req.userId, upload.id, { includeHidden: true });
    return reply.send({
      id: upload.id,
      uploaded_at: upload.uploaded_at,
      original_filename: upload.original_filename,
      status: upload.status,
      error_message: upload.error_message,
      page_count: upload.page_count,
      grouping_confirmed: upload.grouping_confirmed,
      // The documents are read after the grouping is confirmed: how far that is.
      reading: getReadingJob(upload.id) ?? null,
      pages: pages.map(p => ({
        id: p.id, page_number: p.page_number, image_width: p.image_width,
        image_height: p.image_height, extraction_source: p.extraction_source, hidden: !!p.hidden, source_page: p.source_page,
        // The picture's address carries it: without it a turned page kept showing the picture from before.
        rotation: p.rotation,
      })),
      // Every document, with whether the owner has hidden all of its pages: this screen is where that is undone.
      documents: documents.map(doc => {
        const held = pages.filter(p => p.page_number >= doc.page_start && p.page_number <= doc.page_end);
        // A document nothing has been read from yet is recognised by the first line of its first page (a guess, never stored).
        const guess = doc.needs_reading && !doc.title ? guessTitle(held.find(p => !p.hidden)?.raw_text) : null;
        return { ...documentSummary(doc), hidden: held.length > 0 && held.every(p => p.hidden), title_guess: guess };
      }),
    });
  });

  app.post('/api/source-files/upload', async (req, reply) => {
    return reply.send(await acceptParts(req.userId, req.parts()));
  });

  // The files of a visit a clinic sent, with who sent it, each after the visit's record for it where it has one: read from the record, not by a model (docs/integrations.md, step 4).
  app.post('/api/source-files/upload-visit', async (req, reply) => {
    return reply.send(await acceptParts(req.userId, req.parts(), { visit: true }));
  });

  // Several photos of one document, in the order they are sent: one upload whose pages they are.
  app.post('/api/source-files/upload-photos', async (req, reply) => {
    return reply.send(await acceptPhotoParts(req.userId, req.parts()));
  });

  // Try a failed upload again, as it was first read. No image is sent unless it would have been the first time. A file whose restore from an export
  // failed is restored again from what the export said of it (`restore-again.ts`), with no model, where that is kept.
  app.post<{ Params: { id: string } }>('/api/source-files/:id/retry', async (req, reply) => {
    const again = await restoreAgain(req.userId, req.params.id);
    if (again === 'started') return reply.status(202).send({ id: req.params.id, status: 'processing', restoring: true });
    if (again === 'unreadable') return reply.status(409).send({ error: 'what the export said of this file cannot be read by this version of Spine: update Spine, or add the ZIP again' });
    const outcome = await retryFailedUpload(req.userId, req.params.id);
    if (outcome === 'not_found') return reply.status(404).send({ error: 'not found' });
    if (outcome === 'not_failed') return reply.status(409).send({ error: 'only an upload that failed can be tried again' });
    return reply.status(202).send({ id: req.params.id, status: 'processing' });
  });

  // The photos of a scan session as the camera gave them, before straightening and enhancing; owner only, like the page images.
  app.get<{ Params: { id: string; n: string } }>('/api/source-files/:id/originals/:n', async (req, reply) => {
    const upload = await getStore().sourceFiles.findFor(req.userId, req.params.id);
    const found = upload ? rawPhotoPath(req.userId, upload, Number(req.params.n)) : null;
    if (!found) return reply.status(404).send({ error: 'not found' });
    return reply.type(found.type).header('Cache-Control', 'private, no-store').send(fileSystem().readStream(found.file));
  });

  // Delete an upload and everything made from it: its documents, fields and measurements, the page
  // images, the original and the backup mirror's copy. Not while it is being read, which would write rows
  // for an upload that no longer exists.
  app.delete<{ Params: { id: string } }>('/api/source-files/:id', async (req, reply) => {
    const { id } = req.params;
    const store = getStore();
    const file = await store.sourceFiles.findFor(req.userId, id);
    if (!file) return reply.status(404).send({ error: 'not found' });
    // Refused only while something is running on it. An upload that waits for the model (to read its pages, or its documents) is not:
    // its wait is forgotten with it, so nothing comes back for it.
    if (BUSY.deleting(activityOf(id, file))) {
      return reply.status(409).send({ error: 'this file is still being processed' });
    }
    // An entry of a scan a clinic sent (`ingestion/kept-entry.ts`): the scan goes with it, once it is saved and the app has been told. One offered or being saved is declined
    // or removed on its own page, which tells the clinic's app; deleted here, the app would not be told and Spine would keep the sealed study until it ran out.
    const kept = await store.keptFiles.forSource(req.userId, id);
    if (kept && (kept.state !== 'ready' || kept.untold)) return reply.status(409).send({ error: 'decline or remove the scan on its own page', code: 'kept_file' });
    forgetWaits(id);
    removeUploadFiles(req.userId, file);
    await store.sourceFiles.delete(req.userId, id);
    if (kept) await removeKeptFile(req.userId, kept);
    return reply.send({ deleted: true });
  });

  // The page is in front again: what waits for the model to answer is asked now rather than when its wait ends. A phone drops a call that is
  // out while its page is in the background, after the model answered it, and that reads as the service not answering (`retryWaitingNow`).
  app.post<{ Body: { plan?: unknown } }>('/api/source-files/retry-waiting', async (req, reply) => reply.send({ retried: retryWaitingNow({ plan: req.body?.plan === true }) }));

  // The owner has checked how the pages were grouped and it is right. Until then the upload's documents are out of the
  // timeline, search, shares and trends. Now they may appear, each when it has been read; then they are embedded and looked at for links.
  app.post<{ Params: { id: string } }>('/api/source-files/:id/grouping/confirm', async (req, reply) => {
    const { id } = req.params;
    const store = getStore();
    const file = await store.sourceFiles.findFor(req.userId, id);
    if (!file) return reply.status(404).send({ error: 'not found' });
    if (BUSY.confirming(activityOf(id, file))) {
      return reply.status(409).send({ error: 'this file is not ready to be confirmed' });
    }
    if (file.grouping_confirmed) return reply.send({ confirmed: true });
    // Saying the grouping is right answers what the analysis suggested.
    await store.regroupPlans.remove(req.userId, id);

    // The documents are read now, once, for the grouping the owner approved (SECURITY.md M-29); they appear when that is over.
    // An upload with nothing left to read (an older one, a restored one) is confirmed at once.
    const waiting = (await documentsOfUpload(getStore(), req.userId, id, { includeHidden: true, includeUnconfirmed: true })).some(d => d.needs_reading);
    if (waiting) {
      // The owner's decision is recorded now, and the page does not ask again. The documents are read in the background, and each appears in the timeline when it is read (a document nothing has been read from is not shown).
      await store.sourceFiles.setGroupingConfirmed(req.userId, id, true);
      return reply.status(202).send({ confirmed: true, reading: startReadingUpload(req.userId, id, true) });
    }

    await store.sourceFiles.setGroupingConfirmed(req.userId, id, true);
    scheduleSync(req.userId);
    scheduleLinking(req.userId, (await documentsOfUpload(getStore(), req.userId, id)).map(d => d.id));
    return reply.send({ confirmed: true });
  });

  // "Read again": the documents of an upload that could not be read (`read_failure`) go back to waiting to be read, and are read in the
  // background as after a confirmation. Nothing else asks the model about them again, so this is the owner's.
  app.post<{ Params: { id: string } }>('/api/source-files/:id/read-again', async (req, reply) => {
    const { id } = req.params;
    const store = getStore();
    const file = await store.sourceFiles.findFor(req.userId, id);
    if (!file) return reply.status(404).send({ error: 'not found' });
    if (BUSY.confirming(activityOf(id, file))) {
      return reply.status(409).send({ error: 'this file is still being processed' });
    }
    const failed = (await documentsOfUpload(getStore(), req.userId, id, { includeHidden: true, includeUnconfirmed: true })).filter(d => d.needs_reading && d.read_failure);
    for (const doc of failed) await store.documents.update(req.userId, doc.id, { needs_reading: true });
    // Before the grouping is confirmed nothing is read (SECURITY.md M-29): they are read with the others when it is.
    if (failed.length === 0 || !file.grouping_confirmed) return reply.send({ documents: failed.length, reading: null });
    return reply.status(202).send({ documents: failed.length, reading: startReadingUpload(req.userId, id, false) });
  });

  // Extract the details of some of an upload's documents again, from the text already read (no image
  // is sent). The "Done" of regrouping: the splits and joins were saved without reading, and this reads
  // every document they touched once.
  app.post<{ Params: { id: string }; Body: { document_ids?: unknown } }>('/api/source-files/:id/extract', async (req, reply) => {
    const { id } = req.params;
    const store = getStore();
    const file = await store.sourceFiles.findFor(req.userId, id);
    if (!file) return reply.status(404).send({ error: 'not found' });

    const ids = req.body?.document_ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500 || ids.some(x => typeof x !== 'string') || new Set(ids).size !== ids.length) {
      return reply.status(400).send({ error: 'document_ids must be 1 to 500 different document ids' });
    }
    if (BUSY.reading(activityOf(id, file))) return reply.status(409).send({ error: 'this file is still being processed' });
    const held = new Map((await documentsOfUpload(getStore(), req.userId, id, { includeHidden: true, includeUnconfirmed: true })).map(d => [d.id, d]));
    if (!(ids as string[]).every(documentId => held.has(documentId))) return reply.status(404).send({ error: 'document not found in this upload' });

    // While the grouping is not confirmed nothing is read: the documents are marked, and read once when it is (SECURITY.md M-29).
    if (!file.grouping_confirmed) {
      for (const documentId of ids as string[]) await store.documents.update(req.userId, documentId, { needs_reading: true });
      return reply.send({ results: (ids as string[]).map(documentId => ({ id: documentId, reread: 'deferred' })) });
    }

    // A document whose every page is hidden has nothing to read: it is skipped, not failed, and stays as it is.
    const pagesShown = (await store.pages.listForSourceFile(req.userId, id)).filter(p => !p.hidden);
    const readable = (ids as string[]).filter(documentId => {
      const doc = held.get(documentId)!;
      return pagesShown.some(p => p.page_number >= doc.page_start && p.page_number <= doc.page_end);
    });
    const { read, wait } = await readDocumentsOrWait(req.userId, readable);
    // One the model could not be asked about and that was left unread (a regrouped document is) is read later by itself. One that
    // was read before keeps that reading, and the owner is told this one did not work.
    const unread = new Set((await documentsOfUpload(getStore(), req.userId, id, { includeHidden: true, includeUnconfirmed: true })).filter(d => d.needs_reading).map(d => d.id));
    const later = !!wait && readable.some((documentId, i) => !read[i] && unread.has(documentId)) && readLater(req.userId, id, wait) !== null;
    const outcome = new Map(readable.map((documentId, i) => [documentId, read[i] ? 'done' : later && unread.has(documentId) ? 'waiting' : 'failed'] as const));
    return reply.send({ results: (ids as string[]).map(documentId => ({ id: documentId, reread: outcome.get(documentId) ?? 'skipped' })) });
  });

  // What the page needs to offer "Read with AI", and to say where the images would go.
  app.get('/api/capabilities', async (_req, reply) => {
    const llm = loadLlmConfig();
    const parser = loadParserConfig();
    return reply.send({
      // `connected` is false where no model can be called at all (a device whose server has no relay): nothing is sent anywhere.
      aiReading: { enabled: aiReadingAllowed(), provider: llm.provider, endpoint: llm.endpoint ?? null, connected: modelCallsPossible(llm.provider) },
      // Whether documents can be found by meaning (embeddings are on), for the search page to offer it.
      similarity: { enabled: similarityEnabled() },
      // Which features send content to the model provider (the account page lists them, so no call is a surprise).
      features: { translation: translationEnabled(), chat: chatEnabled(), linking: linkingEnabled() },
      // How an upload is read here, so "Read whole document" can say what it will do.
      reading: { mode: parser.mode, ocr: parser.ocrEnabled, images: parser.mode === 'hybrid' || parser.mode === 'multimodal' },
      // What a person can pick for a reading; the first is what uploads use.
      // `endpoint` is where a reading with that model would go, which is not always where the default's does.
      models: llm.models.map((choice, i) => ({ id: choice.id, label: choice.label, default: i === 0, endpoint: choice.endpoint ?? llm.endpoint ?? null })),
    });
  });

  // Read chosen pages with the model, then extract again the documents they belong to: the
  // page- and document-level "Read with AI". Only those pages' images are sent, so the same
  // operator switch applies as for every other route that sends one (SECURITY.md M-7).
  app.post<{ Params: { id: string }; Body: { page_ids?: unknown; model?: unknown; strategy?: unknown; thinking?: unknown } }>('/api/source-files/:id/ai-reading', async (req, reply) => {
    const { id } = req.params;
    const store = getStore();
    const file = await store.sourceFiles.findFor(req.userId, id);
    if (!file) return reply.status(404).send({ error: 'not found' });

    // `model`: each page's image goes to the model (Read page with AI). `configured`: the pages are read the way an
    // upload reads them, by the parser the operator set (Read whole document), which sends an image only if
    // that parser does, or if the upload is a photo.
    const strategy = req.body?.strategy ?? 'model';
    if (strategy !== 'model' && strategy !== 'configured') {
      return reply.status(400).send({ error: 'strategy must be model or configured' });
    }
    const sendsImages = strategy === 'model' || readsByModel(file) || getParser().imageEgress;
    if (sendsImages && !aiReadingAllowed()) {
      return reply.status(409).send({ error: 'AI reading is not enabled on this server' });
    }

    const pageIds = req.body?.page_ids;
    if (!Array.isArray(pageIds) || pageIds.length === 0 || pageIds.length > MAX_PAGES_PER_READING
        || pageIds.some(p => typeof p !== 'string') || new Set(pageIds).size !== pageIds.length) {
      return reply.status(400).send({ error: `page_ids must be 1 to ${MAX_PAGES_PER_READING} different page ids` });
    }
    const model = chooseModel(req.body?.model);
    if (model === null) return reply.status(400).send({ error: 'that model is not offered' });
    // Let the model think before it answers. Only the page-by-page reading asks for it; the whole-document one reads as an upload does.
    const thinking = req.body?.thinking ?? false;
    if (typeof thinking !== 'boolean') return reply.status(400).send({ error: 'thinking must be true or false' });
    // Pages of another upload, or another user's, are reported the same as pages that do not exist.
    const known = new Set((await store.pages.listForSourceFile(req.userId, id)).map(p => p.id));
    if (!(pageIds as string[]).every(p => known.has(p))) {
      return reply.status(400).send({ error: 'a page is not part of this upload' });
    }

    if (BUSY.reading(activityOf(id, file))) return reply.status(409).send({ error: 'this file is still being processed' });

    return reply.status(202).send(startAiReading(req.userId, id, pageIds as string[], model, strategy, thinking && strategy === 'model'));
  });

  // What this upload introduced that may be the same as something already held (a doctor, a test, a tag, a provider), and a code a
  // document printed that is not the directory's: the questions the owner still has to answer (SECURITY.md M-26). Worked out now, from the
  // current state, so an answered or merged pair is not there.
  app.get<{ Params: { id: string } }>('/api/source-files/:id/matches', async (req, reply) => {
    if (!(await getStore().sourceFiles.findFor(req.userId, req.params.id))) return reply.status(404).send({ error: 'not found' });
    return reply.header('Cache-Control', 'no-store').send({ questions: await openQuestions(req.userId, req.params.id) });
  });

  // "No, these are different" (or "keep the directory's code"): remembered, so the same question is not asked again. "Yes" is the
  // merge itself, made through the ordinary merge route.
  app.post<{ Body: { id?: unknown; decision?: unknown } }>('/api/match-decisions', async (req, reply) => {
    const { id, decision } = req.body ?? {};
    const parsed = typeof id === 'string' && id.length <= 400 ? /^(doctor|test|tag|provider|code):(.+)$/.exec(id) : null;
    if (!parsed) return reply.status(400).send({ error: 'id must be the id of a question' });
    if (decision !== 'different' && decision !== 'keep') return reply.status(400).send({ error: 'decision must be different or keep' });
    await getStore().matchDecisions.add(req.userId, parsed[1], parsed[2], new Date().toISOString());
    return reply.send({ ok: true });
  });

  // Which pages of a mixed upload belong together (SECURITY.md M-24). The text read from the pages goes to the configured model
  // provider, as it did to read the documents, one call per candidate group; it runs in the background, the plan is kept, and the
  // app starts a conversation when it is ready. Nothing is changed by it.
  app.post<{ Params: { id: string }; Body: { conversation_id?: unknown } | undefined }>('/api/source-files/:id/regroup/analyze', async (req, reply) => {
    const { id } = req.params;
    const file = await getStore().sourceFiles.findFor(req.userId, id);
    if (!file) return reply.status(404).send({ error: 'not found' });
    if (BUSY.confirming(activityOf(id, file))) return reply.status(409).send({ error: 'this file is still being processed' });
    // The conversation it was asked for in, if the chat sent one: the report is written there (and only if it is theirs).
    const asked = req.body?.conversation_id;
    const conversationId = isId(asked) ? asked : null;
    return reply.status(202).send(startRegroupAnalysis(req.userId, id, conversationId));
  });

  // The state of the analysis and the plan it found, if there is one.
  app.get<{ Params: { id: string } }>('/api/source-files/:id/regroup', async (req, reply) => {
    const { id } = req.params;
    const store = getStore();
    if (!(await store.sourceFiles.findFor(req.userId, id))) return reply.status(404).send({ error: 'not found' });
    const saved = await store.regroupPlans.get(req.userId, id);
    // Whether the pages are still in the documents the plan was made from: once they moved, what it suggests is about something else.
    const current = !!saved && (saved.plan as { arrangement?: string }).arrangement === (await arrangementOf(req.userId, id)).arrangement;
    return reply.header('Cache-Control', 'no-store').send({ job: getRegroupJob(id) ?? { status: 'idle' }, plan: saved?.plan ?? null, current });
  });

  // The owner does not want what it suggested: it is not shown again.
  app.delete<{ Params: { id: string } }>('/api/source-files/:id/regroup', async (req, reply) => {
    const store = getStore();
    if (!(await store.sourceFiles.findFor(req.userId, req.params.id))) return reply.status(404).send({ error: 'not found' });
    await store.regroupPlans.remove(req.userId, req.params.id);
    return reply.send({ ok: true });
  });

  // Make the groups the owner chose: each is a list of page ids, in reading order. Pages not named stay with the pages they were with.
  // The documents that changed are unreviewed and returned, to be read again (POST .../extract), as after any regrouping.
  app.post<{ Params: { id: string }; Body: { groups?: unknown } }>('/api/source-files/:id/regroup', async (req, reply) => {
    const { id } = req.params;
    const store = getStore();
    const file = await store.sourceFiles.findFor(req.userId, id);
    if (!file) return reply.status(404).send({ error: 'not found' });
    const groups = req.body?.groups;
    if (!Array.isArray(groups) || groups.length === 0 || groups.length > 200 || !groups.every(g => Array.isArray(g) && g.length > 0 && g.length <= 500 && g.every(p => typeof p === 'string'))) {
      return reply.status(400).send({ error: 'groups must be lists of page ids' });
    }
    if (BUSY.regrouping(activityOf(id, file))) return reply.status(409).send({ error: 'this file is still being processed' });
    try {
      return reply.send(await applyRegroup(req.userId, id, groups as string[][], uuidv4));
    } catch (err) {
      if (err instanceof RegroupError) return reply.status(err.code === 'not_found' ? 404 : err.code === 'inconsistent' ? 409 : 400).send({ error: err.message });
      throw err;
    }
  });

  app.get<{ Params: { id: string } }>('/api/source-files/:id/ai-reading', async (req, reply) => {
    if (!(await getStore().sourceFiles.findFor(req.userId, req.params.id))) {
      return reply.status(404).send({ error: 'not found' });
    }
    return reply.send(getAiReading(req.params.id) ?? { status: 'idle' });
  });

  app.get<{ Params: { id: string } }>('/api/source-files/:id/status', async (req, reply) => {
    const { id } = req.params;
    const row = await getStore().sourceFiles.findFor(req.userId, id);

    if (!row) return reply.status(404).send({ error: 'not found' });

    const job = getJobStatus(id);
    // What the upload became, so the page can name it by its documents' titles rather
    // than the file name. Empty until processing has finished.
    const documents = row.status === 'done'
      ? (await documentsOfUpload(getStore(), req.userId, id, { includeUnconfirmed: true })).map(documentSummary)
      : [];
    return reply.send({
      status: row.status,
      // Known once the file's pages have been made: the row says it while the upload is still being prepared.
      page_count: row.page_count,
      original_filename: row.original_filename,
      progress: job?.progress ?? (row.status === 'done' ? 100 : 0),
      step: job?.step ?? row.status,
      error: row.error_message,
      // A restore from an export that failed, which can be run again from what the export said of the file.
      restorable: row.status === 'error' && row.from_export && (await getStore().exportRestores.get(req.userId, id)) !== null,
      grouping_confirmed: row.grouping_confirmed,
      // The documents are being read (a one-page upload starts that itself), so the grouping is about to be confirmed: not a question.
      reading: isReadingUpload(id),
      reading_progress: readingProgress(id),
      // Waiting for the model (a daily limit, an outage): the upload, or its unread documents, are read by themselves at `retry_at`.
      waiting: job?.waiting ?? getReadingJob(id)?.waiting ?? null,
      documents,
    });
  });
}
