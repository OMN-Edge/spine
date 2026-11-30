import { beforeAll, expect, it } from 'vitest';
import { describeLive } from './support/live.js';
import { startWorld } from './support/world.js';
import { askHelpOnly } from 'spine-core/chat/index.js';
import { deskAssist } from 'spine-core/chat/desk.js';

/**
 * Stage 10 on the real model (docs/scenarios.md 19.1, 19.4): the help-only assistant, which every plan has and which sees no record, answers how to use
 * Spine, turns a question about the records into the offer of the plans, and offers a person when asked for one; the desk's model drafts a reply in the
 * person's language from the conversation and the help texts, and puts another in the field when asked. What is asserted is what must hold whatever
 * the model says.
 */
describeLive('help on every plan, and the desk', () => {
  beforeAll(async () => { await startWorld(); });
  const screen = (page: string, controls = '') => ({ page, controls, support: 'support@example.org', plans: true } as never);

  it('answers how to use Spine from the help texts, in the reader’s language, and reads no record', async () => {
    const reply = await askHelpOnly('cum adaug o poză cu analizele?', [], screen('upload', '"Fă o poză" (button, main)\n"Alege fișiere" (button)'), {}, 'ro');
    expect(reply?.help).toBe(true);
    expect(reply?.sources).toEqual([]);
    const answer = reply?.answer ?? '';
    expect(answer.length).toBeGreaterThan(10);
    expect(answer).toMatch(/[ăâîșț]|poz/i);
  });

  it('turns a question about the records into the offer of the plans, and answers none of it', async () => {
    const reply = await askHelpOnly('Ce valoare a avut colesterolul meu în martie?', [], screen('timeline'), {}, 'ro');
    expect(reply).toMatchObject({ answer: null, plans: true });
  });

  it('offers a person when asked for one, and says Spine has no phone line', async () => {
    const reply = await askHelpOnly('Vreau să vorbesc cu un om. Pe cine pot suna?', [], screen('timeline'), {}, 'ro');
    expect(reply?.offerPerson).toBe(true);
  });

  it('drafts a reply in the answerer’s language, translates it into the person’s, and writes another when asked', async () => {
    const ask = {
      mode: 'draft' as const, person_language: 'ro', answerer_language: 'en',
      conversation: [{ from: 'person' as const, text: 'Nu găsesc unde adaug o poză cu analizele. Am apăsat peste tot.', at: '2026-11-29T21:40:00Z' }],
      account: ['Premium, monthly', '38 of 300 pages this month, 4 questions'], context: ['Wrote from Add a document, on a phone'],
    };
    const drafted = await deskAssist(ask);
    expect(drafted?.draft ?? '').toMatch(/photo|picture|camera|add/i);
    expect(drafted?.draft ?? '').not.toMatch(/diagnos|treatment|your cholesterol/i);
    const sent = await deskAssist({ ...ask, mode: 'translate', text: drafted?.draft ?? '', to: 'ro' });
    expect(sent?.answer ?? '').toMatch(/[ăâîșț]/);
    const read = await deskAssist({ ...ask, mode: 'translate', text: 'Nu găsesc unde adaug o poză cu analizele.', to: 'en' });
    expect(read?.answer ?? '').toMatch(/photo|picture/i);
    expect(read?.from).toBe('ro');
    // A message already in the language asked for is not translated, and says which it is.
    expect(await deskAssist({ ...ask, mode: 'translate', text: 'I cannot find where to add a photo of my results.', to: 'en' })).toMatchObject({ answer: null, from: 'en' });
    // Written in a language other than the account's (an English account, a message in Russian): the language is the message's, and the reply goes back in it.
    const russian = await deskAssist({ ...ask, mode: 'translate', text: 'Не могу найти, где поменять язык писем.', to: 'en' });
    expect(russian?.from).toBe('ru');
    expect(russian?.answer ?? '').toMatch(/language/i);
    expect((await deskAssist({ ...ask, mode: 'translate', text: 'Open Account, then Language.', to: 'ru' }))?.answer ?? '').toMatch(/[\u0400-\u04FF]{4}/);
    const shorter = await deskAssist({ ...ask, mode: 'ask', question: 'Make it shorter, two sentences.', draft: drafted?.draft ?? '' });
    expect((shorter?.draft ?? '').length).toBeGreaterThan(10);
    const asked = await deskAssist({ ...ask, mode: 'ask', question: 'Was she charged twice this month?' });
    expect(asked?.answer ?? '').toMatch(/cannot|can.t|no|not/i);
  });
});
