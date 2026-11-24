import { describe, expect, it } from 'vitest';
import { eurPerUsd, excerptFor, fetchPrices, linesOf, mentions, nameOf, parseAnthropic, parseVertex, proposalsFor } from '../plans/price-fetch.js';

/** The prices read from the providers' public pages: what each page's layout gives, which row of a model is the one in force, and that a page that changed gives nothing rather than a wrong price. */
const ANTHROPIC = `# Pricing

## Model pricing

The following table shows pricing for all Claude models:

| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Claude Sonnet 5.5 | $3 / MTok | $3.75 / MTok | $6 / MTok | $0.30 / MTok<sup>1</sup> | $15 / MTok |
| Claude Haiku 4.5 | $1 / MTok | $1.25 / MTok | $2 / MTok | $0.10 / MTok | $5 / MTok |
| Claude Opus 4.1 ([deprecated](https://example.test/x)) | $15 / MTok | $18.75 / MTok | $30 / MTok | $1.50 / MTok | $75 / MTok |

## Batch processing

| Model | Batch input | Batch output |
| :---- | :---- | :---- |
| Claude Haiku 4.5 | $0.50 / MTok | $2.50 / MTok |
`;

/** A page as Google lays it out: a table of rows, each a name, (for some) the window it is in force, then input and output with a global and a non-global price; a later table repeats the models at other prices. */
const row = (name: string, win: string | null, inG: string, inN: string, outG: string, outN: string) => `
  <tr><td>${name}</td>${win ? `<td>${win}</td>` : ''}</tr>
  <tr><td>Input (text, image, video, audio)</td></tr>
  <tr><td>Global</td><td>${inG}</td><td>${inG}</td><td>$0.15</td></tr>
  <tr><td>Non-global</td><td>*</td><td>${inN}</td><td>${inN}</td></tr>
  <tr><td>Text output (response and reasoning)</td></tr>
  <tr><td>Global</td><td>${outG}</td><td>${outG}</td><td>N/A</td></tr>
  <tr><td>Non-global</td><td>*</td><td>${outN}</td><td>${outN}</td></tr>`;
const VERTEX = `<html><head><script>var x = "Gemini 9 Fake";</script></head><body><table>
  ${row('Gemini 3.5 Flash', null, '$1.50', '$1.65', '$9.00', '$9.90')}
  ${row('Gemini 3.5 Flash-Lite', null, '$0.30', '$0.33', '$2.50', '$2.75')}
  ${row('Gemini 3.7 Flash *', 'through December 31, 2026', '$0.75', '$0.825', '$3.75', '$4.125')}
  ${row('Gemini 3.7 Flash', 'starting January 1, 2027', '$1.50', '$1.65', '$7.50', '$8.25')}
</table><h2>Priority</h2><table>
  ${row('Gemini 3.5 Flash', null, '$2.70', '$2.97', '$16.20', '$17.82')}
</table></body></html>`;

describe('Anthropic’s page', () => {
  it('gives the input and the output price of each model of the first table, with a model named by its stem, and nothing from the tables after it', () => {
    const found = parseAnthropic(ANTHROPIC);
    expect(found.map(f => [f.idStem, f.inputUsd, f.outputUsd])).toEqual([['claude-sonnet-5-5', 3, 15], ['claude-haiku-4-5', 1, 5], ['claude-opus-4-1', 15, 75]]);
  });

  it('gives nothing where the table is not there', () => {
    expect(parseAnthropic('# Pricing\n\nSee our new pricing page.')).toEqual([]);
    expect(parseAnthropic('## Model pricing\n\n| Model | Price |\n| --- | --- |\n| Claude Haiku | free |')).toEqual([]);
  });
});

describe('Google’s page', () => {
  it('gives the non-global price of a model, from the first table that names it, and not the other tiers’, nor a script’s', () => {
    const found = parseVertex(VERTEX, '2026-11-23');
    expect(found.find(f => f.idStem === 'gemini-3.5-flash')).toMatchObject({ inputUsd: 1.65, outputUsd: 9.9 });
    expect(found.find(f => f.idStem === 'gemini-3.5-flash-lite')).toMatchObject({ inputUsd: 0.33, outputUsd: 2.75 });
    expect(found.some(f => f.name.includes('Fake'))).toBe(false);
  });

  it('takes of a model with two windows the one in force on the day: the price through a date until it, the one starting a date from it', () => {
    const at = (day: string) => parseVertex(VERTEX, day).find(f => f.idStem === 'gemini-3.7-flash');
    expect(at('2026-11-23')).toMatchObject({ inputUsd: 0.825, outputUsd: 4.125 });
    expect(at('2026-12-31')).toMatchObject({ inputUsd: 0.825 });
    expect(at('2027-01-01')).toMatchObject({ inputUsd: 1.65, outputUsd: 8.25 });
  });

  it('falls back to the global price where the page gives no other, and gives nothing for a row it cannot read', () => {
    const only = `<table><tr><td>Gemini 3.5 Flash</td></tr><tr><td>Input (text)</td></tr><tr><td>Global</td><td>$1.50</td></tr><tr><td>Text output</td></tr><tr><td>Global</td><td>$9.00</td></tr></table>`;
    expect(parseVertex(only, '2026-11-23')).toMatchObject([{ idStem: 'gemini-3.5-flash', inputUsd: 1.5, outputUsd: 9 }]);
    const broken = `<table><tr><td>Gemini 3.5 Flash</td></tr><tr><td>Input (text)</td></tr><tr><td>Call us</td></tr><tr><td>Text output</td></tr><tr><td>Call us</td></tr></table>`;
    expect(parseVertex(broken, '2026-11-23')).toEqual([]);
    expect(parseVertex('<html>no prices here</html>', '2026-11-23')).toEqual([]);
  });
});

describe('what is proposed', () => {
  const fetched = [...parseAnthropic(ANTHROPIC), ...parseVertex(VERTEX, '2026-11-23')];
  it('is the price of each model in use in euros at the day’s rate, found by its id: a Gemini model exactly and a Claude one with or without the date of its version', () => {
    const got = proposalsFor([
      { provider: 'vertex', model: 'gemini-3.5-flash' }, { provider: 'anthropic', model: 'claude-haiku-4-5-20251001' }, { provider: 'anthropic', model: 'claude-haiku-4-5' },
      { provider: 'vertex', model: 'gemini-3.5' }, { provider: 'anthropic', model: 'claude-haiku-4-50' },
    ], fetched, 0.9);
    expect(got.map(p => [p.model, p.inputPerMillionEur, p.outputPerMillionEur])).toEqual([['gemini-3.5-flash', 1.485, 8.91], ['claude-haiku-4-5-20251001', 0.9, 4.5], ['claude-haiku-4-5', 0.9, 4.5]]);
    // A model another provider has under that name is not matched.
    expect(proposalsFor([{ provider: 'anthropic', model: 'gemini-3.5-flash' }], fetched, 1)).toEqual([]);
  });

  it('has the euro for a dollar from the National Bank’s two rates, and none where they cannot be had', async () => {
    expect(await eurPerUsd((async (c: string) => (c === 'USD' ? 4.5 : 5)) as never)).toBeCloseTo(0.9, 6);
    expect(await eurPerUsd((async () => { throw new Error('no rate'); }) as never)).toBeNull();
  });
});

describe('reading the pages', () => {
  const serve = (pages: Record<string, { status: number; body: string }>) => (async (url: string) => {
    const page = Object.entries(pages).find(([k]) => String(url).includes(k))?.[1] ?? { status: 404, body: '' };
    return new Response(page.body, { status: page.status });
  }) as unknown as typeof fetch;

  it('gives both pages’ prices, and says of a page that could not be read, or has no price in it, which and why, while the other still gives its own', async () => {
    const both = await fetchPrices('2026-11-23', serve({ 'platform.claude.com': { status: 200, body: ANTHROPIC }, 'cloud.google.com': { status: 200, body: VERTEX } }));
    expect(both.problems).toEqual([]);
    expect(both.prices.map(p => p.provider)).toContain('anthropic');
    expect(both.prices.map(p => p.provider)).toContain('vertex');
    const down = await fetchPrices('2026-11-23', serve({ 'platform.claude.com': { status: 500, body: 'x' }, 'cloud.google.com': { status: 200, body: VERTEX } }));
    expect(down.problems).toEqual([expect.stringContaining('anthropic: the page answered 500')]);
    expect(down.prices.some(p => p.provider === 'vertex')).toBe(true);
    const changed = await fetchPrices('2026-11-23', serve({ 'platform.claude.com': { status: 200, body: ANTHROPIC }, 'cloud.google.com': { status: 200, body: '<html>a new layout</html>' } }));
    expect(changed.problems).toEqual([expect.stringContaining('vertex: the price page was read but no price was found')]);
  });
});

describe('what a model is given to read where the parser found nothing', () => {
  it('finds a model by its name as a page writes it, and not another model whose name goes on', () => {
    expect(nameOf('gemini-3.5-flash').test('Gemini 3.5 Flash')).toBe(true);
    expect(nameOf('gemini-3.5-flash').test('Gemini 3.5 Flash-Lite')).toBe(false);
    expect(nameOf('gemini-3.5-flash').test('Gemini 3.5 Flash Preview')).toBe(false);
    expect(nameOf('gemini-3.5-flash').test('Gemini 3.15 Flash')).toBe(false);
    expect(nameOf('claude-haiku-4-5-20251001').test('Claude Haiku 4.5')).toBe(true);
    expect(nameOf('claude-haiku-4-5-20251001').test('Claude Haiku 4')).toBe(false);
  });

  it('is the lines around where the page names the model, bounded, and nothing where it does not name it', () => {
    const lines = linesOf('vertex', VERTEX);
    const excerpt = excerptFor(lines, 'gemini-3.5-flash');
    expect(excerpt).toContain('Gemini 3.5 Flash');
    expect(excerpt).toContain('$1.65');
    expect(excerpt.length).toBeLessThanOrEqual(6000);
    expect(excerptFor(lines, 'gemini-9-ultra')).toBe('');
    expect(excerptFor(Array.from({ length: 5000 }, (_, i) => (i % 50 === 0 ? 'Gemini 3.5 Flash' : `$${i}.00 line ${'x'.repeat(80)}`)), 'gemini-3.5-flash').length).toBeLessThanOrEqual(6000);
  });

  it('keeps a number only where the page writes it as a price: trailing noughts as written, and not the start of another number', () => {
    const page = 'Input $1.65 per MTok · Output $9.90 · Cache $3 / MTok';
    expect(mentions(page, 1.65)).toBe(true);
    expect(mentions(page, 9.9)).toBe(true);
    expect(mentions(page, 3)).toBe(true);
    expect(mentions(page, 1.6)).toBe(false);
    expect(mentions(page, 9)).toBe(false);
    expect(mentions(page, 0.65)).toBe(false);
    expect(mentions('costs 1.65', 1.65)).toBe(false); // a price is in dollars
    expect(mentions(page, 0)).toBe(false);
  });

  it('comes with each page read, as lines', async () => {
    const serve = (async (url: string) => new Response(String(url).includes('claude') ? ANTHROPIC : VERTEX)) as unknown as typeof fetch;
    const got = await fetchPrices('2026-11-23', serve);
    expect(got.pages.vertex?.some(l => l === 'Gemini 3.5 Flash')).toBe(true);
    expect(got.pages.anthropic?.some(l => l.startsWith('| Claude Haiku 4.5'))).toBe(true);
  });
});
