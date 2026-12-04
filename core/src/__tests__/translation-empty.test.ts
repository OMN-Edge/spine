import { RunnableLambda } from '@langchain/core/runnables';
import { describe, expect, it } from 'vitest';
import { loadLlmConfig } from '../config.js';
import { buildChatLlm } from '../llm/chat-llm.js';
import type { TaskClients } from '../llm/tasks.js';
import type { TranslationBundle } from '../llm/types.js';

/** The model answers a translation with `{}` now and then: taken as an answer, it left names in the record's language. */
const bundle: TranslationBundle = { title: null, summary: null, notes: null, fields: [], measurements: [{ id: '0', name: 'Feritină' }], doctors: [] };
const answering = (...answers: object[]) => {
  let asked = 0;
  const clients = { translation: RunnableLambda.from(async () => answers[Math.min(asked++, answers.length - 1)]) } as unknown as TaskClients;
  return { llm: buildChatLlm(clients, loadLlmConfig({})), asked: () => asked };
};

describe('a translation that comes back empty', () => {
  it('is asked for again, and is no answer when it stays empty', async () => {
    const once = answering({}, { measurements: [{ id: '0', name: 'Ferritina' }] });
    expect((await once.llm.translate(bundle, 'Italian', 'Romanian'))?.measurements).toEqual([{ id: '0', name: 'Ferritina' }]);
    expect(once.asked()).toBe(2);
    const never = answering({});
    expect(await never.llm.translate(bundle, 'Italian', 'Romanian')).toBeNull();
    expect(never.asked()).toBe(3);
  });
});
