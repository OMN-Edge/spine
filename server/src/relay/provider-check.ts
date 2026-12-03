import { HumanMessage } from '@langchain/core/messages';
import { OutputParserException } from '@langchain/core/output_parsers';
import type { LlmEnvConfig } from 'spine-core/config.js';
import { createTaskClients } from 'spine-core/llm/index.js';
import { LlmConfigError } from 'spine-core/llm/types.js';
import { isProvider, MODEL_ID } from './ai-models.js';

/**
 * Whether a provider can answer for a model here, asked of the relay because it alone holds the provider's credentials and region (the server's process is never given them).
 * First the environment: the provider's own adapter refuses a missing key, project, endpoint or region, or a stray Google API key, in its own words, which are the answer (they name
 * settings, never a value). Then one small call, to see that the credential is accepted and the model exists: a model that answers in a form that cannot be read still answered.
 * What the provider says in an error is not passed on (it may quote what was sent): only that it refused, and with which status.
 */
export interface CheckResult {
  provider: string;
  model: string;
  /** The environment names what the provider needs. */
  configured: boolean;
  problems: string[];
  /** The provider accepted a call for the model; null where it was not tried (not configured). */
  reached: boolean | null;
  /** Why it was not reached, without the provider's own words. */
  note: string | null;
}

const CALL_MS = 30_000;
type Builder = typeof createTaskClients;

export async function checkProvider(input: { provider: unknown; model: unknown }, base: LlmEnvConfig, build: Builder = createTaskClients): Promise<CheckResult> {
  const provider = typeof input.provider === 'string' ? input.provider : '';
  const model = typeof input.model === 'string' ? input.model : '';
  const refused = (problem: string): CheckResult => ({ provider, model, configured: false, problems: [problem], reached: null, note: null });
  if (!isProvider(provider)) return refused('this provider is not one Spine can call');
  if (!MODEL_ID.test(model)) return refused('that is not a model id (letters, digits and . _ : @ / -)');
  // The endpoint, region and project are the relay's own where the provider is the one it runs; another provider is asked with what the environment says for it, and says what is missing.
  const same = provider === base.provider;
  const endpoint = same ? base.endpoint : provider === 'anthropic' ? 'api.anthropic.com' : process.env.SPINE_LLM_ENDPOINT || undefined;
  let clients;
  try {
    clients = build({ ...base, provider, model, endpoint, region: same || provider === 'vertex' ? base.region : undefined, project: same || provider === 'vertex' ? base.project : undefined });
  } catch (err) {
    if (err instanceof LlmConfigError) return { provider, model, configured: false, problems: [err.message], reached: null, note: null };
    throw err;
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), CALL_MS);
  try {
    await clients.continuation.invoke([new HumanMessage('Answer with one word: ok.')], { signal: abort.signal });
    return { provider, model, configured: true, problems: [], reached: true, note: null };
  } catch (err) {
    // An answer the task could not read is still an answer.
    if (err instanceof OutputParserException) return { provider, model, configured: true, problems: [], reached: true, note: null };
    const status = (err as { status?: unknown; response?: { status?: unknown } }).status ?? (err as { response?: { status?: unknown } }).response?.status;
    const why = abort.signal.aborted ? 'the provider did not answer in 30 seconds' : typeof status === 'number' ? `the provider refused the call (status ${status}): the credential or the model id is not accepted` : 'the provider could not be reached';
    return { provider, model, configured: true, problems: [], reached: false, note: why };
  } finally {
    clearTimeout(timer);
  }
}
