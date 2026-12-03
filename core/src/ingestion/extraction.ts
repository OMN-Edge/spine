import { getChatLlm } from '../llm/index.js';
import type { ExtractionResult } from '../types.js';
import type { CallMeta } from '../llm/types.js';

/**
 * Structured metadata for one logical document.
 *
 * The prompt, the model and the response validation live behind the LLM interface
 * (`src/llm/`); this is the ingestion pipeline's name for that call.
 */
export async function extractFields(documentText: string, knownTests: string[] = [], model?: string, knownTags: string[] = [], ownerNotes: string | null = null, pages?: number, reads?: CallMeta['reads'], room?: 'whole'): Promise<ExtractionResult> {
  return getChatLlm(model).extractFields(documentText, knownTests, knownTags, ownerNotes, pages, reads, room);
}

/** One summary of a document read in parts, from the parts' summaries. Null when the answer could not be used. */
export async function summariseParts(summaries: string[], model?: string): Promise<string | null> {
  return getChatLlm(model).summariseParts(summaries);
}
