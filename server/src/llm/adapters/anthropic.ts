import { ChatAnthropic } from '@langchain/anthropic';
import { isProseTask, type TaskClients, type TaskSpecs } from 'spine-core/llm/tasks.js';
import { RunnableLambda } from '@langchain/core/runnables';
import { LlmConfigError, type ChatLlmConfig } from 'spine-core/llm/types.js';
import { capOf, sinkOf, takeStructured } from '../usage.js';

/**
 * Anthropic's direct API. No EU-only processing commitment, so this adapter is
 * not available to a deployment with a residency requirement — a configuration
 * choice, not something this file enforces.
 */
export function createAnthropicChat(
  config: ChatLlmConfig,
  tasks: TaskSpecs,
): TaskClients {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new LlmConfigError('SPINE_LLM_PROVIDER=anthropic requires ANTHROPIC_API_KEY');
  }

  // One client per task, built here: the token cap is a constructor option
  // (`maxTokens`) and the schema is fixed. A call that asks for less than the
  // task's cap (a device may lower it, never raise it) gets a client made with
  // that cap: this library has no cap to give with a call.
  const clients = {} as TaskClients;
  for (const task of Object.values(tasks)) {
    const most = Math.min(task.maxTokens, 64_000); // what the Anthropic models take as an answer; a larger cap is refused
    const modelWith = (maxTokens: number) => new ChatAnthropic({
      model: config.model,
      maxTokens,
      maxRetries: config.maxRetries,
      anthropicApiUrl: `https://${config.endpoint}`,
    });
    const model = modelWith(most);
    // The agent is the chat model as it is: the graph binds its tools. Every other task is bound to its schema.
    if (isProseTask(task.name)) { clients[task.name] = model as unknown as TaskClients['agent']; continue; }
    // With the raw message beside the parsed answer, so the tokens the provider counted reach the relay (`llm/usage.ts`).
    const bound = (m: ChatAnthropic) => m.withStructuredOutput(task.jsonSchema, { name: task.name, includeRaw: true });
    const structured = bound(model);
    clients[task.name] = RunnableLambda.from(async (input: Parameters<typeof structured.invoke>[0], options?: { signal?: AbortSignal; configurable?: Record<string, unknown> }) => {
      const cap = capOf(options, most);
      return takeStructured(await (cap < most ? bound(modelWith(cap)) : structured).invoke(input, { signal: options?.signal }), sinkOf(options));
    });
  }

  return clients;
}
