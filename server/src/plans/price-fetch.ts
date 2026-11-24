import { bnrRate } from 'spine-billing/invoicing/bnr.js';
import { logger } from 'spine-core/logger.js';

/**
 * What a model costs, read from each provider's own public price page, so the cost estimate (`cost.ts`) follows the provider's list and nobody types a number from a web page. It is only
 * ever **proposed**: the admin page shows the old and the new price side by side and an administrator applies one (`routes/admin-ai.ts`), because the euro ceilings are
 * made of these numbers. A page that changed shape gives no price rather than a wrong one, and says so.
 *
 * - **Anthropic** publishes a markdown table of the models with a price per million tokens in dollars.
 * - **Google (Vertex AI)** publishes an HTML page with several tables (standard, priority, batch, …); the **first** table that names a model is the standard one. A model may have two rows, a
 *   price "through" a date and one "starting" a date; the one in force today is taken. A **non-global** price is the one that applies (Spine refuses the global endpoint, so that a
 *   request is handled in the region stated: `core/src/config.ts`), and the global one only where the page gives no other.
 * The prices are in dollars; the estimate is in euros, converted at the National Bank's rate of the day.
 */
export interface FetchedPrice {
  provider: 'anthropic' | 'vertex';
  /** The model's name as the page gives it ("Gemini 3.5 Flash"). */
  name: string;
  /** What the model id is made of: the id of a Gemini model, the id without its date for a Claude one (`claude-haiku-4-5`, which `claude-haiku-4-5-20251001` begins with). */
  idStem: string;
  inputUsd: number;
  outputUsd: number;
}

const usd = (text: string | undefined): number | null => {
  const m = /^\$\s*([0-9]+(?:\.[0-9]+)?)(?:\s*\/\s*MTok)?\*?$/.exec((text ?? '').trim());
  return m ? Number(m[1]) : null;
};

/** The id a model of this name is asked for by. */
const stemOf = (provider: FetchedPrice['provider'], name: string): string => {
  const plain = name.replace(/\([^)]*\)/g, '').replace(/[*†]/g, '').trim().toLowerCase().replace(/\s+/g, '-');
  return provider === 'anthropic' ? plain.replace(/\./g, '-') : plain;
};

/** The table of "Model pricing" on Anthropic's page: a row is `| Claude Haiku 4.5 | $1 / MTok | … | $5 / MTok |`, the input first and the output last. */
export function parseAnthropic(markdown: string): FetchedPrice[] {
  const out: FetchedPrice[] = [];
  const seen = new Set<string>();
  let inTable = false;
  for (const line of markdown.split('\n')) {
    if (/^##\s+Model pricing/i.test(line)) { inTable = true; continue; }
    if (inTable && /^##\s/.test(line)) break; // the next section: later tables are other things (batch, long context, tools)
    if (!inTable || !line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map(c => c.replace(/<sup>.*?<\/sup>/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim());
    if (cells.length < 3 || !/^Claude /.test(cells[0]!)) continue;
    const input = usd(cells[1]);
    const output = usd(cells[cells.length - 1]);
    if (input === null || output === null) continue;
    const name = cells[0]!.replace(/\([^)]*\)/g, '').trim();
    const idStem = stemOf('anthropic', name);
    if (seen.has(idStem)) continue;
    seen.add(idStem);
    out.push({ provider: 'anthropic', name, idStem, inputUsd: input, outputUsd: output });
  }
  return out;
}

const DAYS = ['', 'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** "through December 31, 2026" or "starting January 1, 2027" as the day it names (a day, in UTC), or null. */
function windowOf(text: string): { kind: 'through' | 'starting'; day: string } | null {
  const m = /^(through|starting)\s+([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/i.exec(text.trim());
  const month = m ? DAYS.indexOf(m[2]!.toLowerCase()) : -1;
  if (!m || month < 1) return null;
  return { kind: m[1]!.toLowerCase() as 'through' | 'starting', day: `${m[4]}-${String(month).padStart(2, '0')}-${String(Number(m[3])).padStart(2, '0')}` };
}

/** The page as a list of its texts, in order. */
function tokensOf(html: string): string[] {
  const text = html.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  return text.split('\n').map(t => t.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/**
 * The standard table of Google's page. A model's row starts with its name, then (where it has two prices) the window it is in force in, then "Input …", with the price for each of the
 * global and the non-global endpoints, then "Text output …" the same. Read from the first row of each model (and window) only: the tables after the standard one are other tiers.
 * `today` (a day) picks, of a model's two windows, the one in force.
 */
export function parseVertex(html: string, today: string): FetchedPrice[] {
  const toks = tokensOf(html);
  const rows = new Map<string, { name: string; window: ReturnType<typeof windowOf>; input: number; output: number }>();
  for (let i = 0; i < toks.length; i++) {
    const head = /^(Gemini [0-9][A-Za-z0-9. -]*?)\s*\*?$/.exec(toks[i]!);
    if (!head) continue;
    let j = i + 1;
    const window = windowOf(toks[j] ?? '');
    if (window) j++;
    if (!/^Input\b/.test(toks[j] ?? '')) continue;
    // The prices run to the next row's name: input (global, then non-global), then text output (the same).
    let end = j + 1;
    while (end < toks.length && !/^Gemini [0-9]/.test(toks[end]!)) end++;
    const body = toks.slice(j, end);
    const outputAt = body.findIndex(t => /^Text output\b/.test(t));
    if (outputAt < 0) continue;
    const pick = (part: string[]): number | null => {
      const regional = part.findIndex(t => t === 'Non-global');
      const global = part.findIndex(t => t === 'Global' || t.startsWith('Global'));
      const from = regional >= 0 ? regional : global;
      if (from < 0) return null;
      for (const t of part.slice(from + 1)) { const v = usd(t); if (v !== null) return v; if (/^(Global|Non-global)/.test(t)) break; }
      return null;
    };
    const input = pick(body.slice(0, outputAt));
    const output = pick(body.slice(outputAt));
    if (input === null || output === null) continue;
    const key = `${head[1]!.trim()}|${window?.kind ?? ''}`;
    if (!rows.has(key)) rows.set(key, { name: head[1]!.trim(), window, input, output });
  }
  const out: FetchedPrice[] = [];
  for (const name of new Set([...rows.values()].map(r => r.name))) {
    const mine = [...rows.values()].filter(r => r.name === name);
    // Two windows: a price "through" a day applies up to it, one "starting" a day from it. One row alone is the price.
    const inForce = mine.find(r => r.window?.kind === 'through' && today <= r.window.day) ?? mine.find(r => r.window?.kind === 'starting' && today >= r.window.day) ?? mine.find(r => !r.window);
    if (inForce) out.push({ provider: 'vertex', name, idStem: stemOf('vertex', name), inputUsd: inForce.input, outputUsd: inForce.output });
  }
  return out;
}

export const SOURCES = {
  anthropic: 'https://platform.claude.com/docs/en/about-claude/pricing.md',
  vertex: 'https://cloud.google.com/vertex-ai/generative-ai/pricing?hl=en',
} as const;
const MAX_BYTES = 8 * 1024 * 1024;

async function pageOf(url: string, fetcher: typeof fetch): Promise<string> {
  const res = await fetcher(url, { headers: { 'user-agent': 'spine-price-check', accept: 'text/html,text/markdown' }, signal: AbortSignal.timeout(25_000), redirect: 'follow' });
  if (!res.ok) throw new Error(`the page answered ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error('the page is larger than expected');
  return text;
}

export interface FetchedAll {
  prices: FetchedPrice[];
  problems: string[];
  /** Each page that was read, as lines of its text, for a model to read where the parser found nothing (`excerptFor`). */
  pages: Partial<Record<FetchedPrice['provider'], string[]>>;
}

/** A page as lines of text: the markdown as it is, the HTML as the texts between its tags. */
export function linesOf(provider: FetchedPrice['provider'], raw: string): string[] {
  return provider === 'vertex' ? tokensOf(raw) : raw.split('\n').map(l => l.trim()).filter(Boolean);
}

/** How a model's id is written on a page: its words in order, with spaces, dashes or dots between them (`gemini-3.5-flash`, "Gemini 3.5 Flash"; `claude-haiku-4-5-20251001`, "Claude Haiku 4.5"). */
export function nameOf(model: string): RegExp {
  // Each part of the id, its dots free to be written as a dot, a space or a dash; a model whose name goes on (Flash-Lite, a preview) is another model.
  const words = model.replace(/-\d{8}$/, '').split('-').filter(Boolean).map(w => w.split('.').map(escape).join('[.\\s-]'));
  return new RegExp(`\\b${words.join('[\\s.-]*')}\\b(?![\\s-]*(lite|cyber|preview))`, 'i');
}
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The lines of a page around where a model is named: the first few places, from a line before to forty after, where its prices are when it has any. Bounded, so what is sent to
 * a model is a few thousand characters of a public page, never the whole of it. Empty where the page does not name the model.
 */
export function excerptFor(lines: string[], model: string, max = 6000): string {
  const name = nameOf(model);
  const parts: string[] = [];
  let length = 0;
  for (let i = 0; i < lines.length && parts.length < 4 && length < max; i++) {
    if (!name.test(lines[i]!)) continue;
    const part = lines.slice(Math.max(0, i - 1), i + 40).join('\n');
    parts.push(part);
    length += part.length;
    i += 40;
  }
  return parts.join('\n---\n').slice(0, max);
}

/** Whether a page's text names this amount of dollars as a price ("$1.65", "$9.90", "$3 / MTok"): what keeps a number a model read to one the page says. */
export function mentions(text: string, usd: number): boolean {
  if (!Number.isFinite(usd) || usd <= 0) return false;
  const [whole, frac = ''] = String(usd).split('.');
  // 9.9 is written "$9.90"; 3 may be "$3" or "$3.00", and is not the start of "$3.75".
  const pattern = frac ? `\\$\\s*${whole}\\.${frac}0*(?!\\d)` : `\\$\\s*${whole}(?:\\.0+)?(?![\\d.])`;
  return new RegExp(pattern).test(text);
}

/** Both pages. One that cannot be read, or that holds no price, is a problem said, and the other still gives its prices. */
export async function fetchPrices(today: string, fetcher: typeof fetch = fetch): Promise<FetchedAll> {
  const prices: FetchedPrice[] = [];
  const problems: string[] = [];
  const pages: FetchedAll['pages'] = {};
  for (const [provider, parse] of [['anthropic', (t: string) => parseAnthropic(t)], ['vertex', (t: string) => parseVertex(t, today)]] as const) {
    try {
      const raw = await pageOf(SOURCES[provider], fetcher);
      pages[provider] = linesOf(provider, raw);
      const found = parse(raw);
      if (found.length === 0) problems.push(`${provider}: the price page was read but no price was found in it; its layout may have changed`);
      prices.push(...found);
    } catch (err) {
      problems.push(`${provider}: ${err instanceof Error ? err.message : String(err)}`);
      logger.warn('a price page could not be read', { provider, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return { prices, problems, pages };
}

/** Euros for a dollar, at the National Bank's rates of the day (lei for each), or null where they cannot be had. */
export async function eurPerUsd(rateOf: typeof bnrRate = bnrRate, now = Date.now()): Promise<number | null> {
  try { return (await rateOf('USD', fetch, now)) / (await rateOf('EUR', fetch, now)); } catch { return null; }
}

export interface Proposal {
  model: string;
  provider: string;
  /** The name the provider's page gives it. */
  name: string;
  inputPerMillionEur: number;
  outputPerMillionEur: number;
  inputUsd: number;
  outputUsd: number;
  /** The euro for a dollar the prices were converted at. */
  rate: number;
  /** `page` where the parser read it, `model` where the page's layout gave the parser nothing and the relay's model read it (every number found on the page). */
  source: 'page' | 'model';
}
const round = (n: number): number => Math.round(n * 10_000) / 10_000;

/** The proposals for the models in use: a model is found by its id (Gemini exactly; Claude by its stem, with or without the date a version carries). Models the pages do not list get none. */
export function proposalsFor(models: Array<{ provider: string; model: string }>, fetched: FetchedPrice[], rate: number): Proposal[] {
  const out: Proposal[] = [];
  for (const { provider, model } of models) {
    const match = fetched.find(f => f.provider === provider && (f.idStem === model || (provider === 'anthropic' && new RegExp(`^${f.idStem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(-\\d{8})?$`).test(model))));
    if (!match) continue;
    out.push({ model, provider, name: match.name, inputPerMillionEur: round(match.inputUsd * rate), outputPerMillionEur: round(match.outputUsd * rate), inputUsd: match.inputUsd, outputUsd: match.outputUsd, rate: round(rate), source: 'page' });
  }
  return out;
}
