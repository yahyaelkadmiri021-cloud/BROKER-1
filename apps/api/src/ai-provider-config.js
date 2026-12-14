import { createModelClient, runTaskWithModel } from './model-client.js';
import { createMockProvider, createMultiModelRouter } from './multi-model-router.js';

function positiveNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function createConfiguredAiRouter({
  env = process.env,
  fetchImpl = fetch
} = {}) {
  const budgetUsd = positiveNumber(env.BROKER_AI_MAX_COST_USD);
  const estimatedCostUsd = positiveNumber(env.GEMINI_ESTIMATED_COST_USD);
  const apiKey = typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  const model = typeof env.GEMINI_MODEL === 'string' ? env.GEMINI_MODEL.trim() : '';
  const configured = Boolean(apiKey && model && budgetUsd > 0 && estimatedCostUsd > 0);

  const gemini = {
    id: 'gemini',
    displayName: 'Google Gemini (OpenAI-compatible API)',
    enabled: configured,
    capabilities: ['planning', 'engineering', 'research', 'review', 'synthesis'],
    estimatedCostUsd,
    generate: createModelClient({
      apiKey,
      model,
      baseUrl: env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/',
      fetchImpl,
      knowledgeBase: null
    })
  };

  const requestedDefault = env.BROKER_AI_DEFAULT_PROVIDER || 'mock';
  const defaultProvider = requestedDefault === 'gemini' && configured ? 'gemini' : 'mock';

  return createMultiModelRouter({
    providers: [createMockProvider(), gemini],
    defaultProvider,
    maxCostUsd: budgetUsd
  });
}

export function createConfiguredTaskRunner({
  env = process.env,
  fetchImpl = fetch,
  fallbackRunner = runTaskWithModel
} = {}) {
  const router = createConfiguredAiRouter({ env, fetchImpl });
  if (router.defaultProvider === 'mock') return fallbackRunner;
  return (request) => router.run(request);
}
