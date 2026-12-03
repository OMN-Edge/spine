import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import type { BaseLanguageModelInput } from '@langchain/core/language_models/base';
import type { Runnable } from '@langchain/core/runnables';
import { z } from 'zod';
import { MODEL_ID } from './ai-models.js';

/**
 * A provider's public price page read by the relay's own model, where the page's layout gave Spine's parser nothing (`plans/price-fetch.ts`): asked of the relay because it alone
 * calls a model, by the operator's page only (`/v1/check` with `prices`). The excerpt is a few thousand characters of a public page, never anything of a person's. What the model
 * answers is only believed where the server finds each number on the page next to the model's name; even then it is a proposal an administrator applies.
 */
export interface PriceQuestion { provider: string; models: string[]; excerpt: string; today: string }
export const priceQuestion = z.object({
  provider: z.enum(['vertex', 'anthropic']),
  models: z.array(z.string().regex(MODEL_ID)).min(1).max(8),
  excerpt: z.string().min(1).max(30_000),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
const answer = z.object({ prices: z.array(z.object({ model: z.string(), input_usd: z.number().positive().max(10_000), output_usd: z.number().positive().max(10_000) })).max(8) });
export type ModelPrice = { model: string; inputUsd: number; outputUsd: number };

const INSTRUCTIONS = [
  'You read an excerpt of a model provider’s public price page.',
  'For each model id you are given, find the price in US dollars per one million tokens, for standard pay-as-you-go use (not batch, flex, priority or provisioned), of text input and of text output (output includes reasoning).',
  'Where the page gives a global and a non-global (regional) price, take the non-global one. Where a price is dated, take the one in force on the day given.',
  'Copy the numbers as the page writes them. Leave out a model the excerpt does not price.',
  'Answer with JSON only, in this shape: {"prices":[{"model":"<id>","input_usd":<number>,"output_usd":<number>}]}',
].join(' ');

/** Asks `chat` (the relay's model, as a plain chat model) for the prices; the models it answers for that were not asked about are dropped. */
export async function readPrices(chat: Runnable<BaseLanguageModelInput, unknown>, question: PriceQuestion, signal?: AbortSignal): Promise<ModelPrice[]> {
  const reply = await chat.invoke([
    new SystemMessage(INSTRUCTIONS),
    new HumanMessage(`Provider: ${question.provider}\nDay: ${question.today}\nModel ids: ${question.models.join(', ')}\n\nExcerpt:\n${question.excerpt}`),
  ], { signal });
  const content = (reply as { content?: unknown }).content;
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map(c => (typeof c === 'string' ? c : (c as { text?: unknown }).text ?? '')).join('') : '';
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { return []; }
  const read = answer.safeParse(parsed);
  if (!read.success) return [];
  return read.data.prices.filter(p => question.models.includes(p.model)).map(p => ({ model: p.model, inputUsd: p.input_usd, outputUsd: p.output_usd }));
}
