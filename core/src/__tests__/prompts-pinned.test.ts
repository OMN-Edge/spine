import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  buildAgentSystemPrompt, buildChatPrompt, buildContinuationPrompt, buildExtractionPrompt, buildGroupingPrompt, buildHelpSystemPrompt,
  buildLinkingPrompt, buildPageReadingPrompt, buildSharedAgentSystemPrompt, buildStampReadingPrompt, buildSummaryPrompt, buildTranslationPrompt,
} from '../llm/prompts.js';
import { SUPPORTED_LANGUAGES } from '../languages.js';
import { TASK_SCHEMAS } from '../llm/tasks.js';
import type { z } from 'zod';

/**
 * The prompts as they were built when their repeated rules were named (2026-12-06): naming a sentence must not change a byte of what a model
 * is sent. A deliberate change to a prompt changes its digest here, in the same commit, so the change is seen.
 */
const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const languages = [undefined, ...SUPPORTED_LANGUAGES];

function built(): Record<string, string> {
  const out: Record<string, string> = {};
  const records = [{ label: 'S0', text: 'on screen' }, { label: 'D1', text: 'a record' }];
  const history = [{ role: 'user', content: 'before' }, { role: 'assistant', content: 'answer' }];
  for (const language of languages) {
    const l = language ?? 'none';
    out[`agent.${l}`] = buildAgentSystemPrompt(6, '2026-12-06', language);
    out[`shared.${l}`] = buildSharedAgentSystemPrompt('for the doctor', 6, '2026-12-06', language);
    out[`shared-unlabelled.${l}`] = buildSharedAgentSystemPrompt(null, 6, '2026-12-06', language);
    out[`chat.${l}`] = buildChatPrompt('what was it?', records, history, language);
    out[`help.${l}`] = buildHelpSystemPrompt('2026-12-06', language, 'help@example.org');
  }
  out.continuation = buildContinuationPrompt('the page before', 'the page after', 300_000);
  out.summary = buildSummaryPrompt(['part one', 'part two']);
  out.grouping = buildGroupingPrompt([{ id: 'P1', text: 'one' }, { id: 'P2', text: 'two' }]);
  out.linking = buildLinkingPrompt({ id: 'target', text: 'the target' }, [{ id: '1', text: 'a candidate' }]);
  out.translation = buildTranslationPrompt({ title: 'Titlu' }, 'en', 'ro');
  out.stamps = buildStampReadingPrompt(2);
  out.page = buildPageReadingPrompt();
  out.extraction = buildExtractionPrompt('the document text', ['Hemoglobin'], ['blood'], 'the owner wrote this');
  return out;
}

/** The top-level keys of the JSON shape a prompt asks for, after its "Respond with ONLY valid JSON" (or "Return ONLY valid JSON") line. */
function askedKeys(prompt: string): string[] {
  const at = prompt.search(/(Respond with|Return) ONLY valid JSON/);
  const text = prompt.slice(prompt.indexOf('{', at));
  const keys: string[] = [];
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const end = text.indexOf('"', i + 1);
      if (depth === 1 && /^\s*:/.test(text.slice(end + 1))) keys.push(text.slice(i + 1, end));
      i = end;
    } else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') { depth--; if (depth === 0) break; }
  }
  return keys.sort();
}

describe('the prompts', () => {
  it('ask for the keys their answer is validated against', () => {
    const cases: Array<[string, z.ZodObject]> = [
      [buildContinuationPrompt('a', 'b', 1000), TASK_SCHEMAS.continuation],
      [buildChatPrompt('q', [], [], 'en'), TASK_SCHEMAS.chat],
      [buildSummaryPrompt(['a']), TASK_SCHEMAS.summary],
      [buildGroupingPrompt([{ id: 'P1', text: 'a' }]), TASK_SCHEMAS.grouping],
      [buildLinkingPrompt({ id: 't', text: 'a' }, [{ id: '1', text: 'b' }]), TASK_SCHEMAS.linking],
      [buildTranslationPrompt({}, 'English', null), TASK_SCHEMAS.translation],
      [buildStampReadingPrompt(1), TASK_SCHEMAS.stamps],
      [buildPageReadingPrompt(), TASK_SCHEMAS.page],
      [buildExtractionPrompt('text'), TASK_SCHEMAS.extraction],
    ];
    for (const [prompt, schema] of cases) expect(askedKeys(prompt)).toEqual(Object.keys(schema.shape).sort());
    // Told the source language, the translation does not ask for it.
    expect(askedKeys(buildTranslationPrompt({}, 'English', 'Romanian'))).toEqual(Object.keys(TASK_SCHEMAS.translation.shape).filter(k => k !== 'source_language').sort());
  });

  it('are what they were, byte for byte', () => {
    // One digest for each prompt, over the text it is built as in every language.
    const byPrompt = new Map<string, string[]>();
    for (const [key, text] of Object.entries(built())) byPrompt.set(key.split('.')[0], [...(byPrompt.get(key.split('.')[0]) ?? []), text]);
    const digests = Object.fromEntries([...byPrompt].map(([k, texts]) => [k, digest(texts.join('\u0000'))]));
    expect(digests).toEqual(PINNED);
  });
});

const PINNED: Record<string, string> = {
  agent: 'ad93b2d4ae637a36',
  chat: 'e3f302047e29c9da',
  continuation: '2ac8573faccfd2e7',
  extraction: '09755cce78c84785',
  grouping: 'ea887aece6ba44e8',
  help: 'f0e3135a724bb948',
  linking: '7a5daf962df6b26f',
  page: '82c9565d70986cae',
  shared: '59ec862bcb0b8637',
  'shared-unlabelled': '7cd8285dd7880f29',
  stamps: '57828b04b08b69cf',
  summary: '3b2558830123c899',
  translation: 'cc541d52df685eda',
};
