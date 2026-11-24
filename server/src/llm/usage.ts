import { OutputParserException } from '@langchain/core/output_parsers';

/**
 * What a provider says a call used: the tokens it counted going in (a page image included) and coming out (what the model thought included),
 * and why the answer ended. The adapters read it from the answer and hand it to the relay through the call's `configurable.onUsage`, so the relay
 * prices what was measured instead of guessing from the size of the request (`plans/cost.ts`). It holds numbers, never a word of what was sent.
 */
export interface ModelUsage { inputTokens: number; outputTokens: number; finish?: string }
export type UsageSink = (usage: ModelUsage) => void;

/** The sink a call was given, if the caller wants the usage. */
export const sinkOf = (options: unknown): UsageSink | undefined => (options as { configurable?: { onUsage?: UsageSink } } | undefined)?.configurable?.onUsage;

/** Usage from a LangChain message: `usage_metadata` (Gemini counts thinking in the output) and the reason the answer ended, from either provider. */
export function usageOf(message: unknown): ModelUsage | null {
  const m = message as { usage_metadata?: { input_tokens?: unknown; output_tokens?: unknown }; response_metadata?: Record<string, unknown> } | null | undefined;
  const u = m?.usage_metadata;
  if (!u || typeof u.input_tokens !== 'number' || typeof u.output_tokens !== 'number') return null;
  const meta = m?.response_metadata ?? {};
  const finish = [meta.finishReason, meta.finish_reason, meta.stop_reason].find((v): v is string => typeof v === 'string');
  return { inputTokens: u.input_tokens, outputTokens: u.output_tokens, ...(finish ? { finish } : {}) };
}

/**
 * The answer of a client bound to its schema with `includeRaw`: `{ raw, parsed }`. The usage goes to the sink, and an answer that did not parse
 * (a reply cut off at its token cap, say) is thrown as the parse failure it is, carrying why it ended, so the relay can say `incomplete`.
 */
export function takeStructured(result: unknown, sink?: UsageSink): unknown {
  const { raw, parsed } = (result ?? {}) as { raw?: unknown; parsed?: unknown };
  const usage = usageOf(raw);
  if (usage) sink?.(usage);
  if (parsed === null || parsed === undefined) {
    throw Object.assign(new OutputParserException('the model answered, but not in a form that could be read'), { finish: usage?.finish ?? null });
  }
  return parsed;
}
