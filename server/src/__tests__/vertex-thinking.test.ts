import { describe, it, expect } from 'vitest';
import { OutputParserException } from '@langchain/core/output_parsers';
import { buildTaskSpecs } from 'spine-core/llm/tasks.js';
import type { ChatLlmConfig } from 'spine-core/llm/index.js';
import { buildVertexTasks } from '../llm/adapters/vertex-tasks.js';

const config: ChatLlmConfig = {
  provider: 'vertex',
  model: 'gemini-3.5-flash',
  maxTokens: { continuation: 256, extraction: 2048, page: 4096 },
  maxRetries: 0, contextChars: 300_000,
  logger: { info: () => {}, warn: () => {} },
};

/**
 * A stand-in for ChatVertexAI that refuses `thinkingBudget` (a 400, as Gemini does beside an image) and answers with
 * `thinkingLevel`; request n is answered after `delay(n)` ms, so calls can be in flight together. `sent` records the setting of every request.
 */
function fakeChat(delay: (n: number) => number, refuses: (fields: Record<string, unknown>) => boolean) {
  const sent: string[] = [];
  class Chat {
    constructor(private readonly fields: Record<string, unknown>) {}
    withStructuredOutput() {
      const fields = this.fields;
      return {
        invoke: async () => {
          const n = sent.push('thinkingBudget' in fields ? 'budget' : 'thinkingLevel' in fields ? 'level' : 'none') - 1;
          await new Promise(resolve => setTimeout(resolve, delay(n)));
          if (refuses(fields)) throw new Error('Request failed with status code 400');
          return { raw: { usage_metadata: { input_tokens: 10, output_tokens: 5 }, response_metadata: { finishReason: 'STOP' } }, parsed: { regions: [] } };
        },
      };
    }
  }
  return { Chat: Chat as never, sent };
}

describe('turning thinking off on Gemini', () => {
  it('does not send a call back with the setting it was just refused, when another call switched while it was out', async () => {
    // Three pages read at once, as an upload does: all go with the budget, all are refused. The first is refused at
    // once and switches to the level; the other two are refused after that, and must still try the level, not "the
    // other one" of what is now current (Nov 2: two pages of an upload were left unread this way).
    const { Chat, sent } = fakeChat(n => (n === 1 || n === 2 ? 20 : 0), fields => 'thinkingBudget' in fields);
    const clients = buildVertexTasks(config, buildTaskSpecs(config), 'example.invalid', Chat, Chat);

    const results = await Promise.allSettled([1, 2, 3].map(() => clients.page.invoke([])));

    expect(results.map(r => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    expect(sent.filter(s => s === 'budget')).toHaveLength(3);
    expect(sent.filter(s => s === 'level')).toHaveLength(3);
  });

  it('remembers the setting for each task on its own: a page that needs the level does not move the text tasks off the budget', async () => {
    // A page (an image) refuses the budget; continuation (text) refuses the level. Each keeps what worked for it.
    const { Chat, sent } = fakeChat(() => 0, fields => ('thinkingBudget' in fields) === (fields.maxOutputTokens === 4096));
    const clients = buildVertexTasks(config, buildTaskSpecs(config), 'example.invalid', Chat, Chat);

    await clients.page.invoke([]);
    sent.length = 0;
    await clients.continuation.invoke([]);
    await clients.page.invoke([]);

    expect(sent).toEqual(['budget', 'level']);
  });
});

describe('thinking for extraction', () => {
  /** A stand-in that records the thinking setting of each request and refuses the level when told to. */
  function recording(refuseLevel: boolean, answer: () => unknown = () => ({ raw: { usage_metadata: { input_tokens: 1200, output_tokens: 300 }, response_metadata: { finishReason: 'STOP' } }, parsed: { title: 'T' } })) {
    const sent: Array<Record<string, unknown>> = [];
    class Chat {
      constructor(private readonly fields: Record<string, unknown>) {}
      withStructuredOutput() {
        const fields = this.fields;
        return { invoke: async () => {
          sent.push({ ...(fields.maxOutputTokens === 2048 ? { thinkingLevel: fields.thinkingLevel, thinkingBudget: fields.thinkingBudget } : {}) });
          if (refuseLevel && 'thinkingLevel' in fields) throw new Error('Request failed with status code 400');
          return answer();
        } };
      }
    }
    return { Chat: Chat as never, sent };
  }

  it('lets extraction think a little, so a long answer keeps its room, and falls back to a small budget where the level is refused', async () => {
    const one = recording(false);
    await buildVertexTasks(config, buildTaskSpecs(config), 'example.invalid', one.Chat, one.Chat).extraction.invoke([]);
    expect(one.sent).toEqual([{ thinkingLevel: 'LOW', thinkingBudget: undefined }]);
    const two = recording(true);
    await buildVertexTasks(config, buildTaskSpecs(config), 'example.invalid', two.Chat, two.Chat).extraction.invoke([]);
    expect(two.sent).toEqual([{ thinkingLevel: 'LOW', thinkingBudget: undefined }, { thinkingLevel: undefined, thinkingBudget: 1024 }]);
  });

  it('reports the tokens the provider counted, and says a reply that did not parse is incomplete, with why it ended', async () => {
    const reported: unknown[] = [];
    const ok = recording(false);
    const result = await buildVertexTasks(config, buildTaskSpecs(config), 'example.invalid', ok.Chat, ok.Chat).extraction.invoke([], { configurable: { onUsage: (u: unknown) => reported.push(u) } });
    expect(result).toEqual({ title: 'T' });
    expect(reported).toEqual([{ inputTokens: 1200, outputTokens: 300, finish: 'STOP' }]);
    const cut = recording(false, () => ({ raw: { usage_metadata: { input_tokens: 900, output_tokens: 2048 }, response_metadata: { finishReason: 'MAX_TOKENS' } }, parsed: null }));
    const err = await buildVertexTasks(config, buildTaskSpecs(config), 'example.invalid', cut.Chat, cut.Chat).extraction.invoke([], { configurable: { onUsage: (u: unknown) => reported.push(u) } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OutputParserException);
    expect(err).toMatchObject({ finish: 'MAX_TOKENS' });
    expect(reported.at(-1)).toEqual({ inputTokens: 900, outputTokens: 2048, finish: 'MAX_TOKENS' });
  });
});

describe('the room a call asks for', () => {
  /** A stand-in that records what each request was made with: the client's own cap, and the cap given with the call. */
  function recordingChat() {
    const sent: Array<{ built: unknown; called: unknown }> = [];
    class Chat {
      constructor(private readonly fields: Record<string, unknown>) {}
      withStructuredOutput() {
        const fields = this.fields;
        return {
          invoke: async (_input: unknown, options?: { maxOutputTokens?: number }) => {
            sent.push({ built: fields.maxOutputTokens, called: options?.maxOutputTokens });
            return { raw: { usage_metadata: { input_tokens: 10, output_tokens: 5 }, response_metadata: { finishReason: 'STOP' } }, parsed: { title: 'x' } };
          },
        };
      }
    }
    return { Chat: Chat as never, sent };
  }

  it('is sent with the call when it is lower than the task’s cap, and never raises it', async () => {
    const { Chat, sent } = recordingChat();
    const clients = buildVertexTasks(config, buildTaskSpecs(config), 'example.invalid', Chat, Chat);

    await clients.extraction.invoke([], { configurable: { maxTokens: 700 } });
    await clients.extraction.invoke([]);
    await clients.extraction.invoke([], { configurable: { maxTokens: 2048 } });
    await clients.extraction.invoke([], { configurable: { maxTokens: 50_000 } });

    expect(sent).toEqual([
      { built: 2048, called: 700 },
      { built: 2048, called: undefined },
      { built: 2048, called: undefined },
      { built: 2048, called: undefined },
    ]);
  });

  it('goes with the second way of turning thinking off too, when the first is refused', async () => {
    const sent: Array<{ way: string; called: unknown }> = [];
    class Chat {
      constructor(private readonly fields: Record<string, unknown>) {}
      withStructuredOutput() {
        const fields = this.fields;
        return {
          invoke: async (_input: unknown, options?: { maxOutputTokens?: number }) => {
            sent.push({ way: 'thinkingBudget' in fields ? 'budget' : 'level', called: options?.maxOutputTokens });
            if (sent.length === 1) throw new Error('Request failed with status code 400');
            return { raw: { usage_metadata: { input_tokens: 10, output_tokens: 5 }, response_metadata: { finishReason: 'STOP' } }, parsed: { title: 'x' } };
          },
        };
      }
    }
    const clients = buildVertexTasks(config, buildTaskSpecs(config), 'example.invalid', Chat as never, Chat as never);

    await clients.extraction.invoke([], { configurable: { maxTokens: 700 } });

    expect(sent.map(s => s.called)).toEqual([700, 700]);
    expect(new Set(sent.map(s => s.way)).size).toBe(2);
  });
});
