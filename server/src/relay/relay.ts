import type { IncomingMessage, ServerResponse } from 'node:http';
import type { UsageRepository } from 'spine-core/store/types.js';
import { OutputParserException } from '@langchain/core/output_parsers';
import { mapChatMessagesToStoredMessages, mapStoredMessagesToChatMessages, type AIMessage, type BaseMessage } from '@langchain/core/messages';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { isProseTask, LLM_TASKS, type LlmTask, type TaskClients } from 'spine-core/llm/tasks.js';
import { LlmBlockedError } from 'spine-core/llm/types.js';
import type { Embedder } from 'spine-core/embedding/types.js';
import { EMBED_PATH, TASK_PATH, embedRequest, taskRequest, type StreamLine } from 'spine-core/relay/protocol.js';
import { RECEIPT_TASKS, SALT, receiptMessage, requestOf, saltedDigest, type Receipt } from 'spine-core/relay/receipt.js';
import type { ReceiptSigner } from './receipt-key.js';
import type { RelayGate } from '../plans/gate.js';
import type { RelayTask } from 'spine-core/billing/plans.js';
import { CHECK_PATH, OPERATOR_PASS, verifyToken } from './token.js';
import { usageOf, type ModelUsage } from '../llm/usage.js';

/**
 * The relay: the one thing between a device and the model provider (docs/relay.md, SECURITY.md M-35). A device cannot hold Spine's
 * credential, so it sends the task here with a pass from the Spine server, and the relay runs it through the same provider adapters the
 * server uses (`llm/adapters/`, picked by `SPINE_LLM_PROVIDER`), which hold the credential. Which provider that is, is the relay's
 * configuration: the device speaks the neutral protocol in `protocol.ts` and never knows.
 *
 * What it keeps to: it **stores nothing and logs no content**. A request is read, answered and forgotten; the only things written down are
 * the task, the model, the status (and the provider's, when it failed), the sizes and the time. It runs only the tasks Spine has (`LLM_TASKS`) on the models it was configured
 * with, and a tool the device names is a declaration handed to the model, never something the relay runs. It does see what passes through
 * it, in plaintext: it ends the TLS connection. That is why the words are "does not store or log", not "cannot see".
 */
export interface RelayConfig {
  secret: string;
  /** The address the app is served from, which the browser needs to be told it may call this service. */
  allowedOrigin: string;
  /** How long a call runs before the connection is kept alive with a space now and then (`holdOpen`); tests set it short. */
  keepAliveMs?: number;
  /** Calls a user may make a day. */
  dailyCalls: number;
  /** Calls one share may make a day (a recipient's translations and questions): its pass is for `share:<id>`, counted apart from any account. */
  dailySharedCalls: number;
  /**
   * The demo (SECURITY.md M-39): its passes are for `demo:<address>`, an address kept as a keyed hash. Calls one address may make a day,
   * and calls all of them together may make a day, the bound on what visitors with no account cost the operator. 0 allows none.
   */
  dailyDemoCalls: number;
  dailyDemoTotalCalls: number;
  /** Where the day's calls are counted: the `usage` repository of the store the relay is configured with (`getAccountsStore()`). */
  usage: UsageRepository;
  /** Plans (`plans/gate.ts`): whether an account's plan includes a task and has allowance left, and what a call cost. Absent: no plans, only the daily counts. */
  gate?: RelayGate;
  maxBodyBytes: number;
  /** The largest request a share's pass may send (default 512 KiB): a recipient's question or translation is small, and a count of calls is no bound on cost while their size is free (SECURITY.md S-49). */
  maxShareBodyBytes?: number;
  /** The most a list's translation (`titles`) may send; `TITLES_BYTES` when not given. */
  maxTitlesBodyBytes?: number;
  /** The most calls one pass may have running at once in this process; `IN_FLIGHT` when not given (SECURITY.md S-73). */
  maxInFlight?: number;
  /** The longest a provider may take over one call, its caller gone or not; `LONGEST_MS` when not given (S-122). */
  longestMs?: number;
  /** The clients for a model id (the default when undefined), or null when that model is not offered. */
  clients: (model: string | undefined) => TaskClients | null;
  embedder: () => Embedder;
  /**
   * What the relay answers the operator's page (`POST /v1/check`, the pass of `OPERATOR_PASS` only): with a provider and a model, whether that provider is configured and answers for it;
   * with `prices`, what its model reads of an excerpt of a price page (`price-reader.ts`); with nothing, what the relay runs now. Absent: the route says it is not there.
   */
  operator?: (input: Record<string, unknown> | null) => Promise<Record<string, unknown>>;
  /** The model a call is made with, given the one the device named (null: none): the one chosen on the admin page stands for the environment's default. Its price is the call's price. */
  modelUsed?: (named: string | null) => string | null;
  /** The key the receipts of translations are signed with (SECURITY.md M-56); without it a translation is answered with no receipt, as before. */
  receipts?: ReceiptSigner;
  log?: (line: Record<string, unknown>) => void;
  now?: () => number;
}

/** The count of every demo call together: no pass is ever for it, since an address's hash never has the `*`. */
const DEMO_TOTAL = 'demo:*';

/** What a demo visitor's browser asks for: reading the files it uploads, and nothing else (SECURITY.md M-39, S-49). */
const DEMO_TASKS: ReadonlySet<RelayTask> = new Set<RelayTask>(['continuation', 'extraction', 'page', 'pageThinking', 'stamps', 'grouping', 'summary']);

/** What a recipient's browser asks the relay for: translations, questions (the agent and the plain answer) and the search's embeddings. */
/** The most a `titles` call may send: the translation prompt with a title and a summary, or a batch of a list's names, with room to spare. */
export const TITLES_BYTES = 24 * 1024;
/** Calls one pass may have running at once in a process (S-73): above the sixteen a device runs at most. */
export const IN_FLIGHT = 24;
/** How long one call may run: longer than any answer takes, so that a provider that never ends does not hold a place for ever (S-122). */
export const LONGEST_MS = 10 * 60_000;
const SHARE_TASKS: ReadonlySet<RelayTask> = new Set<RelayTask>(['translation', 'chat', 'agent', 'embed']);

export function createRelay(config: RelayConfig) {
  const now = config.now ?? Date.now;
  const log = config.log ?? (() => undefined);

  const reply = (res: ServerResponse, status: number, error: string, code?: string, extra: Record<string, unknown> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(code ? { error, code, ...extra } : { error }));
  };

  /** Counts a call against the user's day; false if there is none left. A demo call counts against its address and against every demo's. */
  const spend = async (subject: string): Promise<boolean> => {
    const day = new Date(now()).toISOString().slice(0, 10);
    if (subject.startsWith('demo:')) {
      if ((await config.usage.spend(subject, day, config.dailyDemoCalls)) === null) return false;
      return (await config.usage.spend(DEMO_TOTAL, day, config.dailyDemoTotalCalls)) !== null;
    }
    return (await config.usage.spend(subject, day, subject.startsWith('share:') ? config.dailySharedCalls : config.dailyCalls)) !== null;
  };

  const bodyLimit = (subject: string): number => (subject.startsWith('share:') ? Math.min(config.maxShareBodyBytes ?? 512 * 1024, config.maxBodyBytes) : config.maxBodyBytes);

  async function body(req: IncomingMessage, limit: number): Promise<Buffer | null> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > limit) return null;
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  }

  /**
   * The words for a failure, never the provider's own message, which may quote what was sent. Whether asking again could help is said
   * in the code (protocol.ts): the provider turned the request itself down (a 4xx of its own: `rejected`), or it did not answer or was
   * busy (`unavailable`), which a device tries again later. The provider's status goes in the log, so an operator can tell them apart.
   */
  const failure = (err: unknown): { status: number; error: string; code: string; provider_status: number | null; finish?: string | null; longest?: number } => {
    if (err instanceof LlmBlockedError) return { status: 422, error: 'the model refused these words', code: 'blocked', provider_status: null };
    // The model answered, but not in a form that could be read (a reply cut off at its token cap, say): asking the same again gives the same, so a device does not wait it out.
    if (err instanceof OutputParserException) return { status: 502, error: 'the model answered, but not in a form that could be read', code: 'incomplete', provider_status: null, finish: (err as { finish?: string | null }).finish ?? null, ...lengthOf(err) };
    const provider = providerStatus(err);
    if (provider !== null && provider >= 400 && provider < 500 && provider !== 408 && provider !== 429) {
      return { status: 502, error: 'the model provider turned the request down', code: 'rejected', provider_status: provider };
    }
    return { status: 503, error: 'the model provider could not answer', code: 'unavailable', provider_status: provider };
  };
  /** A call the device gave up on (the page closed, a reload) is logged as such, not as the provider failing: nginx's 499. */
  const CLOSED = 499;

  /**
   * Keeps a long call's connection alive. Safari (on a Mac and on an iPhone) drops a request that has received nothing for about a minute
   * ("The network connection was lost"), and reading a document can take longer: the model answered, the device never heard it, and asked
   * (and paid) again. So a call still running after a while is answered 200 at once and sent a space now and then, which JSON allows before
   * the value; the answer, or the failure with its status (`{ error, code, status }`), follows in the body. A call that ends sooner is answered
   * as it always was. `done` stops it and says whether the headers went.
   */
  const holdOpen = (res: ServerResponse): (() => boolean) => {
    let beats = 0;
    const timer = setInterval(() => {
      if (res.destroyed) return;
      if (!res.headersSent) res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.write(' ');
      beats++;
    }, config.keepAliveMs ?? 15_000);
    return () => { clearInterval(timer); return beats > 0; };
  };
  const answer = (res: ServerResponse, body: unknown) => {
    if (!res.headersSent) res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  /** What a call used, as the provider counted it, kept for the plan's cost (`plans/cost.ts`) and the log: numbers only. */
  /**
   * What a call used: the provider's count of tokens, and whether it was asked and no count may come (the caller closed the connection, or the call ran past its time):
   * it is billed all the same. `sentBytes`: how much of the request was run, where that is less than all of it.
   */
  interface Used { usage?: ModelUsage; closed?: boolean; sentBytes?: number }
  const usageFields = (u?: ModelUsage) => (u ? { tokens_in: u.inputTokens, tokens_out: u.outputTokens, ...(u.finish ? { finish: u.finish } : {}) } : {});

  /** Each runner answers whether the call succeeded, which is when it is charged to the plan. */
  /**
   * The receipt for a translation's answer (SECURITY.md M-56): signed over the request as received and the result as sent, each digest salted
   * with the device's `x-spine-salt`. None without a salt, for another task, or with no key.
   */
  async function receiptFor(task: LlmTask, req: IncomingMessage, subject: string, model: string | undefined, messages: Array<{ type: string; data: { content: unknown } }>, result: unknown): Promise<Receipt | null> {
    const salt = String(req.headers['x-spine-salt'] ?? '');
    if (!config.receipts || !(RECEIPT_TASKS as readonly string[]).includes(task) || !SALT.test(salt)) return null;
    const request = requestOf(task, model, messages.map(m => ({ type: m.type, content: m.data.content })));
    const signed = {
      v: 1 as const, key: config.receipts.keyId, task: task as Receipt['task'], model: request.model, answered: (config.modelUsed ?? (m => m))(model ?? null), subject,
      at: now(), request: await saltedDigest(salt, request), result: await saltedDigest(salt, result),
    };
    return { ...signed, sig: config.receipts.sign(receiptMessage(signed)) };
  }

  async function runTask(task: LlmTask, req: IncomingMessage, res: ServerResponse, payload: Buffer, started: number, used: Used, subject: string): Promise<boolean> {
    const parsed = taskRequest.safeParse(safeJson(payload));
    if (!parsed.success) { reply(res, 400, 'not a request this service understands'); return false; }
    const { model, messages, tools, stream, max_tokens } = parsed.data;
    const clients = config.clients(model);
    if (!clients) { reply(res, 400, 'that model is not offered'); return false; }
    const label = { task, model: model ?? 'default' };
    // A caller that leaves does not stop the provider, which bills the whole answer: the call runs to its end, keeps its place and is charged what it cost (S-122).
    let left = false;
    res.on('close', () => { left = !res.writableFinished; });
    const signal = AbortSignal.timeout(config.longestMs ?? LONGEST_MS);
    let history: BaseMessage[];
    // A task with a schema is asked in words alone: nothing else of a message reaches the model, so a receipt is for all that did (M-56).
    const given = isProseTask(task) ? messages : messages.map(m => ({ type: m.type, data: { content: m.data.content } }));
    try { history = mapStoredMessagesToChatMessages(given as never); } catch { reply(res, 400, 'not a request this service understands'); return false; }

    /** The answer came and nobody was there to take it. */
    const gone = (): false => {
      used.closed = true;
      log({ ...label, status: CLOSED, ...usageFields(used.usage), bytes_in: payload.length, ms: now() - started });
      return false;
    };

    try {
      if (!isProseTask(task)) {
        const done = holdOpen(res);
        const result = await clients[task].invoke(history, { signal, configurable: { onUsage: (u: ModelUsage) => { used.usage = u; }, ...(max_tokens ? { maxTokens: max_tokens } : {}) } }).finally(done);
        if (left) return gone();
        const receipt = await receiptFor(task, req, subject, model, messages, result);
        answer(res, receipt ? { result, receipt } : { result });
        log({ ...label, status: 200, ...usageFields(used.usage), bytes_in: payload.length, ms: now() - started });
        return true;
      }
      const agent = clients[task] as unknown as BaseChatModel & { bindTools?: (t: unknown[]) => BaseChatModel };
      const bound = tools && tools.length > 0 && agent.bindTools ? agent.bindTools(tools) : agent;
      if (!stream) {
        const done = holdOpen(res);
        const message = (await bound.invoke(history, { signal }).finally(done)) as AIMessage;
        used.usage = usageOf(message) ?? undefined;
        if (left) return gone();
        answer(res, { message: mapChatMessagesToStoredMessages([message])[0] });
        log({ ...label, status: 200, ...usageFields(used.usage), bytes_in: payload.length, ms: now() - started });
        return true;
      }
      // Streamed: one JSON line a piece. Once the status is sent, a failure can only be said in a line.
      // An empty line at once, and now and then until the first piece: a model that thinks sends nothing meanwhile, and a phone drops a connection that is silent.
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
      res.write('\n');
      const beat = setInterval(() => { if (!left && !res.destroyed) res.write('\n'); }, config.keepAliveMs ?? 8_000);
      let status = 200;
      let fromProvider: number | null = null;
      try {
        for await (const chunk of await bound.stream(history, { signal })) {
          const reported = usageOf(chunk);
          if (reported) used.usage = reported;
          if (left) continue;
          const line: StreamLine = { chunk: { content: chunk.content, tool_call_chunks: (chunk as { tool_call_chunks?: unknown[] }).tool_call_chunks, additional_kwargs: chunk.additional_kwargs, response_metadata: chunk.response_metadata, usage_metadata: (chunk as { usage_metadata?: unknown }).usage_metadata, id: chunk.id } };
          res.write(`${JSON.stringify(line)}\n`);
        }
      } catch (err) {
        const f = failure(err);
        status = left ? CLOSED : f.status;
        used.closed = left || signal.aborted;
        fromProvider = f.provider_status;
        if (!left) res.write(`${JSON.stringify({ error: f.error, code: f.code } satisfies StreamLine)}\n`);
      } finally {
        clearInterval(beat);
      }
      if (left && status === 200) return gone();
      res.end();
      log({ ...label, status, ...(fromProvider !== null ? { provider_status: fromProvider } : {}), ...usageFields(used.usage), bytes_in: payload.length, ms: now() - started });
      return status === 200;
    } catch (err) {
      const f = failure(err);
      used.closed = left || signal.aborted;
      // Headers already sent: a kept-alive call (its failure goes in the body, with the status it would have had) or a stream (which says it in its last line).
      // For an answer that did not parse, why it ended (a reply cut at its token cap is not made whole by asking again: a device does not) and
      // how long its longest piece of text is: a number, from which the device tells an answer that ran away from one that was only long.
      const why = { ...(f.finish ? { finish: f.finish } : {}), ...(f.longest !== undefined ? { longest: f.longest } : {}) };
      if (!res.headersSent) reply(res, f.status, f.error, f.code, why);
      else if (res.getHeader('content-type') === 'application/json') res.end(JSON.stringify({ error: f.error, code: f.code, status: f.status, ...why }));
      else res.end();
      log({ ...label, status: left ? CLOSED : f.status, ...(f.code === 'incomplete' ? { code: f.code, finish: f.finish ?? null, ...(f.longest !== undefined ? { longest: f.longest } : {}), ...(max_tokens ? { max_tokens } : {}) } : {}), ...(f.provider_status !== null ? { provider_status: f.provider_status } : {}), bytes_in: payload.length, ms: now() - started });
      return false;
    }
  }

  async function runEmbed(res: ServerResponse, payload: Buffer, started: number, used: Used): Promise<boolean> {
    const parsed = embedRequest.safeParse(safeJson(payload));
    if (!parsed.success) { reply(res, 400, 'not a request this service understands'); return false; }
    try {
      const embedder = config.embedder();
      if (!embedder.enabled) { reply(res, 404, 'embeddings are not set up here'); return false; }
      const vectors = await embedder.embed(parsed.data.texts, parsed.data.kind);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ vectors: vectors.map(v => Array.from(v)), id: embedder.id }));
      log({ task: 'embed', model: embedder.id, status: 200, bytes_in: payload.length, ms: now() - started });
      return true;
    } catch (err) {
      const f = failure(err);
      // The texts that were run before one failed were billed (`embedding/adapters/vertex.ts`).
      const ran = (err as { embeddedChars?: unknown }).embeddedChars;
      if (typeof ran === 'number' && ran > 0) { used.closed = true; used.sentBytes = ran; }
      reply(res, f.status, f.error, f.code);
      log({ task: 'embed', model: 'embedder', status: f.status, ...(f.provider_status !== null ? { provider_status: f.provider_status } : {}), bytes_in: payload.length, ms: now() - started });
      return false;
    }
  }

  /** The operator's page asks what the relay runs, or whether a provider is set up for a model: only with its own pass, and nothing is counted. */
  async function handleOperator(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
    const who = bearer ? verifyToken(config.secret, bearer, now()) : null;
    if (!who || who.userId !== OPERATOR_PASS || !config.operator) return reply(res, who ? 403 : 401, 'not for this pass');
    // An excerpt of a price page is the largest thing asked: a few thousand characters.
    const payload = await body(req, 64 * 1024);
    if (!payload) return reply(res, 413, 'too large');
    const input = safeJson(payload);
    const asked = input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length > 0 ? (input as Record<string, unknown>) : null;
    const answer = await config.operator(asked).catch(() => null);
    if (!answer) return reply(res, 500, 'the relay could not check');
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(answer));
  }

  /** The calls each pass has running in this process. */
  const inFlight = new Map<string, number>();

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = now();
    res.setHeader('access-control-allow-origin', config.allowedOrigin);
    res.setHeader('vary', 'origin');
    // Its answers are data for a script, never a page: say so, and that the address is only ever https. Caddy and nginx set the same for this host; Cloud Run has neither.
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('strict-transport-security', 'max-age=31536000; includeSubDomains');
    res.setHeader('referrer-policy', 'no-referrer');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'authorization, content-type, x-spine-work, x-spine-pages, x-spine-reads, x-spine-salt', 'access-control-max-age': '600' });
      return void res.end();
    }
    if (req.method === 'GET' && req.url === '/healthz') return reply(res, 200, 'ok');

    const path = (req.url ?? '').split('?', 1)[0];
    if (req.method === 'POST' && path === CHECK_PATH) return handleOperator(req, res);
    const task = TASK_PATH.exec(path)?.[1];
    const isEmbed = path === EMBED_PATH;
    if (req.method !== 'POST' || (!isEmbed && !(task && (LLM_TASKS as readonly string[]).includes(task)))) return reply(res, 404, 'not a call this service makes');
    if ((req.url ?? '') !== path) return reply(res, 400, 'unexpected query');

    const relayTask: RelayTask = isEmbed ? 'embed' : (task as LlmTask);
    // A call turned away before it runs is written down too (with the task and the status, nothing of who or what), so a day's
    // allowance running out shows in the log and not only in the browser that was refused.
    const refuse = (status: number, error: string, code?: string) => {
      log({ task: relayTask, status, ...(code ? { code } : {}), ms: now() - started });
      reply(res, status, error, code);
    };
    const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
    const who = bearer ? verifyToken(config.secret, bearer, now()) : null;
    if (!who) return refuse(401, 'sign in again');
    // A share's pass is given to whoever holds its link, so it runs only what a recipient does: reading, translating, asking and searching
    // (S-48). Turned away before it is counted, so a refused call does not use the share's day.
    if (who.userId.startsWith('share:') && !SHARE_TASKS.has(relayTask)) return refuse(403, 'a share’s pass does not run this call', 'task_not_for_share');
    // The server's own pass for the operator's page runs no task: it asks `/v1/check` and nothing else.
    if (who.userId === OPERATOR_PASS) return refuse(403, 'this pass does not run this call', 'task_not_for_operator');
    // A demo reads uploads and nothing else (S-49).
    if (who.userId.startsWith('demo:') && !DEMO_TASKS.has(relayTask)) return refuse(403, 'a demo’s pass does not run this call', 'task_not_for_demo');
    // A request over what this kind of pass needs is turned away before it is counted, when its length is known.
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > bodyLimit(who.userId)) return refuse(413, 'too large', 'too_large');
    // A list's translation is not counted as translated pages, so it is held to what a list needs: a title and a summary, or a batch of names.
    if (relayTask === 'titles' && !(Number.isFinite(declared) && declared <= (config.maxTitlesBodyBytes ?? TITLES_BYTES))) return refuse(413, 'too large for a list’s translation', 'too_large');
    // With plans on, an account's own calls are limited by what its plan gives (the pages, then the hidden ceiling in euros of what the model cost: plans/gate.ts), not by
    // a count of calls: the small calls around reading are not pages, and a big zip used the day's count with the plan's pages left. A share link and a demo have no plan, so
    // their daily counts stay.
    const planned = !!config.gate && !who.userId.startsWith('share:') && !who.userId.startsWith('demo:');
    if (!planned && !(await spend(who.userId))) return refuse(429, 'the daily allowance of model calls is used up');
    // What the device says about the call for the plan's counts (plans/gate.ts): a random id for the piece of work it belongs to, how many pages
    // it covers. Shapes are checked; none is logged.
    const asked = String(req.headers['x-spine-work'] ?? '');
    const pagesSaid = Number(req.headers['x-spine-pages']);
    // A link's calls are its owner's to pay for: whose they are is read once, so that ending the link while they run does not lose it (S-124).
    const owner = who.userId.startsWith('share:') ? ((await config.gate?.ownerOf?.(who.userId)) ?? null) : null;
    const call = {
      owner,
      work: /^[A-Za-z0-9_-]{8,64}$/.test(asked) ? asked : null,
      pages: Number.isInteger(pagesSaid) && pagesSaid >= 1 && pagesSaid <= 1000 ? pagesSaid : null,
      reads: readsOf(String(req.headers['x-spine-reads'] ?? '')),
    };
    // With no daily count for an account that has a plan, what bounds a burst is how many of its calls may run at once: more than a device
    // runs (SPINE_LLM_CONCURRENCY is at most 16), checked before the plan is asked, so several in flight cannot each pass its check (S-73).
    // The links of one owner share their places, apart from the owner's own, or fifty links would be fifty bursts.
    const place = owner ? `shares:${owner}` : who.userId;
    const running = inFlight.get(place) ?? 0;
    if (running >= (config.maxInFlight ?? IN_FLIGHT)) return refuse(429, 'too many calls at once', 'too_many_at_once');
    inFlight.set(place, running + 1);
    try {
      const refusal = await config.gate?.admit(who.userId, relayTask, call);
      if (refusal) return refuse(refusal.status, refusal.error, refusal.code);

      const payload = await body(req, bodyLimit(who.userId));
      if (!payload) return reply(res, 413, 'too large');
      // What was written back, for the estimate of what the call cost (the relay keeps no content, so a count of bytes is what it has).
      const wrote = req.socket.bytesWritten;
      const used: Used = {};
      const ok = isEmbed ? await runEmbed(res, payload, started, used) : await runTask(task as LlmTask, req, res, payload, started, used, who.userId);
      // A call that succeeded is charged to the plan. One that failed after the provider counted it (an answer cut off or not in the form asked for), or that the caller
      // closed while the provider worked, cost the same and is charged what it cost, and nothing else: no page, question or translation (S-73).
      if (ok || used.usage || used.closed) await config.gate?.settle(who.userId, relayTask, used.sentBytes ?? payload.length, { ...call, ...(ok ? {} : { failed: true }), outBytes: req.socket.bytesWritten - wrote, model: (config.modelUsed ?? (m => m))(modelOf(payload)), usage: used.usage ? { inputTokens: used.usage.inputTokens, outputTokens: used.usage.outputTokens } : undefined }).catch(() => log({ task: relayTask, note: 'the call could not be charged to the plan' }));
    } finally {
      const left = (inFlight.get(place) ?? 1) - 1;
      if (left > 0) inFlight.set(place, left); else inFlight.delete(place);
    }
  };
}

/** The model a request names, or null for the default: the price of the call is the price of that model. */
function modelOf(payload: Buffer): string | null {
  const model = (safeJson(payload) as { model?: unknown } | null)?.model;
  return typeof model === 'string' && model.length <= 200 ? model : null;
}

/**
 * The pages a call reads, as the device says: `<upload>:<pages>`, the upload's id and the page numbers as ranges ("1-3,5"). A page is charged to the plan once for an upload,
 * however many times it is read again (a tab ended by a phone, a file started over), and a deliberate re-read names a new upload key, so it is charged. Anything that does not
 * fit this shape is ignored, and the call is counted as it was before.
 */
export function readsOf(header: string): { upload: string; pages: number[] } | null {
  const m = /^([A-Za-z0-9_.-]{8,80}):(\d{1,4}(?:-\d{1,4})?(?:,\d{1,4}(?:-\d{1,4})?){0,200})$/.exec(header);
  if (!m) return null;
  const pages = new Set<number>();
  for (const part of m[2]!.split(',')) {
    const [from, to = from] = part.split('-').map(Number) as [number, number?];
    if (!(from >= 1) || !(to! >= from) || to! - from > 1000) return null;
    for (let n = from; n <= to!; n++) pages.add(n);
    if (pages.size > 1000) return null;
  }
  return { upload: m[1]!, pages: [...pages] };
}

function safeJson(payload: Buffer): unknown {
  try { return JSON.parse(payload.toString('utf8')); } catch { return null; }
}

/** How long the longest piece of text in an unread answer is, as the adapter measured it (`llm/usage.ts`): a count, never the text. */
function lengthOf(err: unknown): { longest?: number } {
  const longest = (err as { longest?: unknown }).longest;
  return typeof longest === 'number' && Number.isFinite(longest) && longest >= 0 ? { longest: Math.floor(longest) } : {};
}

/**
 * The status the provider answered with, from the shapes its SDKs throw: a `status` (Anthropic), a `response.status` (Google's HTTP
 * client), or only the words "status code 400" (LangChain's Vertex wrapper). Null when there was no answer: a timeout, a dropped connection.
 */
function providerStatus(err: unknown): number | null {
  for (let e: unknown = err, depth = 0; e && depth < 3; e = (e as { cause?: unknown }).cause, depth++) {
    const { status, response, message } = e as { status?: unknown; response?: { status?: unknown }; message?: unknown };
    if (typeof status === 'number') return status;
    if (typeof response?.status === 'number') return response.status;
    const said = /status code (\d{3})/.exec(typeof message === 'string' ? message : '');
    if (said) return Number(said[1]);
  }
  return null;
}
