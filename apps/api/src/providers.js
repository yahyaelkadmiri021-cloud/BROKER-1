import { createMockProvider, createMultiModelRouter } from './multi-model-router.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_TOKENS = 2_000;

function readText(value) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.map((part) => typeof part?.text === 'string' ? part.text : '').join('\n');
}

function taskPrompt(request = {}) {
  const agent = request.agent ?? {};
  const task = request.task ?? {};
  const title = typeof task.title === 'string' ? task.title : 'Untitled task';
  const description = typeof task.description === 'string' ? task.description : '';
  const role = typeof agent.name === 'string' ? agent.name : 'BROKER agent';
  return [
    'You are an AI model participating in the BROKER multi-model network.',
    'Role: ' + role,
    'Task: ' + title,
    'Description:',
    description,
    'Return a concise, structured result. Do not claim to have executed external actions.'
  ].join('\n');
}

function parseEstimate(value) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function createHttpProvider({
  id, displayName, model, apiKey, estimatedCostUsd, enabled, endpoint,
  headers, body, extract, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS
}) {
  return Object.freeze({
    id,
    displayName,
    model,
    enabled: Boolean(enabled && apiKey && model && Number.isFinite(estimatedCostUsd) && estimatedCostUsd > 0),
    capabilities: ['planning', 'engineering', 'research', 'review', 'synthesis'],
    estimatedCostUsd,
    async generate(request = {}) {
      if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable in this runtime');
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers(apiKey) },
          body: JSON.stringify(body(model, taskPrompt(request))),
          signal: controller.signal
        });
        const raw = await response.text();
        let payload;
        try { payload = raw ? JSON.parse(raw) : {}; } catch { payload = {}; }
        if (!response.ok) {
          const error = new Error('Provider request failed with HTTP ' + response.status);
          error.code = response.status === 429 ? 'provider_rate_limited' : 'provider_request_failed';
          error.retryable = response.status === 429 || response.status >= 500;
          throw error;
        }
        const content = extract(payload);
        if (typeof content !== 'string' || !content.trim()) {
          const error = new Error('Provider returned no text content');
          error.code = 'provider_invalid_result';
          throw error;
        }
        return {
          content: content.trim(),
          model: payload.model || model,
          usage: payload.usage ?? payload.usageMetadata ?? null
        };
      } finally {
        clearTimeout(timeout);
      }
    }
  });
}

export function createOpenAIProvider(options = {}) {
  const env = options.env ?? process.env;
  return createHttpProvider({
    id: 'openai',
    displayName: 'OpenAI API',
    model: options.model ?? env.BROKER_OPENAI_MODEL,
    apiKey: options.apiKey ?? env.BROKER_OPENAI_API_KEY,
    estimatedCostUsd: options.estimatedCostUsd ?? parseEstimate(env.BROKER_OPENAI_ESTIMATED_COST_USD),
    enabled: options.enabled ?? env.BROKER_AI_ALLOW_PAID === 'true',
    endpoint: options.endpoint ?? 'https://api.openai.com/v1/chat/completions',
    headers: (key) => ({ authorization: 'Bearer ' + key }),
    body: (model, prompt) => ({ model, messages: [{ role: 'user', content: prompt }], max_tokens: MAX_OUTPUT_TOKENS }),
    extract: (data) => readText(data.choices?.[0]?.message?.content),
    ...options
  });
}

export function createClaudeProvider(options = {}) {
  const env = options.env ?? process.env;
  return createHttpProvider({
    id: 'claude',
    displayName: 'Anthropic Claude API',
    model: options.model ?? env.BROKER_CLAUDE_MODEL,
    apiKey: options.apiKey ?? env.BROKER_CLAUDE_API_KEY,
    estimatedCostUsd: options.estimatedCostUsd ?? parseEstimate(env.BROKER_CLAUDE_ESTIMATED_COST_USD),
    enabled: options.enabled ?? env.BROKER_AI_ALLOW_PAID === 'true',
    endpoint: options.endpoint ?? 'https://api.anthropic.com/v1/messages',
    headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
    body: (model, prompt) => ({ model, max_tokens: MAX_OUTPUT_TOKENS, messages: [{ role: 'user', content: prompt }] }),
    extract: (data) => readText(data.content),
    ...options
  });
}

export function createGeminiProvider(options = {}) {
  const env = options.env ?? process.env;
  const model = options.model ?? env.BROKER_GEMINI_MODEL;
  const key = options.apiKey ?? env.BROKER_GEMINI_API_KEY;
  const encodedModel = encodeURIComponent(model || 'unset');
  return createHttpProvider({
    id: 'gemini',
    displayName: 'Google Gemini API',
    model,
    apiKey: key,
    estimatedCostUsd: options.estimatedCostUsd ?? parseEstimate(env.BROKER_GEMINI_ESTIMATED_COST_USD),
    enabled: options.enabled ?? env.BROKER_AI_ALLOW_PAID === 'true',
    endpoint: options.endpoint ?? 'https://generativelanguage.googleapis.com/v1beta/models/' + encodedModel + ':generateContent',
    headers: (apiKey) => ({ 'x-goog-api-key': apiKey }),
    body: (_model, prompt) => ({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS } }),
    extract: (data) => readText(data.candidates?.[0]?.content?.parts),
    ...options
  });
}

export function createGrokProvider(options = {}) {
  const env = options.env ?? process.env;
  return createHttpProvider({
    id: 'grok',
    displayName: 'xAI Grok API',
    model: options.model ?? env.BROKER_GROK_MODEL,
    apiKey: options.apiKey ?? env.BROKER_GROK_API_KEY,
    estimatedCostUsd: options.estimatedCostUsd ?? parseEstimate(env.BROKER_GROK_ESTIMATED_COST_USD),
    enabled: options.enabled ?? env.BROKER_AI_ALLOW_PAID === 'true',
    endpoint: options.endpoint ?? 'https://api.x.ai/v1/chat/completions',
    headers: (key) => ({ authorization: 'Bearer ' + key }),
    body: (model, prompt) => ({ model, messages: [{ role: 'user', content: prompt }], max_tokens: MAX_OUTPUT_TOKENS }),
    extract: (data) => readText(data.choices?.[0]?.message?.content),
    ...options
  });
}


export function createMetaMuseModelApiProvider(options = {}) {
  const env = options.env ?? process.env;
  const model = options.model ?? env.BROKER_META_MUSE_MODEL ?? 'muse-spark-1.3';
  const apiKey = options.apiKey ?? env.BROKER_META_MODEL_API_KEY;
  const estimatedCostUsd = options.estimatedCostUsd ?? parseEstimate(env.BROKER_META_MUSE_ESTIMATED_COST_USD);
  return createHttpProvider({
    id: 'meta-muse-model-api',
    displayName: 'Meta Muse Model API (not the Muse app)',
    model,
    apiKey,
    estimatedCostUsd,
    enabled: options.enabled ?? env.BROKER_AI_ALLOW_PAID === 'true',
    endpoint: options.endpoint ?? 'https://api.meta.ai/v1/responses',
    headers: (key) => ({ authorization: 'Bearer ' + key }),
    body: (selectedModel, prompt) => ({ model: selectedModel, input: prompt }),
    extract: (data) => {
      if (typeof data.output_text === 'string') return data.output_text;
      return (data.output ?? []).flatMap((item) => item.content ?? [])
        .map((part) => typeof part.text === 'string' ? part.text : '')
        .filter(Boolean).join('\\n');
    },
    ...options
  });
}

export function createOllamaProvider(options = {}) {
  const env = options.env ?? process.env;
  const model = options.model ?? env.BROKER_OLLAMA_MODEL ?? 'qwen2.5:3b';
  const baseUrl = options.baseUrl ?? env.BROKER_OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434';
  const enabled = options.enabled ?? env.BROKER_OLLAMA_ENABLED === 'true';
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 120_000;
  let endpoint;
  try {
    const parsed = new URL(baseUrl);
    const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
    if (parsed.protocol !== 'http:' || !localHosts.has(parsed.hostname)) throw new Error('Ollama must use a loopback HTTP address');
    endpoint = parsed.origin + '/api/chat';
  } catch (error) {
    throw new TypeError('BROKER_OLLAMA_BASE_URL must be a local loopback HTTP URL: ' + error.message);
  }
  return Object.freeze({
    id: 'ollama',
    displayName: 'Ollama local model',
    enabled: Boolean(enabled && model && typeof fetchImpl === 'function'),
    capabilities: ['planning', 'engineering', 'research', 'review', 'synthesis', 'offline-development'],
    estimatedCostUsd: 0,
    model,
    async generate(request = {}) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        let response;
        try {
          response = await fetchImpl(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              model,
              messages: [{ role: 'user', content: taskPrompt(request) }],
              stream: false,
              options: { num_predict: MAX_OUTPUT_TOKENS }
            }),
            signal: controller.signal
          });
        } catch (cause) {
          const error = new Error('Local Ollama server is unavailable. Start Ollama and verify the model is downloaded.');
          error.code = 'local_model_unavailable';
          error.retryable = true;
          error.cause = cause;
          throw error;
        }
        if (!response.ok) {
          const error = new Error(response.status === 404
            ? 'Ollama model or API endpoint not found. Pull the configured model once while online.'
            : 'Ollama local request failed with HTTP ' + response.status);
          error.code = response.status === 404 ? 'local_model_missing' : 'local_model_request_failed';
          error.retryable = response.status === 429 || response.status >= 500;
          throw error;
        }
        const raw = await response.text();
        let payload;
        try { payload = raw ? JSON.parse(raw) : {}; } catch { payload = {}; }
        const content = payload?.message?.content;
        if (typeof content !== 'string' || !content.trim()) {
          const error = new Error('Ollama returned no message content');
          error.code = 'local_model_invalid_result';
          throw error;
        }
        return {
          content: content.trim(),
          model: payload.model || model,
          usage: {
            inputTokens: Number.isFinite(payload.prompt_eval_count) ? payload.prompt_eval_count : null,
            outputTokens: Number.isFinite(payload.eval_count) ? payload.eval_count : null,
            estimatedCostUsd: 0
          }
        };
      } finally {
        clearTimeout(timeout);
      }
    }
  });
}

function createMusePlaceholder() {
  return Object.freeze({
    id: 'muse',
    displayName: 'Muse (integration pending verification)',
    enabled: false,
    capabilities: [],
    estimatedCostUsd: null,
    async generate() {
      const error = new Error('Muse integration is unavailable until an official authenticated API, MCP server, or webhook is verified');
      error.code = 'provider_unavailable';
      throw error;
    }
  });
}

export function createConfiguredMultiModelRouter({
  env = process.env,
  fetchImpl = globalThis.fetch
} = {}) {
  const providers = [
    createMockProvider(),
    createOpenAIProvider({ env, fetchImpl }),
    createClaudeProvider({ env, fetchImpl }),
    createGeminiProvider({ env, fetchImpl }),
    createGrokProvider({ env, fetchImpl }),
    createMetaMuseModelApiProvider({ env, fetchImpl }),
    createOllamaProvider({ env, fetchImpl }),
    createMusePlaceholder()
  ];
  const parsedBudget = parseEstimate(env.BROKER_AI_MAX_COST_USD_PER_RUN);
  const maxCostUsd = env.BROKER_AI_ALLOW_PAID === 'true' && parsedBudget !== null ? parsedBudget : 0;
  const requestedDefault = env.BROKER_AI_DEFAULT_PROVIDER || 'mock';
  const defaultProvider = providers.some((provider) => provider.id === requestedDefault)
    ? requestedDefault
    : 'mock';
  return createMultiModelRouter({ providers, defaultProvider, maxCostUsd });
}
