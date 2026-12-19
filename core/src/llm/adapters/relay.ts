import { RunnableLambda } from '@langchain/core/runnables';
import { OutputParserException } from '@langchain/core/output_parsers';
import { BaseChatModel, type BaseChatModelCallOptions } from '@langchain/core/language_models/chat_models';
import type { BaseLanguageModelInput } from '@langchain/core/language_models/base';
import { AIMessageChunk, HumanMessage, coerceMessageLikeToMessage, mapChatMessagesToStoredMessages, mapStoredMessagesToChatMessages, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { convertToOpenAITool } from '@langchain/core/utils/function_calling';
import type { StreamLine } from '../../relay/protocol.js';
import { isProseTask, type TaskClients, type TaskSpecs } from '../tasks.js';
import { LlmBlockedError, LlmConfigError, type CallMeta, type ChatLlmConfig } from '../types.js';
import { ModelUnreachableError } from '../availability.js';

/**
 * The model reached through a relay (docs/relay.md): this side only says which task and sends the messages; the relay holds the
 * provider's credential and its adapter (Vertex, Anthropic, ...) and does everything provider-specific. What this file knows of a provider
 * is nothing, so adding one never touches it. It is how a device calls a model: a browser cannot hold Spine's credential.
 *
 * `endpoint` is the relay's host. A pass in place of a credential comes from `useRelayHooks`, set by the device.
 */
export interface RelayHooks { tokenProvider?: () => Promise<string>; fetchImpl?: typeof fetch; /** Tests set it short. */ silentMs?: number }
let hooks: RelayHooks = {};
export function useRelayHooks(next: RelayHooks): void { hooks = next; }

/** An error the relay answered with, said in the interface's terms. */
async function refusal(res: Response): Promise<Error> {
  const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string; finish?: string; longest?: unknown };
  if (body.code === 'blocked') return new LlmBlockedError(body.error ?? 'the model refused');
  if (body.code === 'incomplete') return unread(body.error ?? 'the model answered, but not in a form that could be read', body);
  return Object.assign(new Error(`the model service answered ${res.status}${body.error ? `: ${body.error}` : ''}`), { status: res.status, code: body.code });
}

/** An answer that could not be read, with why it ended and how long its longest piece of text was, as the relay says them (`protocol.ts`). */
const unread = (message: string, body: { finish?: string; longest?: unknown }): Error =>
  Object.assign(new OutputParserException(message), { finish: body.finish ?? null, longest: typeof body.longest === 'number' ? body.longest : null });

/**
 * The body of an answer. A call the relay kept alive (`holdOpen` there: a long one, answered 200 at once so Safari does not drop it) carries
 * its failure in the body, with the status it would have had, so it is thrown as a refusal would be; a connection lost while the body was
 * still coming is the service not answering, as a failed fetch is.
 */
async function answerOf<T>(res: Response, signal?: AbortSignal): Promise<T> {
  // Read as the streamed answers are (`chunksOf`): the relay sends a space every few seconds while it holds such a call, so a minute with nothing is a
  // connection lost, not a slow model. Waiting on the whole body at once left a call dropped without a reset (a phone's network) waiting for ever,
  // and the uploads behind it with it.
  let text = '';
  const decoder = new TextDecoder();
  for await (const part of chunksOf(res.body, signal)) text += decoder.decode(part, { stream: true });
  text += decoder.decode();
  const body = (() => {
    try { return JSON.parse(text) as unknown; } catch (err) {
      if (signal?.aborted || err instanceof SyntaxError) throw err;
      throw new ModelUnreachableError(err);
    }
  })() as T & { error?: string; code?: string; status?: number; finish?: string; longest?: unknown };
  if (body && typeof body.error === 'string' && typeof body.status === 'number') {
    if (body.code === 'blocked') throw new LlmBlockedError(body.error);
    // The model answered, but not in a form that could be read: the same parse failure the device has always handled (asked once more, then degraded), not a service to wait for.
    if (body.code === 'incomplete') throw unread(body.error, body);
    throw Object.assign(new Error(`the model service answered ${body.status}: ${body.error}`), { status: body.status, code: body.code });
  }
  return body;
}

export type { CallMeta };

/**
 * The pages a call reads, as the relay takes them: the upload's key and the page numbers as ranges ("1-3,5"), so the plan charges a page once for an upload
 * however many times it is read (`relay/relay.ts: readsOf`). Nothing of what is on the pages; none when there are too many to name.
 */
export function readsHeader(reads: CallMeta['reads']): string | null {
  if (!reads || reads.pages.length === 0) return null;
  const pages = [...new Set(reads.pages.filter(n => Number.isInteger(n) && n >= 1 && n <= 9999))].sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < pages.length; ) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j]! + 1) j++;
    ranges.push(j > i ? `${pages[i]}-${pages[j]}` : String(pages[i]));
    i = j + 1;
  }
  const value = `${reads.upload}:${ranges.join(',')}`;
  return /^[A-Za-z0-9_.-]{8,80}:/.test(value) && ranges.length <= 201 && value.length <= 1000 ? value : null;
}

export async function postToRelay(endpoint: string, path: string, body: unknown, signal?: AbortSignal, meta: CallMeta = {}): Promise<Response> {
  const token = await hooks.tokenProvider?.();
  if (!token) throw new LlmConfigError('this device has no pass for the model service');
  const reads = readsHeader(meta.reads);
  const res = await (hooks.fetchImpl ?? fetch)(`https://${endpoint}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(meta.work ? { 'x-spine-work': meta.work } : {}), ...(meta.pages ? { 'x-spine-pages': String(Math.max(1, Math.min(1000, Math.round(meta.pages)))) } : {}), ...(reads ? { 'x-spine-reads': reads } : {}), ...(meta.receipt ? { 'x-spine-salt': meta.receipt.salt } : {}) },
    body: JSON.stringify(body),
    signal,
  }).catch((err: unknown) => {
    // Stopped by the caller: that is not the service being down.
    if (signal?.aborted) throw err;
    throw new ModelUnreachableError(err);
  });
  if (!res.ok) throw await refusal(res);
  return res;
}

function messagesOf(input: BaseLanguageModelInput): BaseMessage[] {
  if (typeof input === 'string') return [new HumanMessage(input)];
  if (Array.isArray(input)) return input.map(coerceMessageLikeToMessage);
  return (input as { toChatMessages(): BaseMessage[] }).toChatMessages();
}

type AgentOptions = BaseChatModelCallOptions & { tools?: unknown[] };

/**
 * The pieces of a streamed body, read with its reader. Not `for await` over the body itself: Safari's streams cannot be iterated that way
 * (Chrome's and Node's can), and on an iPhone every streamed call failed at once, which sent the owner's chat to its fallback and left a
 * share's recipient with no answer.
 */
/** The relay sends an empty line every few seconds while the model thinks, so a minute with nothing at all is a lost connection and not a slow answer. */
export const SILENT_MS = 60_000;
async function heard<T>(work: Promise<T>, silentMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, lost) => { timer = setTimeout(() => lost(new ModelUnreachableError(new Error('nothing was heard from the model service'))), silentMs); })]);
  } finally { clearTimeout(timer); }
}

/**
 * A call to the relay answered with one JSON body (the embeddings): its headers and then its body each within the silence a model call is held to, so a
 * connection lost before or during the answer is the service not answering rather than a wait for ever.
 */
export async function askRelay<T>(endpoint: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return answerOf<T>(await heard(postToRelay(endpoint, path, body, signal), hooks.silentMs ?? SILENT_MS), signal);
}

async function* chunksOf(body: ReadableStream<Uint8Array> | null, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  if (!body) return;
  const reader = body.getReader();
  try {
    for (;;) {
      // A connection lost while the answer was coming is the service not answering, as a failed fetch is.
      const { done, value } = await heard(reader.read(), hooks.silentMs ?? SILENT_MS).catch((err: unknown) => {
        if (err instanceof ModelUnreachableError) void reader.cancel().catch(() => undefined);
        throw signal?.aborted || err instanceof ModelUnreachableError ? err : new ModelUnreachableError(err);
      });
      if (done) return;
      if (value) yield value;
    }
  } finally {
    try { reader.releaseLock(); } catch { /* a read that never ended still holds it */ }
  }
}

/** The chat model the agent graph binds tools to; each call is one request to the relay, and the model that answers is the relay's. */
class RelayAgent extends BaseChatModel<AgentOptions> {
  constructor(private readonly where: { endpoint: string; model: string; task?: string }, private readonly work?: string) { super({}); }
  _llmType() { return 'spine-relay'; }
  /** The same model for the calls of one chat question, which carry the question's id. */
  forWork(work: string) { return new RelayAgent(this.where, work); }
  bindTools(tools: unknown[]) { return this.withConfig({ tools: tools.map(t => convertToOpenAITool(t as never)) } as never); }

  private request(messages: BaseMessage[], options: AgentOptions, stream: boolean) {
    return postToRelay(this.where.endpoint, `/v1/task/${this.where.task ?? 'agent'}`, {
      model: this.where.model, messages: mapChatMessagesToStoredMessages(messages), tools: options.tools, stream,
    }, options.signal, { work: this.work });
  }

  async _generate(messages: BaseMessage[], options: this['ParsedCallOptions']): Promise<ChatResult> {
    // The relay answers such a call, or starts its answer, within its keep-alive (`holdOpen`): silence past a minute is a lost connection.
    const { message } = await answerOf<{ message: Parameters<typeof mapStoredMessagesToChatMessages>[0][number] }>(await heard(this.request(messages, options, false), hooks.silentMs ?? SILENT_MS), options.signal);
    const [ai] = mapStoredMessagesToChatMessages([message]);
    return { generations: [{ text: typeof ai.content === 'string' ? ai.content : '', message: ai }] };
  }

  async *_streamResponseChunks(messages: BaseMessage[], options: this['ParsedCallOptions']): AsyncGenerator<ChatGenerationChunk> {
    const res = await heard(this.request(messages, options, true), hooks.silentMs ?? SILENT_MS);
    const decoder = new TextDecoder();
    let pending = '';
    for await (const part of chunksOf(res.body, options.signal)) {
      pending += decoder.decode(part, { stream: true });
      let at: number;
      while ((at = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, at).trim();
        pending = pending.slice(at + 1);
        if (!line) continue;
        const { chunk, error, code } = JSON.parse(line) as StreamLine;
        if (error) throw code === 'blocked' ? new LlmBlockedError(error) : new Error(error);
        if (!chunk) continue;
        const message = new AIMessageChunk({
          content: chunk.content as never, tool_call_chunks: chunk.tool_call_chunks as never, additional_kwargs: chunk.additional_kwargs,
          response_metadata: chunk.response_metadata, usage_metadata: chunk.usage_metadata as never, id: chunk.id,
        });
        yield new ChatGenerationChunk({ text: typeof chunk.content === 'string' ? chunk.content : '', message });
      }
    }
  }
}

export function createRelayChat(config: ChatLlmConfig, tasks: TaskSpecs): TaskClients {
  const endpoint = config.endpoint;
  if (!endpoint) throw new LlmConfigError('SPINE_LLM_PROVIDER=relay requires SPINE_LLM_ENDPOINT: the relay\'s host');
  const clients = {} as TaskClients;
  for (const task of Object.values(tasks)) {
    if (isProseTask(task.name)) { clients[task.name] = new RelayAgent({ endpoint, model: config.model, task: task.name }); continue; }
    // The relay's adapter bound the schema and the token cap; the answer comes back parsed. A call that needs less than the cap says so (`max_tokens`).
    clients[task.name] = RunnableLambda.from(async (input: BaseLanguageModelInput, options?: { signal?: AbortSignal; configurable?: CallMeta }) => {
      const maxTokens = options?.configurable?.maxTokens;
      const res = await heard(postToRelay(endpoint, `/v1/task/${task.name}`, { model: config.model, messages: mapChatMessagesToStoredMessages(messagesOf(input)), ...(maxTokens ? { max_tokens: Math.max(256, Math.floor(maxTokens)) } : {}) }, options?.signal, options?.configurable), hooks.silentMs ?? SILENT_MS);
      const { result, receipt } = await answerOf<{ result: unknown; receipt?: unknown }>(res, options?.signal);
      if (receipt !== undefined) options?.configurable?.receipt?.take(receipt, result);
      return result;
    });
  }
  return clients;
}
