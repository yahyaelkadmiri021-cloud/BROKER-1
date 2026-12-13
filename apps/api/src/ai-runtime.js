import { createModelClient } from './model-client.js';
import { createMockProvider, createMultiModelRouter } from './multi-model-router.js';

function positiveNumber(value) {
  if (typeof value !== 'string' || !value.trim()) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function createConfiguredAiRouter({
  env = process.env,
  fetchImpl = fetch,
  knowledgeBase,
  budgetLedger = null
} = {}) {
  const maxCostUsd = positiveNumber(env.BROKER_AI_MAX_COST_USD);
  const estimatedCostUsd = positiveNumber(env.BROKER_LLM_ESTIMATED_COST_USD);
  const configured = Boolean(
    env.BROKER_LLM_API_KEY &&
    env.BROKER_LLM_MODEL &&
    maxCostUsd > 0 &&
    estimatedCostUsd > 0
  );
  const modelRunner = createModelClient({
    apiKey: env.BROKER_LLM_API_KEY,
    baseUrl: env.BROKER_LLM_BASE_URL ?? 'https://api.openai.com/v1',
    model: env.BROKER_LLM_MODEL,
    fetchImpl,
    knowledgeBase
  });
  const modelProvider = {
    id: 'openai-compatible',
    displayName: 'OpenAI-compatible model endpoint',
    enabled: configured,
    capabilities: ['planning', 'engineering', 'research', 'review', 'synthesis', 'network-management'],
    ...(estimatedCostUsd > 0 ? { estimatedCostUsd } : {}),
    generate: modelRunner
  };
  const defaultProvider = env.BROKER_AI_DEFAULT_PROVIDER || 'mock';
  return createMultiModelRouter({
    providers: [createMockProvider(), modelProvider],
    defaultProvider,
    maxCostUsd,
    budgetLedger
  });
}

export function createRouterModelRunner(router, { providerId } = {}) {
  if (!router || typeof router.run !== 'function') {
    throw new TypeError('a configured AI router is required');
  }
  return ({ agent, task }) => router.run({
    ...(providerId ? { providerId } : {}),
    agent: {
      id: agent?.id,
      name: agent?.name,
      ownerId: agent?.ownerId,
      capabilities: Array.isArray(agent?.capabilities) ? agent.capabilities : []
    },
    task: {
      id: task?.id,
      kind: task?.kind,
      title: task?.title,
      description: task?.description,
      requiredCapability: task?.requiredCapability
    }
  });
}
