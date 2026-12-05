import { describe, expect, it } from 'vitest';
import { chatEnabled, linkingEnabled, readEmbeddingConfig, readLlmConfig, readParserConfig, translationEnabled, type Settings } from '../config.js';

/** What a setting reads as, and whether it is refused, for each value written in the environment. */
function reads<T>(read: (env: Settings, problems: string[]) => T, name: string, pick: (config: T) => unknown, base: Settings = {}) {
  return (raw: string | undefined) => {
    const problems: string[] = [];
    const value = pick(read({ ...base, ...(raw === undefined ? {} : { [name]: raw }) }, problems));
    return { value, refused: problems.some(p => p.startsWith(`${name} is`)) };
  };
}

describe('the numbers a setting takes', () => {
  it('reads a positive whole number (the model’s token caps, retries, context), the default when unset or empty', () => {
    const retries = reads(readLlmConfig, 'SPINE_LLM_MAX_RETRIES', c => c.maxRetries);
    expect(retries(undefined)).toEqual({ value: 2, refused: false });
    expect(retries('')).toEqual({ value: 2, refused: false });
    expect(retries('5')).toEqual({ value: 5, refused: false });
    expect(retries(' 7 ')).toEqual({ value: 7, refused: false });
    expect(retries('1e1')).toEqual({ value: 10, refused: false });
    for (const bad of ['0', '-1', '2.5', 'abc', 'Infinity']) expect(retries(bad), bad).toEqual({ value: 2, refused: true });
    const page = reads(readLlmConfig, 'SPINE_LLM_MAX_TOKENS_PAGE', c => c.maxTokens.page);
    expect(page('8192')).toEqual({ value: 8192, refused: false });
    expect(page('x')).toEqual({ value: 32768, refused: true });
  });

  it('reads a number within its bounds for the parser, a fraction where one is meant', () => {
    const share = reads(readParserConfig, 'SPINE_OCR_MAX_LOW_SHARE', c => c.ocrMaxLowShare);
    expect(share(undefined)).toEqual({ value: 0.1, refused: false });
    expect(share('')).toEqual({ value: 0.1, refused: false });
    expect(share('0')).toEqual({ value: 0, refused: false });
    expect(share('0.25')).toEqual({ value: 0.25, refused: false });
    expect(share('1')).toEqual({ value: 1, refused: false });
    for (const bad of ['1.01', '-0.1', 'half', 'NaN']) expect(share(bad), bad).toEqual({ value: 0.1, refused: true });
    const concurrency = reads(readParserConfig, 'SPINE_LLM_CONCURRENCY', c => c.concurrency);
    expect(concurrency('3.9')).toEqual({ value: 3, refused: false });
    expect(concurrency('16')).toEqual({ value: 16, refused: false });
    expect(concurrency('17')).toEqual({ value: 4, refused: true });
    expect(concurrency('0')).toEqual({ value: 4, refused: true });
    const from = reads(readParserConfig, 'SPINE_GROUPING_CHECK_FROM', c => c.groupingCheckFrom);
    expect(from('2')).toEqual({ value: 2, refused: false });
    expect(from('1')).toEqual({ value: 6, refused: true });
  });

  it('reads the embeddings’ dimensions as a whole number from 128 to 3072, and an empty one as unset like every other number', () => {
    const dims = reads(readEmbeddingConfig, 'SPINE_EMBEDDING_DIMS', c => c.dims);
    expect(dims(undefined)).toEqual({ value: 768, refused: false });
    expect(dims('')).toEqual({ value: 768, refused: false });
    expect(dims('128')).toEqual({ value: 128, refused: false });
    expect(dims('3072')).toEqual({ value: 3072, refused: false });
    for (const bad of ['127', '3073', '768.5', 'wide']) expect(dims(bad).refused, bad).toBe(true);
  });
});

describe('a switch that is on unless turned off', () => {
  it('is off for 0, false, no and off in any case, and on for anything else', () => {
    for (const [name, on] of [['SPINE_TRANSLATION', translationEnabled], ['SPINE_LINKING', linkingEnabled], ['SPINE_CHAT', chatEnabled]] as const) {
      for (const off of ['0', 'false', 'No', 'OFF']) expect(on({ [name]: off }), `${name}=${off}`).toBe(false);
      for (const still of [undefined, '', '1', 'on', 'yes', ' off', 'disabled']) expect(on(still === undefined ? {} : { [name]: still }), `${name}=${still}`).toBe(true);
    }
    const ocr = (value: string | undefined) => readParserConfig(value === undefined ? {} : { SPINE_OCR: value }, []).ocrEnabled;
    expect(ocr('off')).toBe(false);
    expect(ocr('FALSE')).toBe(false);
    expect(ocr(undefined)).toBe(true);
    expect(ocr('on')).toBe(true);
    const problems: string[] = [];
    readParserConfig({ SPINE_PARSER: 'ocr', SPINE_OCR: 'no' }, problems);
    expect(problems.some(p => p.startsWith('SPINE_PARSER=ocr with SPINE_OCR=off'))).toBe(true);
  });
});
