import { clusterPages, meanSimilarity, readingOrder } from './cluster.js';
import { featuresOf, MIN_TEXT, similarityMatrix, type PageFeatures } from './features.js';
import type { GroupingJudgement, GroupingPage } from '../llm/types.js';
import { mapLimit } from '../concurrency.js';
import { llmConcurrency } from '../config.js';
import { modelWait } from '../llm/availability.js';
import { logger } from '../logger.js';
import { describeError } from '../failure.js';

/**
 * Which pages belong together, for an upload whose pages came out mixed (a bulk export). Three steps, none of which changes anything:
 *
 *  1. **Signals, no model**: words, reference numbers, dates, "page 2 of 4" markers, and embeddings where they are on, make a
 *     similarity for every pair of pages (`features.ts`), and average-linkage clustering proposes groups (`cluster.ts`), generously.
 *  2. **A model validates every group**: do these pages form one coherent document? If not, how do they divide? Its answer replaces
 *     the clustering's wherever they differ, so the clustering only has to find candidates, not be right.
 *  3. **Left-over pages are offered to the nearest group**, and the model is asked whether the page belongs.
 *
 * What comes out is a plan: groups of pages, each with how sure the model was and one sentence on why. It is proposed to the owner
 * (`chat/actions.ts`) and applied only on their Confirm (`ingestion/regroup.ts`).
 */
export type Judge = (pages: GroupingPage[]) => Promise<GroupingJudgement | null>;

export interface PlanGroup {
  /** In reading order. */
  page_ids: string[];
  page_numbers: number[];
  /** `validated`: the model said they hold together. `uncertain`: it said so without conviction. `unchecked`: no verdict (the budget ran out, or the answer was unusable). */
  status: 'validated' | 'uncertain' | 'unchecked';
  confidence: number;
  title: string | null;
  reason: string;
  /** The documents these pages are in now. */
  from_documents: string[];
}

export interface RegroupPlan {
  created_at: string;
  pages_considered: number;
  /** Pages with too little text to place: left where they are. */
  pages_unreadable: number;
  /** Groups that would change something. A group the upload already has is not listed. */
  groups: PlanGroup[];
  unchanged_groups: number;
  model_calls: number;
  embeddings: boolean;
}

export const CLUSTER_THRESHOLD = 0.3;
export const MAX_GROUP = 8;
export const ATTACH_THRESHOLD = 0.18;
export const MAX_CALLS = 60;
/** A verdict at least this sure is taken as given; below it a coherent group is only `uncertain`, and a left-over page is not attached. */
const CONFIDENT = 0.6;
/** How much text of one page the model is shown, when the caller does not say. */
const PAGE_CHARS = 1400;
/** How much text of one page is embedded: the start of a page says what it is, and the embedder's own limit is not reached. */
const EMBED_CHARS = 2000;

export interface GroupOptions {
  threshold?: number;
  maxGroup?: number;
  maxCalls?: number;
  /** How much text of one page the model is shown. */
  pageChars?: number;
  /** Model calls in flight at once; the setting (`SPINE_LLM_CONCURRENCY`) when not given. */
  concurrency?: number;
  progress?: (done: number, total: number) => void;
}

interface Settled { pages: number[]; status: PlanGroup['status']; confidence: number; title: string | null; reason: string }

const label = (f: PageFeatures) => `P${f.number}`;

/** A failure that stops the analysis: an allowance used up (the day's, the plan's, fair use), which asking again would not change for hours. Not one call unanswered. */
const stopsTheAnalysis = (err: unknown): boolean => { const wait = modelWait(err); return !!wait && wait.reason !== 'unavailable'; };

/** The groups of pages the evidence and the model agree on. Pure but for the judge it is given. */
export async function groupPages(features: PageFeatures[], sim: number[][], judge: Judge, options: GroupOptions = {}): Promise<{ groups: Settled[]; calls: number }> {
  const maxGroup = options.maxGroup ?? MAX_GROUP;
  const pageChars = options.pageChars ?? PAGE_CHARS;
  let calls = 0;
  const budget = options.maxCalls ?? MAX_CALLS;

  const ask = async (indices: number[]): Promise<GroupingJudgement | null> => {
    if (calls >= budget) return null;
    calls++;
    const pages = indices.map(i => ({ id: label(features[i]), text: features[i].text.slice(0, pageChars) }));
    try {
      return await judge(pages);
    } catch (err) {
      // An allowance used up (the day's, the plan's): every other group would fail the same way until it comes back, so the analysis stops and the
      // job says why. Any other failure, a call the relay or the provider did not answer among them, is this group's alone: it stays unchecked and
      // the suggestion is still drawn from the pages' words, as it was before limits stopped it (check:sort draws one with no model judging).
      if (stopsTheAnalysis(err)) throw err;
      logger.warn('a group of pages could not be checked', { error: describeError(err) });
      return null;
    }
  };
  const byLabel = new Map(features.map((f, i) => [label(f), i]));
  const toIndices = (labels: string[]) => labels.map(l => byLabel.get(l)).filter((i): i is number => i !== undefined);

  const candidates = clusterPages(sim, options.threshold ?? CLUSTER_THRESHOLD, maxGroup);
  const multi = candidates.filter(c => c.length >= 2);
  let done = 0;
  const verdicts = await mapLimit(multi, options.concurrency ?? llmConcurrency(), async cluster => {
    const verdict = await ask(cluster);
    options.progress?.(++done, multi.length);
    return { cluster, verdict };
  });

  const settled: Settled[] = [];
  const alone = new Set<number>(candidates.filter(c => c.length === 1).map(c => c[0]));
  for (const { cluster, verdict } of verdicts) {
    if (!verdict) { settled.push({ pages: readingOrder(cluster, features), status: 'unchecked', confidence: 0, title: null, reason: '' }); continue; }
    if (verdict.coherent) {
      const order = toIndices(verdict.order);
      settled.push({
        pages: readingOrder(cluster, features, order),
        status: verdict.confidence >= CONFIDENT ? 'validated' : 'uncertain', confidence: verdict.confidence, title: verdict.title, reason: verdict.reason,
      });
      continue;
    }
    // The model divided them: its division replaces the clustering's. Each part with several pages is its own group.
    for (const part of verdict.groups.map(toIndices)) {
      // The verdict's reason says why the cluster was divided, not why this part holds together: shown under the part it would contradict it.
      if (part.length >= 2) settled.push({ pages: readingOrder(part, features, part), status: 'validated', confidence: verdict.confidence, title: null, reason: '' });
      else for (const i of part) alone.add(i);
    }
  }

  // A page left alone is offered to the group it resembles most, and the model says whether it belongs.
  for (const page of [...alone].sort((a, b) => a - b)) {
    const ranked = settled
      .map((g, at) => ({ at, mean: meanSimilarity(sim, page, g.pages) }))
      .filter(r => r.mean >= ATTACH_THRESHOLD && settled[r.at].pages.length < maxGroup && settled[r.at].status !== 'unchecked')
      .sort((a, b) => b.mean - a.mean);
    if (ranked.length === 0) continue;
    const target = settled[ranked[0].at];
    const verdict = await ask([...target.pages, page]);
    if (verdict?.coherent && verdict.confidence >= CONFIDENT) {
      const order = toIndices(verdict.order);
      target.pages = readingOrder([...target.pages, page], features, order);
      target.confidence = Math.min(target.confidence, verdict.confidence);
      alone.delete(page);
    }
  }
  return { groups: settled, calls };
}

export interface CurrentDocument { id: string; page_ids: string[] }

/**
 * The plan for an upload: the pages, the documents they are in, a judge and (optionally) their embeddings. Groups the upload
 * already has are counted and left out, so what is proposed is only what would change.
 */
export async function planRegrouping(
  pages: Array<{ id: string; page_number: number; raw_text: string | null; hidden?: boolean | number }>,
  documents: CurrentDocument[],
  judge: Judge,
  embeddings: ((texts: string[]) => Promise<Float32Array[]>) | null,
  options: GroupOptions = {},
): Promise<RegroupPlan> {
  const readable = pages.filter(p => !p.hidden && (p.raw_text ?? '').trim().length >= MIN_TEXT);
  const features = readable.map(featuresOf);
  const empty: RegroupPlan = { created_at: new Date().toISOString(), pages_considered: readable.length, pages_unreadable: pages.length - readable.length, groups: [], unchanged_groups: 0, model_calls: 0, embeddings: false };
  if (features.length < 2) return empty;

  let vectors: Float32Array[] | null = null;
  if (embeddings) {
    try {
      vectors = await embeddings(features.map(f => f.text.slice(0, EMBED_CHARS)));
    } catch (err) {
      // As for the judge: an allowance used up stops the analysis; an embedder that failed otherwise leaves the words to place the pages.
      if (stopsTheAnalysis(err)) throw err;
      logger.warn('the pages could not be embedded for regrouping; their words alone place them', { error: describeError(err) });
      vectors = null;
    }
  }
  const sim = similarityMatrix(features, { embeddings: vectors });
  const { groups, calls } = await groupPages(features, sim, judge, options);

  const docOf = new Map<string, string>();
  for (const d of documents) for (const id of d.page_ids) docOf.set(id, d.id);
  const readableIds = new Set(features.map(f => f.id));
  let unchanged = 0;
  const changed: PlanGroup[] = [];
  for (const g of groups) {
    const ids = g.pages.map(i => features[i].id);
    const from = [...new Set(ids.map(id => docOf.get(id)).filter((d): d is string => !!d))];
    // A group that is exactly the readable pages of one document is what the upload already has.
    const same = from.length === 1 && (() => {
      const doc = documents.find(d => d.id === from[0])!;
      const docReadable = doc.page_ids.filter(id => readableIds.has(id));
      return docReadable.length === ids.length && docReadable.every(id => ids.includes(id));
    })();
    if (same) { unchanged++; continue; }
    // A group that takes some pages of a document and leaves the rest undoes the page-to-page step's cut of pages that sat together in the
    // file. The model's word is not enough for that: pages of one laboratory read alike across visits, and the judge called three such letters'
    // pages one document at 100%. It stays a proposal, unticked, unless the pages themselves say they belong together.
    const breaksUp = from.some(id => documents.find(d => d.id === id)!.page_ids.some(p => readableIds.has(p) && !ids.includes(p)));
    const status = g.status === 'validated' && breaksUp && !printedTogether(g.pages.map(i => features[i])) ? 'uncertain' : g.status;
    changed.push({ page_ids: ids, page_numbers: g.pages.map(i => features[i].number), status, confidence: Math.round(g.confidence * 100) / 100, title: g.title, reason: g.reason, from_documents: from });
  }
  changed.sort((a, b) => Math.min(...a.page_numbers) - Math.min(...b.page_numbers));
  return { ...empty, groups: changed, unchanged_groups: unchanged, model_calls: calls, embeddings: vectors !== null };
}

/**
 * The pages say themselves that they are one document: one reference number (a report's, an admission's) printed on every one of them.
 * "Page k of n" is not enough: in the review's sixty pages every report of two pages printed "1/2" and "2/2", so the halves of two reports agree.
 */
function printedTogether(pages: PageFeatures[]): boolean {
  return [...pages[0].refs].some(r => pages.every(p => p.refs.has(r)));
}
