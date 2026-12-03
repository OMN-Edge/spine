import { z } from 'zod';

/**
 * What a device and the relay say to each other. Neutral on purpose: it names a task and carries messages, and the relay turns it into
 * whatever the provider behind it speaks (`llm/adapters/`), so a new provider is an adapter and not a change here or on the device.
 *
 * - `POST /v1/task/<task>`: a task from `llm/tasks.ts`. Messages are LangChain's stored form. A task with a schema answers
 *   `{ result }` (already parsed against the schema the relay's adapter bound); the agent, which is the chat model itself, takes the tools
 *   it may call and answers `{ message }`, or, when `stream` is set, one JSON line a piece (`StreamLine`).
 * - `POST /v1/embed`: texts in, one vector each out.
 * Errors are `{ error, code? }` with a status; `code: 'blocked'` means the model refused these words, `code: 'rejected'` (502) that the
 *   provider turned the request down (a 4xx of its own), `code: 'incomplete'` (502) that it answered but not in a form that could be read (a reply cut
 *   off at its token cap, say: the device reads it as the parse failure it is, asks once more and then degrades), and `code: 'unavailable'` (503) that it did
 *   not answer, or answered that it could not. A device tries the last again later and not the others (`llm/availability.ts`).
 * - `max_tokens`: the most the answer may take, when the device knows this call needs less than the task's cap (a short document's reading,
 *   `llm/answer-room.ts`). The relay takes the smaller of it and its own cap: a device can lower what a call may cost, never raise it.
 * - An `incomplete` answer carries `finish` (why the model stopped) and `longest`: how many characters the longest piece of text in the unread
 *   answer has. A number, measured in memory and kept nowhere; from it the device tells an answer that ran away (one string repeated to the cap)
 *   from one that was only long.
 * - A translation (`translation`, `titles`) sent with `x-spine-salt` is answered `{ result, receipt }` by a relay that has a key: the receipt is the
 *   relay's signature over the request and the result (`receipt.ts`, SECURITY.md M-56), so the translation can be kept and checked by whoever uses it.
 * - `x-spine-work`, `x-spine-pages` and `x-spine-reads` (`<upload key>:<pages as ranges>`) tell the plan's counts what a call belongs to; none says what is in it.
 */
export const TASK_PATH = /^\/v1\/task\/([A-Za-z]+)$/;
export const EMBED_PATH = '/v1/embed';

/** A piece of a message that carries its own content: what Spine sends (text, a picture as a data URL) and what a model's earlier turn is sent back as. */
const INLINE_BLOCKS: ReadonlySet<unknown> = new Set(['text', 'image_url', 'reasoning', 'thinking', 'redacted_thinking', 'tool_use', 'input_json_delta']);

/**
 * Whether a piece of a message is all in the request. One that names a file by its address (`gs://`, https) would be fetched by the provider with the
 * relay's standing there, so it is refused (SECURITY.md S-126).
 */
function inline(block: Record<string, unknown>): boolean {
  if (!INLINE_BLOCKS.has(block.type) || 'source_type' in block) return false;
  if (block.type !== 'image_url') return true;
  const url = typeof block.image_url === 'string' ? block.image_url : (block.image_url as { url?: unknown } | null | undefined)?.url;
  return typeof url === 'string' && url.startsWith('data:image/');
}

const stored = z.object({
  type: z.enum(['human', 'ai', 'system', 'tool']),
  data: z.object({ content: z.union([z.string(), z.array(z.record(z.string(), z.unknown()).refine(inline, 'a message carries its own content'))]) }).passthrough(),
});

/** A function the device runs itself. A tool the provider runs (a web search, code) is none, and is refused: its price is not in the tokens and its words go elsewhere (S-126). */
const toolDeclaration = z.object({
  type: z.literal('function'),
  function: z.object({ name: z.string().min(1).max(64), description: z.string().optional(), parameters: z.record(z.string(), z.unknown()).optional() }),
});

export const taskRequest = z.object({
  model: z.string().max(200).optional(),
  messages: z.array(stored).min(1).max(500),
  // Declarations only: the relay never runs a tool, it hands them to the model, which may ask the device to.
  tools: z.array(toolDeclaration).max(64).optional(),
  stream: z.boolean().optional(),
  // The most tokens the answer may take, when the device asks for less than the task's cap. Never more: the relay takes the smaller.
  max_tokens: z.number().int().min(256).max(1_000_000).optional(),
});
export type TaskRequest = z.infer<typeof taskRequest>;

export const embedRequest = z.object({
  texts: z.array(z.string().max(100_000)).min(1).max(64),
  kind: z.enum(['document', 'query']),
});
export type EmbedRequest = z.infer<typeof embedRequest>;

/** One piece of a streamed reply, as an `AIMessageChunk` is made again from it. */
export interface StreamLine {
  chunk?: {
    content: unknown;
    tool_call_chunks?: unknown[];
    additional_kwargs?: Record<string, unknown>;
    response_metadata?: Record<string, unknown>;
    usage_metadata?: unknown;
    id?: string;
  };
  error?: string;
  code?: string;
}
