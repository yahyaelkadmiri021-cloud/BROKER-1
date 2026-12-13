import { createModelClient } from './model-client.js';
import { createAnthropicModelClient, createGeminiModelClient } from './model-provider-clients.js';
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
  const openAiEstimate = positiveNumber(env.BROKER_LLM_ESTIMATED_COST_USD);
  const anthropicEstimate = positiveNumber(env.ANTHROPIC_ESTIMATED_COST_USD);
  const geminiEstimate = positiveNumber(env.GEMINI_ESTIMATED_COST_USD);
  const openAiConfigured = Boolean(env.BROKER_LLM_API_KEY && env.BROKER_LLM_MODEL && maxCostUsd > 0 && openAiEstimate > 0);
  const anthropicConfigured = Boolean(env.ANTHROPIC_API_KEY && env.ANTHROPIC_MODEL && maxCostUsd > 0 && anthropicEstimate > 0);
  const geminiConfigured = Boolean(env.GEMINI_API_KEY && env.GEMINI_MODEL && maxCostUsd > 0 && geminiEstimate > 0);

  const providers = [
    createMockProvider(),
    {
      id: 'openai-compatible',
      displayName: 'OpenAI-compatible model endpoint',
      enabled: openAiConfigured,
      capabilities: ['planning', 'engineering', 'research', 'review', 'synthesis', 'network-management'],
      ...(openAiEstimate > 0 ? { estimatedCostUsd: openAiEstimate } : {}),
      generate: createModelClient({
        apiKey: env.BROKER_LLM_API_KEY,
        baseUrl: env.BROKER_LLM_BASE_URL ?? 'https://api.openai.com/v1',
        model: env.BROKER_LLM_MODEL,
        fetchImpl,
        knowledgeBase
      })
    },
    {
      id: 'anthropic',
      displayName: 'Anthropic Claude',
      enabled: anthropicConfigured,
      capabilities: ['planning', 'engineering', 'research', 'review', 'synthesis'],
      ...(anthropicEstimate > 0 ? { estimatedCostUsd: anthropicEstimate } : {}),
      generate: createAnthropicModelClient({
        apiKey: env.ANTHROPIC_API_KEY,
        model: env.ANTHROPIC_MODEL,
        baseUrl: env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com/v1',
        fetchImpl,
        knowledgeBase
      })
    },
    {
      id: 'gemini',
      displayName: 'Google Gemini',
      enabled: geminiConfigured,
      capabilities: ['planning', 'engineering', 'research', 'review', 'synthesis'],
      ...(geminiEstimate > 0 ? { estimatedCostUsd: geminiEstimate } : {}),
      generate: createGeminiModelClient({
        apiKey: env.GEMINI_API_KEY,
        model: env.GEMINI_MODEL,
        baseUrl: env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta',
        fetchImpl,
        knowledgeBase
      })
    }
  ];
  const defaultProvider = env.BROKER_AI_DEFAULT_PROVIDER || 'mock';
  return createMultiModelRouter({ providers, defaultProvider, maxCostUsd, budgetLedger });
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
