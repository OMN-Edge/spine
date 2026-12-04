import { fileSystem } from '../files.js';
import { nativeTools } from '../native-tools.js';
import { logger } from '../logger.js';
import { HumanMessage } from '@langchain/core/messages';
import { OutputParserException } from '@langchain/core/output_parsers';
import { z } from 'zod';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { ContinuationResult, ExtractionResult } from '../types.js';
import { buildContinuationPrompt, buildChatPrompt, buildExtractionPrompt, buildGroupingPrompt, buildLinkingPrompt, buildPageReadingPrompt, buildStampReadingPrompt, buildSummaryPrompt, buildTranslationPrompt } from './prompts.js';
import type { BaseLanguageModelInput } from '@langchain/core/language_models/base';
import { TASK_SCHEMAS, type LlmTask, type TaskClients } from './tasks.js';
import { answerAllowance, ranAway } from './answer-room.js';
import {
  AnswerCutError,
  CONTINUATION_FALLBACK,
  EXTRACTION_FALLBACK,
  type CallMeta,
  type ChatLlm,
  type ChatLlmConfig,
  type ChatAnswer,
  type GroupingJudgement,
  type LinkJudgement,
  type LlmLogger,
  type PageReading,
  type StampReading,
  type TranslationBundle,
} from './types.js';

/**
 * The interface implementation: prompts in, validated domain types out. It holds no
 * vendor types, so swapping the library underneath touches only `adapters/`.
 */

/** A translation's answer, as the schema read it, in the shape the app keeps: also how a kept answer is read again (`translation.ts`, SECURITY.md M-56). */
export function translationOf(validated: z.infer<typeof TASK_SCHEMAS.translation>): TranslationBundle {
  return {
    title: validated.title ?? null,
    summary: validated.summary ?? null,
    notes: validated.notes ?? null,
    fields: validated.fields.map(f => ({ id: f.id, label: f.label ?? null, value: f.value })),
    measurements: validated.measurements,
    doctors: validated.doctors.map(d => ({ id: d.id, specialty: d.specialty ?? null })),
    source_language: validated.source_language ?? null,
  };
}

const saysSomething = (b: TranslationBundle): boolean => !!(b.title || b.summary || b.notes) || b.fields.length + b.measurements.length + b.doctors.length > 0;
const EMPTY_ATTEMPTS = 3;

/** One try and one more, for a reply that is not JSON. */
const UNPARSEABLE_ATTEMPTS = 2;

async function invokeValidated<T>(
  clients: TaskClients,
  config: ChatLlmConfig,
  logger: LlmLogger,
  task: LlmTask,
  prompt: BaseLanguageModelInput,
  schema: z.ZodType<T>,
  meta?: CallMeta,
  /** What to throw for an answer cut at its token cap, given the length of its longest piece of text (null: not said). Without it a cut answer is no answer, as any unusable one. */
  cutAs?: (longest: number | null) => Error,
): Promise<T | null> {
  let raw: unknown;
  for (let attempt = 1; ; attempt++) {
    try {
      // What the plan counts about this call (`CallMeta`) goes with it as the call's own settings.
      raw = await clients[task].invoke(prompt, meta ? { configurable: meta } : undefined);
      break;
    } catch (err) {
      // The model answered, but not with JSON that parses: a reply cut off at its token cap, say.
      // That is the model misbehaving, not the provider being down, so ask once more and then
      // degrade as for a schema failure. Anything else (auth, network, a 5xx) is a real failure and
      // propagates. The message is not logged: it quotes the reply, which can hold document text.
      if (!(err instanceof OutputParserException)) throw err;
      // A reply that ended at its token cap is cut off, and the same ask is cut off at the same place: asking again would only spend the minutes again.
      const cut = /max_?tokens|length/i.test(String((err as { finish?: unknown }).finish ?? ''));
      const longest = (err as { longest?: unknown }).longest;
      logger.warn('llm response was not valid JSON', { task, provider: config.provider, model: config.model, attempt, ...(cut ? { cutOff: true, ...(typeof longest === 'number' ? { longest } : {}), ...(meta?.maxTokens ? { maxTokens: meta.maxTokens } : {}) } : {}) });
      if (cut && cutAs) throw cutAs(typeof longest === 'number' ? longest : null);
      if (cut || attempt === UNPARSEABLE_ATTEMPTS) return null;
    }
  }
  const parsed = schema.safeParse(raw);

  if (parsed.success) return parsed.data;

  // Visible, not silent. The old code caught a JSON parse error and returned a
  // default with no record that the model had misbehaved at all.
  logger.warn('llm response failed schema validation', {
    task,
    provider: config.provider,
    model: config.model,
    issues: parsed.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`),
  });
  return null;
}

/**
 * The longest side of the picture a model is sent: legible print, and a request a phone's connection can carry. The pixel count is not a
 * target but the tool's guard against a picture too large to open at all (`uprightJpeg` refuses one past it, which would send the stored
 * page after all), so it is generous: the pages here are our own.
 */
const MODEL_PAGE_SIDE = 2000;
const MODEL_PAGE_GUARD_PIXELS = 120_000_000;

/**
 * The page as it goes to the model: a JPEG shrunk to a size the print is still plain at, not the stored 200 DPI PNG. A PNG of a photographed
 * page is mostly noise and ran to some 7 MB (9.6 MB as base64), which took minutes to send and came back as a gateway error; a page of
 * clean black and white was never the problem. If the picture cannot be shrunk the stored page goes as it is.
 */
async function pageForModel(imagePath: string): Promise<{ mime: string; data: string }> {
  try {
    const { jpeg } = await nativeTools().uprightJpeg(imagePath, { maxSide: MODEL_PAGE_SIDE, maxPixels: MODEL_PAGE_GUARD_PIXELS });
    return { mime: 'image/jpeg', data: jpeg.toString('base64') };
  } catch (err) {
    logger.warn('a page could not be shrunk for the model; sending it as stored', { error: err instanceof Error ? err.message : String(err) });
    return { mime: /\.jpe?g$/i.test(imagePath) ? 'image/jpeg' : 'image/png', data: (await fileSystem().readFile(imagePath)).toString('base64') };
  }
}

export function buildChatLlm(clients: TaskClients, config: ChatLlmConfig): ChatLlm {
  const log = config.logger ?? logger;

  return {
    async detectContinuation(previousPageText, currentPageText): Promise<ContinuationResult> {
      const validated = await invokeValidated(
        clients,
        config,
        log,
        'continuation',
        buildContinuationPrompt(previousPageText, currentPageText, config.contextChars),
        TASK_SCHEMAS.continuation,
      );

      return validated ?? CONTINUATION_FALLBACK;
    },

    async extractFields(documentText, knownTests = [], knownTags = [], ownerNotes = null, pages, reads, room): Promise<ExtractionResult> {
      // Room in proportion to the text, so an answer that runs away is stopped in seconds and not at the task's cap (`answer-room.ts`).
      const cap = config.maxTokens.extraction;
      const allowance = room === 'whole' ? cap : answerAllowance(documentText.length, cap);
      const lowered = allowance < cap;
      const validated = await invokeValidated(
        clients,
        config,
        log,
        'extraction',
        buildExtractionPrompt(documentText, knownTests, knownTags, ownerNotes),
        TASK_SCHEMAS.extraction,
        pages || reads || lowered ? { ...(pages ? { pages } : {}), ...(reads ? { reads } : {}), ...(lowered ? { maxTokens: allowance } : {}) } : undefined,
        // A cut answer whose longest text nobody measured (a provider called with no relay between) is taken as long: the whole cap is tried once.
        longest => new AnswerCutError(longest !== null && ranAway(longest, documentText.length) ? 'runaway' : 'long', lowered),
      );

      return validated ?? EXTRACTION_FALLBACK;
    },

    async translate(bundle, target, source, meta): Promise<TranslationBundle | null> {
      // Now and then the model answers `{}` (one time in three on a short list, measured 2026-12-04): nothing is not a translation of something, and asked again it usually answers.
      for (let attempt = 1; attempt <= EMPTY_ATTEMPTS; attempt++) {
        const validated = await invokeValidated(
          clients,
          config,
          log,
          meta?.forList ? 'titles' : 'translation',
          buildTranslationPrompt(bundle, target, source),
          TASK_SCHEMAS.translation,
          meta,
        );
        if (!validated) return null;
        const answer = translationOf(validated);
        if (saysSomething(answer) || !saysSomething(bundle)) return answer;
        log.warn('a translation came back empty', { provider: config.provider, model: config.model, attempt });
      }
      return null;
    },

    async link(target, candidates): Promise<LinkJudgement[] | null> {
      if (candidates.length === 0) return [];
      const validated = await invokeValidated(clients, config, log, 'linking', buildLinkingPrompt(target, candidates), TASK_SCHEMAS.linking);
      if (!validated) return null;
      const labels = new Set(candidates.map(c => c.id));
      // The prompt gives each label "in square brackets", and a model often writes it back that way ("[1]"): the label is what is inside.
      // (Found by the first run against a real model, which proposed a correct link that was thrown away for its brackets.)
      const labelOf = (written: string) => written.trim().replace(/^\[|\]$/g, '').trim();
      // A label the model made up is not an answer about any document we sent.
      return validated.links.filter(l => labels.has(labelOf(l.candidate))).map(l => ({ ...l, candidate: labelOf(l.candidate) }));
    },

    async judgeGrouping(pages): Promise<GroupingJudgement | null> {
      if (pages.length === 0) return null;
      const validated = await invokeValidated(clients, config, log, 'grouping', buildGroupingPrompt(pages), TASK_SCHEMAS.grouping);
      if (!validated) return null;
      const known = new Set(pages.map(p => p.id));
      const clean = (labels: string[]) => labels.map(l => l.trim().replace(/^\[|\]$/g, '')).filter(l => known.has(l));
      const once = (labels: string[]) => [...new Set(labels)];
      // A label the model made up names no page we sent; a page it left out is put back so none is lost.
      const groups = validated.groups.map(g => once(clean(g))).filter(g => g.length > 0);
      const placed = new Set(groups.flat());
      for (const p of pages) if (!placed.has(p.id) && !validated.coherent) groups.push([p.id]);
      const order = once(clean(validated.order));
      for (const p of pages) if (!order.includes(p.id) && validated.coherent) order.push(p.id);
      return { coherent: validated.coherent, confidence: validated.confidence, groups: validated.coherent ? [] : groups, order: validated.coherent ? order : [], title: validated.title?.trim() || null, reason: validated.reason.trim() };
    },

    async summariseParts(summaries): Promise<string | null> {
      if (summaries.length === 0) return null;
      const validated = await invokeValidated(clients, config, log, 'summary', buildSummaryPrompt(summaries), TASK_SCHEMAS.summary);
      return validated?.ai_summary.trim() || null;
    },

    async answerQuestion(question, records, history, language): Promise<ChatAnswer | null> {
      const validated = await invokeValidated(clients, config, log, 'chat', buildChatPrompt(question, records, history, language), TASK_SCHEMAS.chat);
      if (!validated?.answer.trim()) return null;
      // A section label (D1.results) is a record of its own; its document (D1) may be cited too.
      const labels = new Set(records.flatMap(r => [r.label, r.label.split('.')[0]]));
      // A label the model made up names no record we sent.
      const sources = [...new Set(validated.sources.map(s => s.trim().replace(/^\[|\]$/g, '')))].filter(s => labels.has(s));
      return { answer: validated.answer.trim(), sources };
    },

    helpModel(work) {
      const base = clients.help as unknown as (BaseChatModel & { forWork?: (id: string) => BaseChatModel }) | undefined;
      const model = work && typeof base?.forWork === 'function' ? base.forWork(work) : base;
      return model && typeof (model as { bindTools?: unknown }).bindTools === 'function' ? model : null;
    },

    deskModel() {
      return (clients.desk as unknown as BaseChatModel | undefined) ?? null;
    },

    agentModel(work) {
      const base = clients.agent as unknown as (BaseChatModel & { forWork?: (id: string) => BaseChatModel }) | undefined;
      // The model for one question carries the question's id, so what the questions cost is counted by question and not by call.
      const model = work && typeof base?.forWork === 'function' ? base.forWork(work) : base;
      // A model that cannot be given tools is no agent: the caller answers without them.
      return model && typeof (model as { bindTools?: unknown }).bindTools === 'function' ? model : null;
    },

    async readStamps(imagePaths): Promise<StampReading | null> {
      if (imagePaths.length === 0) return { doctors: [] };
      const images = await Promise.all(imagePaths.map(async p => (await fileSystem().readFile(p)).toString('base64')));
      const message = new HumanMessage({
        content: [
          { type: 'text', text: buildStampReadingPrompt(images.length) },
          ...images.map(image => ({ type: 'image_url' as const, image_url: { url: `data:image/png;base64,${image}` } })),
        ],
      });
      const validated = await invokeValidated(clients, config, log, 'stamps', [message], TASK_SCHEMAS.stamps);
      if (!validated) return null;

      const clean = (value: string | null | undefined) => value?.trim() || null;
      return {
        doctors: validated.doctors
          .map(d => ({ name: d.name.trim(), specialty: clean(d.specialty), code: clean(d.code) }))
          .filter(d => d.name.length > 0),
      };
    },

    async readPage(imagePath, options): Promise<PageReading | null> {
      // The page goes as a data URL in a standard image block, which LangChain turns
      // into a base64 `image` block for Anthropic and `inlineData` for Gemini.
      const { mime, data } = await pageForModel(imagePath);
      const message = new HumanMessage({
        content: [
          { type: 'text', text: buildPageReadingPrompt() },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${data}` } },
        ],
      });

      const validated = await invokeValidated(
        clients, config, log, options?.thinking ? 'pageThinking' : 'page', [message], TASK_SCHEMAS.page, options?.reads ? { reads: options.reads } : undefined,
      );
      if (!validated) return null;

      // Blocks with no text are dropped.
      return { regions: validated.regions.filter(region => region.text.trim().length > 0) };
    },
  };
}
