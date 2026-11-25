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

/**
 * The cap a call runs with: the task's, or the smaller one the device asked for (`configurable.maxTokens`, protocol.ts). A device can lower
 * what a call may cost and never raise it.
 */
export function capOf(options: unknown, taskCap: number): number {
  const asked = (options as { configurable?: { maxTokens?: unknown } } | undefined)?.configurable?.maxTokens;
  return typeof asked === 'number' && Number.isFinite(asked) && asked >= 1 ? Math.min(Math.floor(asked), taskCap) : taskCap;
}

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
 * (a reply cut off at its token cap, say) is thrown as the parse failure it is, carrying why it ended and how long its longest piece of text is
 * (`longestText`), so the relay can say `incomplete` and the device can tell what kind.
 */
export function takeStructured(result: unknown, sink?: UsageSink): unknown {
  const { raw, parsed } = (result ?? {}) as { raw?: unknown; parsed?: unknown };
  const usage = usageOf(raw);
  if (usage) sink?.(usage);
  if (parsed === null || parsed === undefined) {
    throw Object.assign(new OutputParserException('the model answered, but not in a form that could be read'), { finish: usage?.finish ?? null, longest: longestText(raw) });
  }
  return parsed;
}

/**
 * How many characters the longest piece of text in an unread answer has: the longest string of the JSON it was writing, an unclosed last one
 * included, with an escape counted as the one character it stands for. An answer that ran away is one string repeated to the cap (tens of times
 * the document it was read from); one that was only long has no string longer than what the document says. Only the number leaves this function.
 * The answer is where the provider's library put it: text (Gemini, written as JSON), or a tool call's arguments (Claude), parsed or not.
 */
export function longestText(raw: unknown): number {
  const m = (raw ?? {}) as { content?: unknown; tool_calls?: unknown; invalid_tool_calls?: unknown };
  let longest = 0;
  const take = (n: number) => { if (n > longest) longest = n; };
  const written = (text: unknown) => { if (typeof text === 'string') take(longestJsonString(text)); };
  written(m.content);
  if (Array.isArray(m.content)) {
    for (const part of m.content as Array<Record<string, unknown>>) {
      written(part?.text);
      if (typeof part?.input === 'string') written(part.input); else take(longestValue(part?.input));
    }
  }
  for (const call of Array.isArray(m.tool_calls) ? (m.tool_calls as Array<{ args?: unknown }>) : []) take(longestValue(call?.args));
  for (const call of Array.isArray(m.invalid_tool_calls) ? (m.invalid_tool_calls as Array<{ args?: unknown }>) : []) written(call?.args);
  return longest;
}

/** The longest string in JSON text that may end anywhere. One pass over the characters, since the text can be hundreds of thousands long. */
function longestJsonString(text: string): number {
  let longest = 0;
  let length = -1; // -1: outside a string
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (length < 0) { if (c === 34) length = 0; continue; }
    if (c === 34) { if (length > longest) longest = length; length = -1; continue; }
    if (c === 92) i += text.charCodeAt(i + 1) === 117 ? 5 : 1; // an escape is one character: \n, or \u and four digits
    length++;
  }
  return Math.max(longest, length);
}

/** The longest string among a parsed value's own (an object's keys are not text the model was asked for). */
function longestValue(value: unknown, depth = 0): number {
  if (typeof value === 'string') return value.length;
  if (!value || typeof value !== 'object' || depth > 32) return 0;
  let longest = 0;
  for (const inner of Array.isArray(value) ? value : Object.values(value)) longest = Math.max(longest, longestValue(inner, depth + 1));
  return longest;
}
