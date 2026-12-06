import type { RelatedSignal } from '../store/types.js';

/**
 * The arithmetic of "how alike": a cosine, how much what two documents share counts, and merging ranked lists. Pure; written once for the
 * related documents (`index.ts`), the links (`linking/`), the chat's retrieval and regrouping's pages.
 */

/** Cosine of two unit vectors (or any vectors of one length). */
export function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/**
 * What a shared tag and a shared provider add to two documents' relatedness. A test or a doctor in common counts the same for every caller;
 * these differ: the related documents (`RELATED_WEIGHTS`) give a tag 0.3 and a provider 0.3, the links' candidates (`LINK_WEIGHTS`) a tag 0.2 and
 * a provider nothing. Which is right is the owner's to say; each keeps what it had.
 */
export interface RelatednessWeights { tag: number; provider: number }
export const RELATED_WEIGHTS: RelatednessWeights = { tag: 0.3, provider: 0.3 };
export const LINK_WEIGHTS: RelatednessWeights = { tag: 0.2, provider: 0 };

/** Shared tests count one each, up to three; doctors 0.8 each, up to two; tags up to three. */
const TESTS_MAX = 3;
const DOCTOR_WEIGHT = 0.8;
const DOCTORS_MAX = 2;
const TAGS_MAX = 3;

const testPoints = (s: RelatedSignal): number => Math.min(s.shared_tests.length, TESTS_MAX);
const doctorPoints = (s: RelatedSignal): number => Math.min(s.shared_doctors.length, DOCTORS_MAX) * DOCTOR_WEIGHT;
const tagPoints = (s: RelatedSignal, w: RelatednessWeights): number => Math.min(s.shared_tags.length, TAGS_MAX) * w.tag;
const providerPoints = (s: RelatedSignal, w: RelatednessWeights): number => (s.same_provider ? w.provider : 0);

/** How related two documents are by what the data says they share (no meaning). */
export function relatednessScore(s: RelatedSignal, w: RelatednessWeights): number {
  return testPoints(s) + doctorPoints(s) + tagPoints(s, w) + providerPoints(s, w);
}

/** What a likeness in meaning adds: nothing at a cosine of 0.5, three points at 1. */
const MEANING_FLOOR = 0.5;
const MEANING_WEIGHT = 6;
export const meaningPoints = (cosine: number): number => (cosine - MEANING_FLOOR) * MEANING_WEIGHT;

/** The constant of reciprocal rank fusion: the usual 60, so the first few ranks of a list count about alike. */
const RRF_K = 60;

/**
 * Reciprocal rank fusion: each list adds `1 / (k + rank)` to every id it holds, so an id several lists find rises and one only one list finds
 * still appears. The scores by id, in the order the ids were first met.
 */
export function fuseByRank(lists: ReadonlyArray<readonly string[]>, k: number = RRF_K): Map<string, number> {
  const fused = new Map<string, number>();
  for (const list of lists) list.forEach((id, rank) => fused.set(id, (fused.get(id) ?? 0) + 1 / (k + rank)));
  return fused;
}
