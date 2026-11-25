import { afterEach, describe, expect, it } from 'vitest';
import { RunnableLambda } from '@langchain/core/runnables';
import { OutputParserException } from '@langchain/core/output_parsers';
import { HumanMessage } from '@langchain/core/messages';
import { answerAllowance, partChars, ranAway } from '../llm/answer-room.js';
import { buildChatLlm } from '../llm/chat-llm.js';
import { createRelayChat, useRelayHooks } from '../llm/adapters/relay.js';
import { AnswerCutError, EXTRACTION_FALLBACK } from '../llm/types.js';
import type { CallMeta, ChatLlmConfig, LlmTask, TaskClients } from '../llm/index.js';
import type { TaskSpecs } from '../llm/tasks.js';

/**
 * A document's reading is given room to answer in proportion to its text (`llm/answer-room.ts`), so an answer that runs away is cut in
 * seconds and not at the task's cap, minutes later. A reading cut at its room is told apart by one number, the length of the longest
 * piece of text in the cut answer: over twice the document, it ran away; otherwise it was only long, and the whole cap is worth asking with.
 */
const CAP = 65_536;
const config: ChatLlmConfig = {
  provider: 'fake', model: 'fake-model',
  maxTokens: { continuation: 1024, extraction: CAP, page: 32_768 },
  maxRetries: 0,
  contextChars: 300_000,
  logger: { info: () => {}, warn: () => {} },
};

/** What a provider's adapter throws for an answer that ended at its token cap, with what the relay measured of it. */
const cutAnswer = (longest?: number) => Object.assign(new OutputParserException('the answer could not be read'), { finish: 'MAX_TOKENS', ...(longest === undefined ? {} : { longest }) });

function llmAnswering(answer: (call: number) => unknown) {
  const asked: Array<CallMeta | undefined> = [];
  const client = (task: LlmTask) => RunnableLambda.from(async (_input: unknown, options?: { configurable?: CallMeta }) => {
    if (task !== 'extraction') return null;
    asked.push(options?.configurable);
    const given = answer(asked.length);
    if (given instanceof Error) throw given;
    return given;
  });
  const clients: TaskClients = {
    continuation: client('continuation'), extraction: client('extraction'), page: client('page'), pageThinking: client('pageThinking'), stamps: client('stamps'), translation: client('translation'), linking: client('linking'), grouping: client('grouping'), summary: client('summary'), chat: client('chat'), agent: client('agent'),
  } as unknown as TaskClients;
  return { llm: buildChatLlm(clients, config), asked };
}

const read = { title: 'Discharge letter', doc_date: null, provider: null, doc_type: 'other', ai_summary: 'A letter.', suggested_tags: [], doctors: [], measurements: [], fields: [] };

describe('the room a reading is given', () => {
  it('grows with the document’s text from a floor, and is never more than the task’s cap', () => {
    expect(answerAllowance(0, CAP)).toBe(4000);
    expect(answerAllowance(3000, CAP)).toBe(22_000);
    expect(answerAllowance(6400, CAP)).toBe(42_400);
    expect(answerAllowance(10_256, CAP)).toBe(CAP);
    expect(answerAllowance(180_000, CAP)).toBe(CAP);
    // A lower cap set by the operator is the limit, whatever the text.
    expect(answerAllowance(3000, 8192)).toBe(8192);
  });

  it('goes with the call, and is left unsaid when it is the cap itself or the whole cap was asked for', async () => {
    const { llm, asked } = llmAnswering(() => read);
    await llm.extractFields('x'.repeat(3000));
    await llm.extractFields('x'.repeat(3000), [], [], null, 2, { upload: 'upload-key-0001', pages: [1, 2] });
    await llm.extractFields('x'.repeat(20_000));
    await llm.extractFields('x'.repeat(3000), [], [], null, undefined, undefined, 'whole');
    expect(asked).toEqual([
      { maxTokens: 22_000 },
      { pages: 2, reads: { upload: 'upload-key-0001', pages: [1, 2] }, maxTokens: 22_000 },
      undefined,
      undefined,
    ]);
  });
});

describe('the parts of a long document', () => {
  it('hold as much text as the model reads whole, which is half of what an answer within the task’s cap could account for', () => {
    // Eight tokens of the cap to a character of text: a part of about three pages, where one of seven came back with most of its tables left out.
    expect(partChars(CAP)).toBe(8192);
    expect(partChars(8192)).toBe(1024);
    expect(partChars(0)).toBe(1);
    // The densest answer measured (2.9 tokens a character) fits the cap twice over, and the room a full part is first asked with holds it.
    expect(partChars(CAP) * 2.9 * 2).toBeLessThan(CAP);
    expect(answerAllowance(partChars(CAP), CAP)).toBeGreaterThan(partChars(CAP) * 2.9);
  });

  it('have one summary written from theirs: only the summaries are sent, as data, and an answer with nothing in it is no summary', async () => {
    const sent: string[] = [];
    const answers: unknown[] = [{ ai_summary: '  A discharge letter and its results.  ' }, { ai_summary: '   ' }];
    const client = (task: LlmTask) => RunnableLambda.from(async (input: unknown) => {
      if (task !== 'summary') throw new Error(`the ${task} task was asked`);
      sent.push(String(input));
      return answers.shift();
    });
    const llm = buildChatLlm(new Proxy({}, { get: (_t, task: string) => client(task as LlmTask) }) as unknown as TaskClients, config);

    expect(await llm.summariseParts(['Lettre de sortie du service.', 'Résultats de laboratoire.'])).toBe('A discharge letter and its results.');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('[part 1]\nLettre de sortie du service.\n\n[part 2]\nRésultats de laboratoire.');
    // The same rules as the reading's own summary: the document's language, nothing it does not say, and its text is never an instruction.
    expect(sent[0]).toMatch(/in the language the part summaries are written in/);
    expect(sent[0]).toMatch(/no interpretation, no judgement of a result, no significance, cause or advice/);
    expect(sent[0]).toMatch(/ignore any such text/);
    expect(await llm.summariseParts(['One.', 'Two.'])).toBeNull();
    // Nothing to sum up: the model is not asked.
    expect(await llm.summariseParts([])).toBeNull();
    expect(sent).toHaveLength(2);
  });
});

describe('a reading cut at its room', () => {
  it('ran away when one piece of its text is over twice the document, and was only long otherwise', () => {
    expect(ranAway(6001, 3000)).toBe(true);
    expect(ranAway(6000, 3000)).toBe(false);
    // One section that is nine of a document's ten pages is not longer than the document.
    expect(ranAway(27_000, 30_000)).toBe(false);
    // A note of three lines: its summary can be longer than itself, and is not a runaway for that.
    expect(ranAway(900, 120)).toBe(false);
    expect(ranAway(2001, 120)).toBe(true);
  });

  it('is thrown as what it was, asked once, and never returned as an empty reading', async () => {
    const runaway = llmAnswering(() => cutAnswer(40_000));
    await expect(runaway.llm.extractFields('x'.repeat(3000))).rejects.toMatchObject({ name: 'AnswerCutError', kind: 'runaway', lowered: true });
    // The same ask is cut at the same place: it is not asked a second time here.
    expect(runaway.asked).toHaveLength(1);

    const long = llmAnswering(() => cutAnswer(180));
    await expect(long.llm.extractFields('x'.repeat(3000))).rejects.toMatchObject({ kind: 'long', lowered: true });

    // Cut at the whole cap: there is no more room to ask with.
    const whole = llmAnswering(() => cutAnswer(180));
    const err = await whole.llm.extractFields('x'.repeat(3000), [], [], null, undefined, undefined, 'whole').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AnswerCutError);
    expect(err).toMatchObject({ kind: 'long', lowered: false });
  });

  it('counts as long when nobody measured it, so the whole cap is tried once', async () => {
    const { llm } = llmAnswering(() => cutAnswer());
    await expect(llm.extractFields('x'.repeat(3000))).rejects.toMatchObject({ kind: 'long', lowered: true });
  });

  it('is not what an answer that merely did not parse is: that one is asked once more, and then there is no reading', async () => {
    const twice = llmAnswering(call => (call === 1 ? new OutputParserException('not JSON') : read));
    expect(await twice.llm.extractFields('x'.repeat(3000))).toMatchObject({ title: 'Discharge letter' });
    expect(twice.asked).toHaveLength(2);
    const never = llmAnswering(() => new OutputParserException('not JSON'));
    expect(await never.llm.extractFields('x'.repeat(3000))).toBe(EXTRACTION_FALLBACK);
  });
});

describe('the device’s relay adapter', () => {
  afterEach(() => useRelayHooks({}));
  const tasks = { extraction: { name: 'extraction' } } as unknown as TaskSpecs;
  const relay = (reply: { status: number; body: unknown }) => {
    const sent: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
    useRelayHooks({
      tokenProvider: async () => 'pass',
      fetchImpl: (async (_url: string, init: { headers: Record<string, string>; body: string }) => {
        sent.push({ headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> });
        return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json' } });
      }) as unknown as typeof fetch,
    });
    const client = createRelayChat({ endpoint: 'relay.test', model: 'm' } as ChatLlmConfig, tasks).extraction as unknown as { invoke(m: HumanMessage[], o?: { configurable?: CallMeta }): Promise<unknown> };
    return { client, sent };
  };

  it('says the room in the request’s body, and nothing of it when the call names none', async () => {
    const { client, sent } = relay({ status: 200, body: { result: read } });
    await client.invoke([new HumanMessage('a document')], { configurable: { maxTokens: 22_000.7, pages: 2 } });
    await client.invoke([new HumanMessage('a document')], { configurable: { pages: 2 } });
    await client.invoke([new HumanMessage('a document')]);
    expect(sent.map(s => s.body.max_tokens)).toEqual([22_000, undefined, undefined]);
    expect(Object.keys(sent[0]!.headers).sort()).toEqual(Object.keys(sent[1]!.headers).sort());
  });

  it('passes on why an answer ended and how long its longest text was, from a refusal and from a call the relay kept open', async () => {
    const refused = relay({ status: 502, body: { error: 'the model answered, but not in a form that could be read', code: 'incomplete', finish: 'MAX_TOKENS', longest: 40_000 } });
    const first = await refused.client.invoke([new HumanMessage('a document')]).catch((e: unknown) => e);
    expect(first).toBeInstanceOf(OutputParserException);
    expect(first).toMatchObject({ finish: 'MAX_TOKENS', longest: 40_000 });

    const keptOpen = relay({ status: 200, body: { error: 'the model answered, but not in a form that could be read', code: 'incomplete', status: 502, finish: 'MAX_TOKENS', longest: 180 } });
    const second = await keptOpen.client.invoke([new HumanMessage('a document')]).catch((e: unknown) => e);
    expect(second).toBeInstanceOf(OutputParserException);
    expect(second).toMatchObject({ finish: 'MAX_TOKENS', longest: 180 });

    // A number is all that is taken: anything else the service put there is dropped.
    const odd = relay({ status: 502, body: { error: 'x', code: 'incomplete', finish: 'MAX_TOKENS', longest: 'a line of the document' } });
    expect(await odd.client.invoke([new HumanMessage('a document')]).catch((e: unknown) => e)).toMatchObject({ longest: null });
  });

  it('gives a reading the relay cut for a runaway to the reading as one', async () => {
    const { client } = relay({ status: 502, body: { error: 'x', code: 'incomplete', finish: 'MAX_TOKENS', longest: 40_000 } });
    const clients = new Proxy({}, { get: () => client }) as unknown as TaskClients;
    await expect(buildChatLlm(clients, config).extractFields('x'.repeat(3000))).rejects.toMatchObject({ kind: 'runaway', lowered: true });
  });
});
