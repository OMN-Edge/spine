import type { AccountsStore } from 'spine-core/store/types.js';

/**
 * The model each provider answers with, chosen on the admin page (`routes/admin-ai.ts`) and kept in the database (`operator_settings`), so it changes with no release and no
 * restart: the relay reads it again every half minute (`serve.ts`) and the environment's `SPINE_LLM_MODEL` is what stands where nothing was chosen. Which provider the relay
 * calls stays the deployment's (`SPINE_LLM_PROVIDER`): a provider's credentials are the relay's environment, and a page does not change those. A model is saved only after the
 * relay has checked that the provider is configured and answers for it (`provider-check.ts`).
 */
export const PROVIDERS = [
  { id: 'vertex', label: 'Google Vertex AI', suggestions: ['gemini-3.5-flash', 'gemini-3.7-flash'] },
  { id: 'anthropic', label: 'Anthropic', suggestions: ['claude-haiku-4-5-20251001', 'claude-sonnet-5-5', 'claude-haiku-5-5'] },
] as const;
export type ProviderId = (typeof PROVIDERS)[number]['id'];
export const isProvider = (value: unknown): value is ProviderId => PROVIDERS.some(p => p.id === value);

/** What a model id may be (as `SPINE_LLM_MODEL` is read): letters, digits and . _ : @ / -. */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,99}$/;

const keyOf = (provider: ProviderId): string => `llm.model.${provider}`;

/** The models the admin page chose, by provider. */
export async function storedModels(store: Pick<AccountsStore, 'settings'>): Promise<Partial<Record<ProviderId, string>>> {
  const rows = new Map((await store.settings.all()).map(r => [r.key, r.value]));
  const out: Partial<Record<ProviderId, string>> = {};
  for (const p of PROVIDERS) {
    const value = rows.get(keyOf(p.id));
    if (value && MODEL_ID.test(value)) out[p.id] = value;
  }
  return out;
}

export async function saveModel(store: Pick<AccountsStore, 'settings'>, provider: ProviderId, model: string, at: string): Promise<void> {
  await store.settings.set(keyOf(provider), model, at);
}

/** Forgets the choice: the environment's model applies again. */
export async function clearModel(store: Pick<AccountsStore, 'settings'>, provider: ProviderId): Promise<void> {
  await store.settings.clear(keyOf(provider));
}

/**
 * The model a call is made with: none named, or the environment's default (what a device that started before a change still says), is the one chosen on the admin page, or the
 * environment's where none was; any other name stands, to be checked against the models the environment offers.
 */
export const resolveModel = (named: string | null | undefined, environmentModel: string, current: string): string => (!named || named === environmentModel ? current : named);
