import { ChatAnthropic } from '@langchain/anthropic';
import type { TaskClients, TaskSpecs } from 'spine-core/llm/tasks.js';
import { RunnableLambda } from '@langchain/core/runnables';
import { LlmConfigError, type ChatLlmConfig } from 'spine-core/llm/types.js';
import { sinkOf, takeStructured } from '../usage.js';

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
  // (`maxTokens`) and the schema is fixed, so there is nothing left to decide
  // per call.
  const clients = {} as TaskClients;
  for (const task of Object.values(tasks)) {
    const model = new ChatAnthropic({
      model: config.model,
      maxTokens: Math.min(task.maxTokens, 64_000), // what the Anthropic models take as an answer; a larger cap is refused
      maxRetries: config.maxRetries,
      anthropicApiUrl: `https://${config.endpoint}`,
    });
    // The agent is the chat model as it is: the graph binds its tools. Every other task is bound to its schema.
    if (task.name === 'agent') { clients.agent = model as unknown as TaskClients['agent']; continue; }
    // With the raw message beside the parsed answer, so the tokens the provider counted reach the relay (`llm/usage.ts`).
    const structured = model.withStructuredOutput(task.jsonSchema, { name: task.name, includeRaw: true });
    clients[task.name] = RunnableLambda.from(async (input: Parameters<typeof structured.invoke>[0], options?: { signal?: AbortSignal; configurable?: Record<string, unknown> }) =>
      takeStructured(await structured.invoke(input, { signal: options?.signal }), sinkOf(options)));
  }

  return clients;
}
