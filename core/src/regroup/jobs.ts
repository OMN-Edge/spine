import { getStore } from '../store/index.js';
import { getChatLlm } from '../llm/index.js';
import { getEmbedder } from '../embedding/index.js';
import { llmContextChars } from '../config.js';
import { logger } from '../logger.js';
import { describeError } from '../failure.js';
import { announceRegroupLater } from '../chat/notices.js';
import { planRegrouping, type RegroupPlan } from './analyze.js';
import { documentsOfUpload, pagesOf } from '../ingestion/upload-documents.js';

/**
 * The analysis of a mixed upload runs in the background (a model call per group, tens of seconds for a bulk export), as reading
 * pages again does: the owner confirms it, it runs, the plan is kept, and the app starts a conversation when it is ready. The state
 * of a run is in memory; the plan it produces is stored (`regroup_plans`).
 */
export interface RegroupJob {
  status: 'running' | 'done' | 'failed';
  step: string;
  progress: number;
  started_at: string;
  finished_at?: string;
  /** Why it failed: the model that could not be asked (a limit, the plan, an outage), or what else stopped it. */
  error?: string;
}

const jobs = new Map<string, RegroupJob>();

export const getRegroupJob = (sourceFileId: string): RegroupJob | null => jobs.get(sourceFileId) ?? null;
export const isAnalysingPages = (sourceFileId: string): boolean => jobs.get(sourceFileId)?.status === 'running';
export function resetRegroupJobs(): void { jobs.clear(); }

/** The upload's documents with their pages, as they are now, and that arrangement in one string: a plan is about the one it was made from. */
export async function arrangementOf(userId: string, sourceFileId: string) {
  const store = getStore();
  const pages = await store.pages.listForSourceFile(userId, sourceFileId);
  const documents = (await documentsOfUpload(store, userId, sourceFileId, 'all'))
    .map(d => ({ id: d.id, page_ids: pagesOf(d, pages).map(p => p.id) }));
  return { pages, documents, arrangement: documents.map(d => d.page_ids.join()).join('|') };
}

/** Embeddings of page text (the embedder sends them in batches of its own). */
const embedPages = (texts: string[]): Promise<Float32Array[]> => getEmbedder().embed(texts, 'document');

/**
 * The model is shown a share of the context for each page of a group (a fortieth: a group has up to eight pages, and the prompt and the
 * answer need room), never less than a paragraph or more than a page or so of text.
 */
const PAGE_SHARE_OF_CONTEXT = 40;
const PAGE_CHARS_MIN = 500;
const PAGE_CHARS_MAX = 1500;

export function startRegroupAnalysis(userId: string, sourceFileId: string, conversationId: string | null = null): RegroupJob {
  const running = jobs.get(sourceFileId);
  if (running?.status === 'running') return running;
  const job: RegroupJob = { status: 'running', step: 'reading the pages', progress: 0, started_at: new Date().toISOString() };
  jobs.set(sourceFileId, job);

  void (async () => {
    try {
      const store = getStore();
      const { pages, documents, arrangement } = await arrangementOf(userId, sourceFileId);
      job.step = 'finding which pages belong together';
      const llm = getChatLlm();
      const plan: RegroupPlan = await planRegrouping(
        pages.map(p => ({ id: p.id, page_number: p.page_number, raw_text: p.raw_text, hidden: p.hidden })),
        documents,
        pageTexts => llm.judgeGrouping(pageTexts),
        getEmbedder().enabled ? embedPages : null,
        {
          pageChars: Math.max(PAGE_CHARS_MIN, Math.min(PAGE_CHARS_MAX, Math.floor(llmContextChars() / PAGE_SHARE_OF_CONTEXT))),
          progress: (done, total) => { job.progress = Math.round((done / Math.max(1, total)) * 100); job.step = `checking groups (${done} of ${total})`; },
        },
      );
      await store.regroupPlans.save(userId, sourceFileId, { ...plan, arrangement }, plan.created_at);
      job.status = 'done'; job.progress = 100; job.step = 'ready'; job.finished_at = new Date().toISOString();
      // Counts only, no page text: tuning the thresholds is done from these.
      logger.info('regrouping analysed', { sourceFileId, pages: plan.pages_considered, unreadable: plan.pages_unreadable, proposed: plan.groups.length, unchanged: plan.unchanged_groups, calls: plan.model_calls, embeddings: plan.embeddings });
      announceRegroupLater(userId, sourceFileId, conversationId);
    } catch (err) {
      logger.warn('regrouping analysis failed', { sourceFileId, error: describeError(err) });
      job.status = 'failed'; job.step = 'failed'; job.error = describeError(err); job.finished_at = new Date().toISOString();
    }
  })();
  return job;
}
