import { describe, expect, it } from 'vitest';
import { checkDeskAsk, plain } from '../chat/desk.js';

/** What the desk's model is given and what of its answer reaches a person (DESIGN-10 section 2). */
describe('the desk’s model', () => {
  it('sends a person plain text: the bold a model adds would show as asterisks', () => {
    expect(plain('Mergi la pagina **Adaugă** și apasă __Fă o poză__.')).toBe('Mergi la pagina Adaugă și apasă Fă o poză.');
  });
  it('translates only a text into a language it knows, and is held to the sizes the desk shows', () => {
    expect(checkDeskAsk({ mode: 'translate', text: 'Hello Maria.', to: 'ro' })).toMatchObject({ mode: 'translate', text: 'Hello Maria.', to: 'ro' });
    expect(typeof checkDeskAsk({ mode: 'translate', text: 'Hello', to: 'xx' })).toBe('string');
    expect(typeof checkDeskAsk({ mode: 'translate', text: '', to: 'ro' })).toBe('string');
    expect(typeof checkDeskAsk({ mode: 'draft', conversation: Array(61).fill({ from: 'person', text: 'x', at: 't' }), account: [], context: [] })).toBe('string');
  });
});

describe('what reaches the person of an answer', () => {
  it('drops a tool’s name written into it, and leaves a document’s words alone', async () => {
    const { withoutToolMarks } = await import('../chat/agent.js');
    expect(withoutToolMarks('Apasă „Link nou” [explain_spine:sharing].')).toBe('Apasă „Link nou”.');
    expect(withoutToolMarks('Vitamina D [D3] e în analize.')).toBe('Vitamina D [D3] e în analize.');
  });
  it('tells a model writing in Romanian to say the app’s English words in Romanian, and not to bracket them', async () => {
    const { answerLanguageRule } = await import('../llm/prompts.js');
    expect(answerLanguageRule('ro')).toMatch(/never add the English word in brackets/);
    expect(answerLanguageRule('en')).not.toMatch(/brackets/);
  });
});
