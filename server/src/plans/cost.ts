import { pricesOf } from './fair-use.js';
import type { RelayTask } from 'spine-core/billing/plans.js';

/**
 * What an account's AI use costs (SECURITY.md **M-45**), in euros, from what the provider counted: the tokens that went in (a page image included) and came out (what the
 * model thought included), each at the price of the model that was asked (`prices` in the fair-use file, the default pair for a model it does not name). The relay keeps no
 * content, so this is the one measure it has of a call, kept as numbers by the month and by kind of work (`FAMILIES`), and what the one ceiling in euros
 * (`plans/gate.ts`), the operator's alerts and the usage report read. Where the provider did not say (a stand-in model, the embedder), the tokens are estimated from the bytes
 * of the request and the answer: about four bytes a token, which is near for text and far off for an image, which is why the provider's count is taken where it is given.
 */
export const BYTES_PER_TOKEN = 4;
/** What the response's headers are of the bytes written for it, taken off before they are counted as tokens. */
const HEADER_BYTES = 200;

/** The kinds of work a cost is kept by: reading an upload, sorting documents (grouping and joining them), questions, translation, help with using Spine and the desk. */
export type Family = 'reading' | 'sorting' | 'chat' | 'translation' | 'help' | 'desk';
export const FAMILY_OF: Record<RelayTask, Family> = {
  continuation: 'reading', extraction: 'reading', page: 'reading', pageThinking: 'reading', stamps: 'reading', summary: 'reading', embed: 'reading',
  grouping: 'sorting', linking: 'sorting',
  translation: 'translation', titles: 'translation', chat: 'chat', agent: 'chat', help: 'help', desk: 'desk',
};
/** Every kind, and those an account's own ceiling in euros counts (help has its own, and the desk is the service's). */
export const FAMILIES: Family[] = ['reading', 'sorting', 'chat', 'translation', 'help', 'desk'];
export const ACCOUNT_FAMILIES: Family[] = ['reading', 'sorting', 'chat', 'translation'];

/** What help with using Spine cost an account in a month, as the provider counted it: held to its own ceiling (D22), never to the one reading draws on. */
export const helpEuroKey = (month: string): string => `${month}:eur:help`;

export const tokensOf = (bytes: number): number => Math.max(0, Math.round(bytes / BYTES_PER_TOKEN));

/** Millionths of a euro for a call: the provider's tokens at the model's price, or, with none given, the bytes sent and answered as tokens. */
export function microEuros(call: { inBytes: number; outBytes: number; model?: string | null; usage?: { inputTokens: number; outputTokens: number } }): { tokens: number; micro: number; measured: boolean } {
  const tin = call.usage ? call.usage.inputTokens : tokensOf(call.inBytes);
  const tout = call.usage ? call.usage.outputTokens : tokensOf(Math.max(0, call.outBytes - HEADER_BYTES));
  const { inputPerMillionEur, outputPerMillionEur } = pricesOf(call.model);
  return { tokens: tin + tout, micro: Math.round(tin * inputPerMillionEur + tout * outputPerMillionEur), measured: !!call.usage };
}

/** The keys an account's estimated cost and tokens are counted under (`ai_usage.period`), by the month and the kind of work. */
export const costKey = (family: Family, month: string): string => `${month}:cost:${family}`;
export const tokenKey = (family: Family, month: string): string => `${month}:tokens:${family}`;

/** The account id the whole instance's estimated cost of a month is counted under (`ai_usage.user_id`, which holds no foreign key): one count for all, beside each account's own. */
export const INSTANCE = '__instance__';
export const instanceCostKey = (month: string): string => `${month}:cost:all`;

/**
 * What the ceiling in euros counts: the account's cost in the month **as the provider counted it**, from the first call measured that way. The `costKey` counts of the months
 * before were estimated from the size of each request, which for a page image is a hundred times too many tokens, and a ceiling read from them refused accounts that had read
 * a few hundred pages (it did, for an hour). Reports and alerts read both.
 */
export const euroKey = (month: string): string => `${month}:eur`;

/** What the readers of an account's share links cost in a month (the household's, under the account that pays, on a plan with seats): held to a ceiling of its own, never to the one the owner's reading draws on (S-124). */
export const readersEuroKey = (month: string): string => `${month}:eur:readers`;

/** The plan's pool of the month's cost, under the account that pays: what a plan with seats is held to for the household. */
export const poolCostKey = (month: string): string => `pool:${month}:cost:all`;
