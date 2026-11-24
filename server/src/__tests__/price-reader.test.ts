import { describe, expect, it } from 'vitest';
import { RunnableLambda } from '@langchain/core/runnables';
import type { BaseMessage } from '@langchain/core/messages';
import { priceQuestion, readPrices } from '../relay/price-reader.js';

/** A price page read by the relay's model: what it is asked, and what of its answer is taken. */
const question = { provider: 'vertex', models: ['gemini-3.5-flash', 'gemini-3.7-flash'], excerpt: 'Gemini 3.5 Flash\nInput\nNon-global\n$1.65\nText output\nNon-global\n$9.90', today: '2026-11-23' };
const answering = (content: unknown, seen: BaseMessage[][] = []) => RunnableLambda.from(async (messages: BaseMessage[]) => { seen.push(messages); return { content }; });

describe('reading a price page with the relay’s model', () => {
  it('asks for the standard, non-global price in force on the day, of the models named, with the excerpt, and takes the JSON it answers', async () => {
    const seen: BaseMessage[][] = [];
    const got = await readPrices(answering('Here: {"prices":[{"model":"gemini-3.5-flash","input_usd":1.65,"output_usd":9.9}]}', seen) as never, question);
    expect(got).toEqual([{ model: 'gemini-3.5-flash', inputUsd: 1.65, outputUsd: 9.9 }]);
    const sent = seen[0]!.map(m => String(m.content)).join('\n');
    for (const said of ['non-global', 'pay-as-you-go', 'in force on the day', 'gemini-3.5-flash, gemini-3.7-flash', 'Day: 2026-11-23', '$9.90']) expect(sent).toContain(said);
  });

  it('drops a model it was not asked about, and takes nothing from an answer that is not the JSON asked for', async () => {
    expect(await readPrices(answering('{"prices":[{"model":"gemini-9","input_usd":1,"output_usd":2},{"model":"gemini-3.7-flash","input_usd":0.825,"output_usd":4.125}]}') as never, question))
      .toEqual([{ model: 'gemini-3.7-flash', inputUsd: 0.825, outputUsd: 4.125 }]);
    for (const content of ['no prices here', '{"prices":"none"}', '{"prices":[{"model":"gemini-3.5-flash","input_usd":-1,"output_usd":2}]}', '{not json}', [{ type: 'text', text: '{"prices":[]}' }]]) {
      expect(await readPrices(answering(content) as never, question)).toEqual([]);
    }
  });

  it('is asked only with an excerpt of the expected shape', () => {
    expect(priceQuestion.safeParse(question).success).toBe(true);
    expect(priceQuestion.safeParse({ ...question, provider: 'openai' }).success).toBe(false);
    expect(priceQuestion.safeParse({ ...question, models: ['a b'] }).success).toBe(false);
    expect(priceQuestion.safeParse({ ...question, excerpt: 'x'.repeat(30_001) }).success).toBe(false);
    expect(priceQuestion.safeParse({ ...question, models: [] }).success).toBe(false);
  });
});
