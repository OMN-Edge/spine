import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import type { AdminAiPage } from '../api';
import { AiPanel, switchingTo } from './AdminAi';

/** The AI page of the admin, drawn: the model of each provider and what the relay runs, the prices and the proposals, and what its buttons offer. */
const page = (over: Partial<AdminAiPage> = {}): AdminAiPage => ({
  providers: [
    { id: 'vertex', label: 'Google Vertex AI', suggestions: ['gemini-3.5-flash', 'gemini-3.7-flash'], model: null, running: true },
    { id: 'anthropic', label: 'Anthropic', suggestions: ['claude-sonnet-5-5'], model: 'claude-sonnet-5-5', running: false },
  ],
  relay: { provider: 'vertex', model: 'gemini-3.5-flash', environment_model: 'gemini-3.5-flash', chosen: false },
  prices: { default: { input: 1.43, output: 8.61 }, models: [], fetched_at: null, problems: [], proposals: [] },
  ...over,
});
const noop = () => undefined;
const draw = (p: AdminAiPage, working: string | null = null, message: { where: string; text: string; error: boolean } | null = null) =>
  renderToStaticMarkup(<I18nProvider><AiPanel page={p} working={working} message={message} onSetModel={noop} onFetch={noop} onApply={noop} onForget={noop} /></I18nProvider>);
const buttonTexts = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(m => m[1]!.replace(/<[^>]+>/g, '').trim());

describe('the AI page', () => {
  it('shows the provider the relay runs, by its name, and what it answers with and where that came from, and no other provider', () => {
    const html = draw(page());
    expect(html).toContain('Google Vertex AI');
    expect(html).not.toContain('Anthropic');
    expect(html).not.toContain('claude-sonnet-5-5');
    expect(html).toContain('Answers with gemini-3.5-flash, from the environment.');
    expect(html).toContain('SPINE_LLM_PROVIDER on the relay');
    expect(html).not.toContain('The relay runs');
    const chosen = page({ providers: [{ ...page().providers[0]!, model: 'gemini-3.7-flash' }], relay: { provider: 'vertex', model: 'gemini-3.7-flash', environment_model: 'gemini-3.5-flash', chosen: true } });
    expect(draw(chosen)).toContain('Answers with gemini-3.7-flash, set here.');
    expect(draw(chosen)).toContain('value="gemini-3.7-flash"');
  });

  it('says it is switching while the relay has not taken up a model saved here, or the return to the environment’s, and not otherwise', () => {
    const saved = page({ providers: [{ ...page().providers[0]!, model: 'gemini-3.7-flash' }] }); // the relay still runs gemini-3.5-flash
    expect(switchingTo(saved)).toBe('gemini-3.7-flash');
    expect(draw(saved)).toContain('Switching to gemini-3.7-flash: the relay takes it up within half a minute.');
    const back = page({ relay: { provider: 'vertex', model: 'gemini-3.7-flash', environment_model: 'gemini-3.5-flash', chosen: true } }); // cleared here, the relay still on the old choice
    expect(switchingTo(back)).toBe('gemini-3.5-flash');
    expect(switchingTo(page())).toBeNull();
    // The environment's own model chosen here: the same model, but the relay has not read the choice yet.
    expect(switchingTo(page({ providers: [{ ...page().providers[0]!, model: 'gemini-3.5-flash' }] }))).toBe('gemini-3.5-flash');
    expect(switchingTo(page({ providers: [{ ...page().providers[0]!, model: 'gemini-3.5-flash' }], relay: { provider: 'vertex', model: 'gemini-3.5-flash', environment_model: 'gemini-3.5-flash', chosen: true } }))).toBeNull();
    expect(switchingTo(page({ relay: null }))).toBeNull();
  });

  it('says what the relay runs where it runs a provider the page does not name, and offers no model to choose', () => {
    const other = page({ providers: [{ id: 'anthropic', label: 'Anthropic', suggestions: [], model: null, running: false }] });
    expect(draw(other)).toContain('The relay runs vertex with gemini-3.5-flash (from the environment).');
    expect(draw(other)).not.toContain('Check and save');
  });

  it('says so, and offers no save, when the relay did not answer', () => {
    const html = draw(page({ relay: null }));
    expect(html).toContain('The relay did not answer, so what it runs is not shown and a model cannot be saved now.');
    expect(html).not.toContain('Check and save');
  });

  it('offers to check and save a model, untouched it is not offered, and to go back to the environment’s only where one was chosen', () => {
    const html = draw(page());
    expect(html).toContain('<option value="gemini-3.7-flash"');
    expect(buttonTexts(html)).toEqual(['Check and save', 'Fetch prices now']);
    expect([...html.matchAll(/<button type="submit" disabled=""/g)]).toHaveLength(1);
    expect(buttonTexts(draw(page({ providers: [{ ...page().providers[0]!, model: 'gemini-3.7-flash' }] })))).toContain('Use the environment’s model');
  });

  it('says a provider is being checked, and keeps every other button from being pressed meanwhile', () => {
    const html = draw(page(), 'vertex');
    expect(buttonTexts(html)).toContain('Checking…');
    expect([...html.matchAll(/<button[^>]* disabled=""/g)].length).toBe(2); // its own, and Fetch prices now
  });

  it('shows what applying or forgetting a price did under the prices, where it stays when the proposal it was made from is gone', () => {
    const html = draw(page(), null, { where: 'price-gemini-3.5-flash', text: 'Applied.', error: false });
    expect(html).toMatch(/text-green-700[^>]*>Applied\./);
  });

  it('shows a failure and a success where they happened, in red and in green', () => {
    expect(draw(page(), null, { where: 'vertex', text: 'this provider is not configured on the relay: SPINE_LLM_PROJECT is missing', error: true })).toMatch(/text-red-700[^>]*>this provider is not configured on the relay: SPINE_LLM_PROJECT is missing/);
    expect(draw(page(), null, { where: 'vertex', text: 'Saved: the provider is configured and answered.', error: false })).toMatch(/text-green-700[^>]*>Saved: the provider is configured and answered\./);
  });

  it('shows the prices in use, the default, the day they were last read and what could not be read', () => {
    const html = draw(page({ prices: { default: { input: 1.43, output: 8.61 }, models: [{ model: 'gemini-3.7-flash', input: 0.8, output: 4 }], fetched_at: '2026-11-23T05:00:00.000Z', problems: ['vertex: the page answered 500'], proposals: [] } }));
    expect(html).toContain('uses 1.43 in and 8.61 out');
    expect(html).toContain('gemini-3.7-flash: 0.8 in, 4 out');
    expect(html).toContain('>Reset</button>');
    expect(html).toContain('vertex: the page answered 500');
    expect(html).toContain('Last read');
    expect(draw(page())).toContain('Not read yet.');
  });

  it('shows a proposal beside the price in use, with the dollars and the rate it was made from, and a button to apply it; none where nothing differs', () => {
    const proposal = { model: 'gemini-3.5-flash', provider: 'vertex', name: 'Gemini 3.5 Flash', inputPerMillionEur: 1.485, outputPerMillionEur: 8.91, inputUsd: 1.65, outputUsd: 9.9, rate: 0.9, current: { input: 1.43, output: 8.61, own: false } };
    const html = draw(page({ prices: { default: { input: 1.43, output: 8.61 }, models: [], fetched_at: '2026-11-23T05:00:00.000Z', problems: [], proposals: [proposal] } }));
    expect(html).toContain('now 1.43 in, 8.61 out');
    expect(html).toContain('1.485 in, 8.91 out');
    // Three decimals at most: 9.0241 is written 9.024.
    expect(draw(page({ prices: { default: { input: 1.43, output: 8.61 }, models: [], fetched_at: null, problems: [], proposals: [{ ...proposal, outputPerMillionEur: 9.0241 }] } }))).toContain('1.485 in, 9.024 out');
    expect(html).toContain('1.65 / 9.9 dollars at 0.9 euros a dollar');
    expect(buttonTexts(html)).toContain('Apply');
    expect(html).toContain('Nothing is changed until you apply one.');
    expect(draw(page())).not.toContain('Nothing is changed until you apply one.');
  });
});
