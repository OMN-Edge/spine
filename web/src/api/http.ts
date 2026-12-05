/** How the page asks the server and its cores: the request with its refusal (`ApiError`, asking for the password again where a step needs it), the verbs, a streamed reply, and the addresses (`path`). */
import { askForPassword } from '../reauth';
import { appFetch } from '../core/client';
import { jsonInit, responseError } from '../http';
import type { ChatStep, ChatStreamHandlers } from './types';

/** A refusal, with the machine-readable `code` when the server sent one. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * An address with every value put in it encoded, so an id, a name or a language can only ever be the one part it stands for, never another route or a
 * part of the query: path`/api/doctors/${id}`. A query built elsewhere (`URLSearchParams`) is added to it, not put in it.
 */
export const path = (parts: TemplateStringsArray, ...values: Array<string | number>): string =>
  parts.reduce((out, part, i) => out + part + (i < values.length ? encodeURIComponent(String(values[i])) : ''), '');

/** A refusal as an `ApiError`: the server's words, else the status's own, with its status and code. */
export const apiError = async (res: Response): Promise<ApiError> => {
  const err = await responseError(res, res.statusText);
  return new ApiError(err.message, err.status, err.code);
};

export async function req<T>(url: string, options?: RequestInit, retried = false): Promise<T> {
  const res = await appFetch(url, {
    // Only a request that sends JSON says so. Fastify refuses an empty body that claims to
    // be JSON, so a POST with no body (sign out, extract again, read the whole file again)
    // used to fail with a 400 whenever it came from the app.
    headers: options?.body !== undefined ? { 'Content-Type': 'application/json' } : {},
    ...options,
  });
  if (!res.ok) {
    const err = await apiError(res);
    // A sensitive action asks for the password again; once it is typed the same request goes through (S-33).
    if (res.status === 403 && err.code === 'reauth_required' && !retried && (await askForPassword())) {
      return req<T>(url, options, true);
    }
    throw err;
  }
  return res.json() as Promise<T>;
}

/**
 * A question whose reply comes as JSON lines (NDJSON): what the agent is looking up (`step`), the answer as it is written (`delta`),
 * `reset` when what was shown was a lead-in, then `done` with the reply or `error`. Nothing is trusted until `done`. Used by the
 * owner's chat and by a share recipient's.
 */
export async function readReplyStream<T>(url: string, body: unknown, handlers: ChatStreamHandlers, signal?: AbortSignal): Promise<T> {
  const res = await appFetch(url, { ...jsonInit('POST', body), signal });
  if (!res.ok || !res.body) throw await apiError(res);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let reply: T | null = null;
  const handle = (text: string) => {
    if (!text.trim()) return;
    const event = JSON.parse(text) as { type: string; text?: string; reply?: T; status?: number; error?: string; code?: string } & Partial<ChatStep>;
    if (event.type === 'step' && event.kind) handlers.step({ kind: event.kind, detail: event.detail });
    else if (event.type === 'delta' && event.text) handlers.delta(event.text);
    else if (event.type === 'reset') handlers.reset();
    else if (event.type === 'done' && event.reply) reply = event.reply;
    else if (event.type === 'error') throw new ApiError(event.error ?? 'could not answer', event.status ?? 502, event.code);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: !done });
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) { handle(buffer.slice(0, at)); buffer = buffer.slice(at + 1); }
    if (done) break;
  }
  handle(buffer);
  if (!reply) throw new ApiError('could not answer', 502);
  return reply;
}

export const post = <T>(url: string, body: unknown) =>
  req<T>(url, { method: 'POST', body: JSON.stringify(body) });

export const put = <T>(url: string, body: unknown) =>
  req<T>(url, { method: 'PUT', body: JSON.stringify(body) });

export const patch = <T>(url: string, body: unknown) =>
  req<T>(url, { method: 'PATCH', body: JSON.stringify(body) });

export const del = <T>(url: string) =>
  req<T>(url, { method: 'DELETE' });

export const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('stopped', 'AbortError')); }, { once: true });
});
