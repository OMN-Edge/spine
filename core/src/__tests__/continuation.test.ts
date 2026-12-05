import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { checkContinuation } from '../ingestion/continuation.js';
import { extractFields } from '../ingestion/extraction.js';
import { RunnableLambda } from '@langchain/core/runnables';
import { OutputParserException } from '@langchain/core/output_parsers';
import { buildChatLlm } from '../llm/chat-llm.js';
import { resetChatLlm, CONTINUATION_FALLBACK, EXTRACTION_FALLBACK } from '../llm/index.js';
import type { ChatLlmConfig, LlmTask, TaskClients } from '../llm/index.js';

/**
 * The interface is tested through fake task clients — real `Runnable`s built from a
 * function — rather than a mocked vendor SDK. These tests describe what Spine
 * does with a model's answer, so they do not change when the provider does.
 */

const config: ChatLlmConfig = {
  provider: 'fake',
  model: 'fake-model',
  maxTokens: { continuation: 256, extraction: 2048, page: 4096 },
  maxRetries: 0,
  contextChars: 300_000,
  logger: { info: () => {}, warn: () => {} },
};

interface Recorder {
  clients: TaskClients;
  prompts: string[];
  tasks: LlmTask[];
}

function fakeClients(responses: unknown[]): Recorder {
  const prompts: string[] = [];
  const tasks: LlmTask[] = [];
  let i = 0;

  const clientFor = (task: LlmTask) =>
    RunnableLambda.from(async (input: unknown) => {
      tasks.push(task);
      prompts.push(typeof input === 'string' ? input : JSON.stringify(input));
      const response = responses[Math.min(i, responses.length - 1)];
      i += 1;
      if (response instanceof Error) throw response;
      return response;
    });

  return {
    prompts,
    tasks,
    clients: {
      continuation: clientFor('continuation'),
      extraction: clientFor('extraction'),
      page: clientFor('page'),
      pageThinking: clientFor('pageThinking'),
      stamps: clientFor('stamps'),
      translation: clientFor('translation'),
      titles: clientFor('titles'),
      linking: clientFor('linking'),
      grouping: clientFor('grouping'),
      summary: clientFor('summary'),
      chat: clientFor('chat'),
      agent: clientFor('agent') as never,
      help: clientFor('help') as never,
      desk: clientFor('desk') as never,
    },
  };
}

function install(responses: unknown[]): Recorder {
  const recorder = fakeClients(responses);
  resetChatLlm(buildChatLlm(recorder.clients, config));
  return recorder;
}

afterEach(() => resetChatLlm(null));

describe('checkContinuation', () => {
  it('passes through a valid continuation response', async () => {
    install([{ is_continuation: true, confidence: 0.92, reasoning: 'Same lab report' }]);

    const result = await checkContinuation('page 1 text', 'page 2 continued');

    expect(result).toEqual({
      is_continuation: true,
      confidence: 0.92,
      reasoning: 'Same lab report',
    });
  });

  it('passes through a new-document response', async () => {
    install([{ is_continuation: false, confidence: 0.81, reasoning: 'New letterhead' }]);
    const result = await checkContinuation('a', 'b');
    expect(result.is_continuation).toBe(false);
    expect(result.confidence).toBe(0.81);
  });

  it('sends the whole of both pages: the only cap is the context window', async () => {
    const chat = install([{ is_continuation: false, confidence: 0.5, reasoning: 'x' }]);
    // Filler that does not appear in the prompt template, so the runs measured are exactly the page text.
    const prev = 'HEAD' + 'Q'.repeat(9000) + 'TAIL';
    const curr = 'HEAD' + 'Z'.repeat(9000) + 'TAIL';

    await checkContinuation(prev, curr);

    const prompt = chat.prompts[0];
    expect(prompt.match(/Q+/)?.[0].length).toBe(9000);
    expect(prompt.match(/Z+/)?.[0].length).toBe(9000);
    expect(prompt.match(/HEAD/g)).toHaveLength(2);
    expect(prompt.match(/TAIL/g)).toHaveLength(2);
    expect(chat.tasks).toEqual(['continuation']);
  });

  it('cuts a page only when the pair would not fit the context window, keeping the end of one and the start of the other', async () => {
    const small = { ...config, contextChars: 1000 };
    const recorder = fakeClients([{ is_continuation: false, confidence: 0.5, reasoning: 'x' }]);
    resetChatLlm(buildChatLlm(recorder.clients, small));

    await checkContinuation('Q'.repeat(900) + 'TAIL', 'HEAD' + 'Z'.repeat(900));

    const prompt = recorder.prompts[0];
    // Each page gets half the window: its end for the previous page, its start for the current.
    expect(prompt).toContain('TAIL');
    expect(prompt).toContain('HEAD');
    expect(prompt.match(/Q+/)?.[0].length).toBe(496);
    expect(prompt.match(/Z+/)?.[0].length).toBe(496);
  });

  it('falls back to a new document when the response fails validation', async () => {
    // confidence as a word, which JSON.parse would have accepted happily.
    install([{ is_continuation: true, confidence: 'high', reasoning: 'nope' }]);

    const result = await checkContinuation('a', 'b');

    expect(result).toEqual(CONTINUATION_FALLBACK);
    expect(result.is_continuation).toBe(false);
  });

  it('falls back when a field is missing entirely', async () => {
    install([{ is_continuation: true }]);
    expect(await checkContinuation('a', 'b')).toEqual(CONTINUATION_FALLBACK);
  });

  it('falls back when confidence is out of range', async () => {
    install([{ is_continuation: true, confidence: 4, reasoning: 'x' }]);
    expect(await checkContinuation('a', 'b')).toEqual(CONTINUATION_FALLBACK);
  });

  it('logs the validation failure rather than swallowing it', async () => {
    const warn = vi.fn();
    const { clients } = fakeClients([{ nonsense: true }]);
    resetChatLlm(buildChatLlm(clients, { ...config, logger: { info: () => {}, warn } }));

    await checkContinuation('a', 'b');

    expect(warn).toHaveBeenCalledWith(
      'llm response failed schema validation',
      expect.objectContaining({ task: 'continuation' }),
    );
  });

  it('asks again when the reply is not JSON, and uses the second answer', async () => {
    const cut = new OutputParserException('Failed to parse. Text: "{\\"is_continuation\\": true, \\"reasoning\\": \\"');
    const { clients, prompts } = fakeClients([cut, { is_continuation: true, confidence: 0.8, reasoning: 'numbered 2/2' }]);
    resetChatLlm(buildChatLlm(clients, config));
    expect(await checkContinuation('a', 'b')).toMatchObject({ is_continuation: true, confidence: 0.8 });
    expect(prompts).toHaveLength(2);
  });

  it('falls back, without failing the upload, when the reply is not JSON twice, and logs it without the reply', async () => {
    const warn = vi.fn();
    const cut = () => new OutputParserException('Failed to parse. Text: "a patient called Invented Name"');
    const { clients, prompts } = fakeClients([cut(), cut()]);
    resetChatLlm(buildChatLlm(clients, { ...config, logger: { info: () => {}, warn } }));

    expect(await checkContinuation('a', 'b')).toEqual(CONTINUATION_FALLBACK);
    expect(prompts).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/Invented Name/);
  });

  it('does not ask again when the reply ended at its token cap: the same ask is cut off at the same place, and the minutes are spent again', async () => {
    const warn = vi.fn();
    const cutOff = Object.assign(new OutputParserException('the model answered, but not in a form that could be read'), { finish: 'MAX_TOKENS' });
    const { clients, prompts } = fakeClients([cutOff, { is_continuation: true, confidence: 0.8, reasoning: 'never asked' }]);
    resetChatLlm(buildChatLlm(clients, { ...config, logger: { info: () => {}, warn } }));
    expect(await checkContinuation('a', 'b')).toEqual(CONTINUATION_FALLBACK);
    expect(prompts).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith('llm response was not valid JSON', expect.objectContaining({ cutOff: true }));
  });

  it('lets a transport error propagate — the pipeline records the job as failed', async () => {
    install([new Error('503 from provider')]);
    await expect(checkContinuation('a', 'b')).rejects.toThrow('503 from provider');
  });
});

describe('extractFields', () => {
  const valid = {
    title: 'Buletin de analize',
    doc_date: '2026-01-15',
    provider: 'Clinica Aurora',
    doc_type: 'lab_result',
    ai_summary: 'A lab result.',
    suggested_tags: ['lab'],
    doctors: [],
    measurements: [],
    fields: [
      { label: 'diagnosis', value: 'anemia', group: null, source_snippet: 'anemie', page_number: 1, confidence: 0.9 },
    ],
  };

  it('passes through a valid extraction', async () => {
    install([valid]);
    const result = await extractFields('document text');
    // A document with no follow-up is read with none, and a reading that left the list out is not refused for it.
    expect(result).toEqual({ ...valid, follow_ups: [] });
  });

  it('reads the follow-ups a document asks for, and loses nothing else when they are not as asked', async () => {
    install([{ ...valid, follow_ups: [{ text: 'control peste 3 luni', after_months: 3, on_date: null, source_snippet: 'control peste 3 luni', page_number: 1 }] }]);
    // A snippet a model sends all the same is dropped: none is asked for (see the test of what a follow-up is asked).
    expect((await extractFields('x')).follow_ups).toEqual([{ text: 'control peste 3 luni', after_months: 3, on_date: null, page_number: 1 }]);
    install([{ ...valid, follow_ups: [{ text: 'control', after_months: 'soon' }] }]);
    const lenient = await extractFields('x');
    expect(lenient.follow_ups).toEqual([]);
    expect(lenient.title).toBe(valid.title);
  });

  it('degrades to the fallback, with no title, when the title is missing', async () => {
    const { title: _omitted, ...withoutTitle } = valid;
    install([withoutTitle]);
    const result = await extractFields('x');
    expect(result).toEqual(EXTRACTION_FALLBACK);
    expect(result.title).toBeNull();
  });

  it('accepts a null date and provider', async () => {
    install([{ ...valid, doc_date: null, provider: null }]);
    const result = await extractFields('x');
    expect(result.doc_date).toBeNull();
    expect(result.provider).toBeNull();
  });

  it('rejects a doc_type outside the enum', async () => {
    install([{ ...valid, doc_type: 'invoice' }]);
    expect(await extractFields('x')).toEqual(EXTRACTION_FALLBACK);
  });

  it('rejects a malformed date rather than storing it', async () => {
    install([{ ...valid, doc_date: '15/01/2026' }]);
    expect(await extractFields('x')).toEqual(EXTRACTION_FALLBACK);
  });

  it('rejects a field with a zero page number', async () => {
    install([{ ...valid, fields: [{ ...valid.fields[0], page_number: 0 }] }]);
    expect(await extractFields('x')).toEqual(EXTRACTION_FALLBACK);
  });

  it('sends the whole document text, however long: nothing is cut to save money', async () => {
    const chat = install([valid]);
    await extractFields('Z'.repeat(90_000));
    // 'Z' does not occur in the template, so this run is exactly the text sent.
    expect(chat.prompts[0].match(/Z+/)?.[0].length).toBe(90_000);
    expect(chat.tasks).toEqual(['extraction']);
  });

  it('tells the model the pages are marked, and to name the marker a value is under', async () => {
    const chat = install([valid]);
    await extractFields('--- page 4 ---\nsome text');
    expect(chat.prompts[0]).toMatch(/begins with a marker such as "--- page 4 ---"/);
    expect(chat.prompts[0]).toMatch(/page_number is the number in the page marker/);
    expect(chat.prompts[0]).not.toMatch(/1-indexed|estimate/);
  });

  it('falls back to a reviewable marker, not an exception', async () => {
    install([{ doc_type: 'lab_result' }]);
    const result = await extractFields('x');
    expect(result.ai_summary).toContain('review manually');
    expect(result.fields).toEqual([]);
  });
});

describe('getChatLlm with nothing injected', () => {
  beforeEach(() => resetChatLlm(null));

  it('builds from configuration on first use, then memoizes', async () => {
    // The relay is the provider this package knows (a device's); the others are the relay service's.
    Object.assign(process.env, { SPINE_LLM_PROVIDER: 'relay', SPINE_LLM_ENDPOINT: 'relay.example' });
    const { getChatLlm } = await import('../llm/index.js');

    const first = getChatLlm();
    const second = getChatLlm();

    expect(first).toBe(second);
  });
});

describe('extraction prompt and the owner’s notes', () => {
  it('gives the notes as context, never as a source of values, and says nothing without notes', async () => {
    const { buildExtractionPrompt } = await import('../llm/prompts.js');
    const withNotes = buildExtractionPrompt('page text', [], [], 'Control after the March visit');
    expect(withNotes).toContain('Control after the March visit');
    expect(withNotes).toContain('never from the notes');
    expect(buildExtractionPrompt('page text')).not.toContain("owner's own notes");
    expect(buildExtractionPrompt('page text', [], [], '   ')).not.toContain("owner's own notes");
  });
});

/**
 * A follow-up's snippet was asked for and read by nothing. On a letter that ends with its follow-up ("Control peste 3 luni", then the signature and the
 * page's foot) the model copied the page's last lines into it and never closed the string: the same 270 characters to the answer's cap, eight minutes,
 * four times in five for such a letter, and never once it was not asked (measured on invented letters, 2026-11-25).
 */
describe('what a follow-up is asked', () => {
  it('is its words, when and the page: no snippet, in the answer’s shape or in the prompt’s example', async () => {
    const { extractionSchema } = await import('../llm/types.js');
    const { buildExtractionPrompt } = await import('../llm/prompts.js');
    const followUp = extractionSchema.shape.follow_ups.removeCatch().removeDefault().element;
    expect(Object.keys(followUp.shape).sort()).toEqual(['after_months', 'on_date', 'page_number', 'text']);
    const example = buildExtractionPrompt('page text').split('\n').find(line => line.includes('"follow_ups"'));
    expect(example).toContain('"text"');
    expect(example).not.toContain('source_snippet');
  });
});

/**
 * A hospital file has a sheet of results for each day of the stay, the same tests on every sheet. Asked about several such pages at once, the model
 * gave the first sheet's rows and one or two of each sheet after it, with no error: 151 to 219 of 600 rows of a document of forty invented pages
 * (2026-11-25, `long-document.it.ts`). The prompt says what a result is, and that a repeat is one.
 */
describe('what the reading is told about results', () => {
  it('is that every printed one is a measurement, row by row, and that a test printed again is another', async () => {
    const { buildExtractionPrompt } = await import('../llm/prompts.js');
    const rules = buildExtractionPrompt('page text').split('\n').filter(line => line.startsWith('- '));
    const every = rules.find(line => line.includes('every numeric result the text prints'));
    expect(every).toMatch(/whatever the doc_type and however many/);
    expect(every).toMatch(/row by row, each row one measurement, on every page that has one/);
    expect(every).toMatch(/never a selection/);
    const again = rules.find(line => line.startsWith('- A test printed again'));
    expect(again).toMatch(/on another page or for another day, is another measurement with its own value and date/);
    expect(again).toMatch(/every row of every sheet, not only the first sheet's/);
  });
});
