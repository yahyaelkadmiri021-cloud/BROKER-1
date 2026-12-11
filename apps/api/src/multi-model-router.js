const DEFAULT_MAX_COST_USD = 0;

function safeProviderId(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(value);
}

function providerError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.retryable = false;
  return error;
}

export function createMockProvider() {
  return Object.freeze({
    id: 'mock',
    displayName: 'BROKER Mock Provider',
    enabled: true,
    capabilities: ['planning', 'engineering', 'research', 'review', 'synthesis'],
    estimatedCostUsd: 0,
    async generate({ agent, task }) {
      const role = typeof agent?.name === 'string' ? agent.name : 'BROKER worker';
      const title = typeof task?.title === 'string' ? task.title : 'untitled task';
      const description = typeof task?.description === 'string' ? task.description : '';
      return {
        content: [
          '[MOCK PROVIDER — no external model was called]',
          'Role: ' + role,
          'Task: ' + title,
          'Input received: ' + (description.trim() ? 'yes' : 'no'),
          'Result: deterministic local test response. Configure an explicitly enabled provider to obtain model-generated output.'
        ].join('\n'),
        model: 'broker-deterministic-mock-v1',
        provider: 'mock',
        usage: { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 }
      };
    }
  });
}

export function createMultiModelRouter({
  providers = [createMockProvider()],
  defaultProvider = process.env.BROKER_AI_DEFAULT_PROVIDER || 'mock',
  maxCostUsd = DEFAULT_MAX_COST_USD
} = {}) {
  if (!Array.isArray(providers) || providers.length === 0) {
    throw new TypeError('at least one provider must be registered');
  }
  if (!Number.isFinite(maxCostUsd) || maxCostUsd < 0) {
    throw new TypeError('maxCostUsd must be a finite non-negative number');
  }

  const registry = new Map();
  for (const provider of providers) {
    if (!provider || !safeProviderId(provider.id) || typeof provider.generate !== 'function') {
      throw new TypeError('provider must have a valid id and generate function');
    }
    if (registry.has(provider.id)) throw new TypeError('duplicate provider id: ' + provider.id);
    registry.set(provider.id, provider);
  }
  if (!registry.has(defaultProvider)) {
    throw new TypeError('default provider is not registered: ' + defaultProvider);
  }

  return Object.freeze({
    getConfig() { return { defaultProvider, maxCostUsd }; },

    listProviders() {
      return [...registry.values()].map((provider) => ({
        id: provider.id,
        displayName: provider.displayName || provider.id,
        enabled: provider.enabled !== false,
        capabilities: Array.isArray(provider.capabilities) ? [...provider.capabilities] : [],
        costStatus: Number.isFinite(provider.estimatedCostUsd)
          ? 'estimated'
          : 'unknown'
      }));
    },

    async run(request = {}) {
      const primaryId = request.providerId || defaultProvider;
      const { providerState, fallbackProviderIds: requestedFallbacks, ...providerRequest } = request;
      const fallbackIds = Array.isArray(requestedFallbacks) ? requestedFallbacks : [];
      const candidates = [...new Set([primaryId, ...fallbackIds])];
      const failures = [];
      for (const providerId of candidates) {
        if (!safeProviderId(providerId)) throw providerError('invalid_provider_id', 'Provider id is invalid');
        const provider = registry.get(providerId);
        if (!provider) {
          if (providerId === primaryId) throw providerError('provider_not_registered', 'Requested provider is not registered');
          continue;
        }
        const cooldown = providerState?.getProviderCooldown?.(providerId);
        if (cooldown) {
          failures.push({ provider: providerId, code: 'provider_cooling_down', cooldownUntil: cooldown.cooldownUntil });
          continue;
        }
        if (provider.enabled === false) {
          if (providerId === primaryId) throw providerError('provider_disabled', 'Requested provider is disabled');
          continue;
        }
        const estimate = typeof provider.estimateCost === 'function'
          ? provider.estimateCost(request)
          : provider.estimatedCostUsd;
        if (!Number.isFinite(estimate) || estimate < 0 || estimate > maxCostUsd) {
          if (providerId === primaryId) {
            throw providerError(!Number.isFinite(estimate) || estimate < 0 ? 'provider_cost_unknown' : 'provider_budget_exceeded',
              'Provider is not eligible under the configured cost budget');
          }
          continue;
        }
        try {
          const result = await provider.generate({ ...providerRequest, providerId });
          if (!result || typeof result.content !== 'string' || !result.content.trim()) {
            throw providerError('provider_invalid_result', 'Provider returned an invalid result');
          }
          return {
            content: result.content.trim(),
            model: typeof result.model === 'string' ? result.model : provider.id,
            provider: provider.id,
            usage: result.usage && typeof result.usage === 'object' ? result.usage : null
          };
        } catch (error) {
          const retryable = error?.retryable === true || error?.code === 'provider_rate_limited' ||
            error?.code === 'provider_quota_exhausted' || error?.code === 'provider_http_429' ||
            error?.code === 'provider_http_503' || error?.code === 'provider_http_502' ||
            error?.code === 'provider_http_500';
          if (!retryable) throw error;
          const failureCode = typeof error.code === 'string' ? error.code : 'provider_transient_error';
          const quotaFailure = failureCode === 'provider_rate_limited' || failureCode === 'provider_quota_exhausted' || failureCode === 'provider_http_429';
          const cooldownMs = quotaFailure ? 15 * 60 * 1000 : 30 * 1000;
          providerState?.setProviderCooldown?.(providerId, Date.now() + cooldownMs, failureCode);
          failures.push({ provider: providerId, code: failureCode });
          if (providerId === candidates[candidates.length - 1]) {
            const exhausted = new Error('All eligible providers failed for this request');
            exhausted.code = 'provider_failover_exhausted';
            exhausted.retryable = true;
            exhausted.failures = failures;
            const retryAt = failures.map((item) => providerState?.getProviderCooldown?.(item.provider)?.cooldownUntil).filter(Number.isFinite).sort((a, b) => a - b)[0];
            exhausted.retryAfterMs = retryAt ? Math.max(1000, retryAt - Date.now()) : 30000;
            throw exhausted;
          }
        }
      }
      const unavailable = new Error('No eligible fallback provider is available');
      unavailable.code = 'provider_failover_unavailable';
      unavailable.retryable = true;
      unavailable.failures = failures;
      const retryAt = failures.map((item) => providerState?.getProviderCooldown?.(item.provider)?.cooldownUntil).filter(Number.isFinite).sort((a, b) => a - b)[0];
      unavailable.retryAfterMs = retryAt ? Math.max(1000, retryAt - Date.now()) : 30000;
      throw unavailable;
    }
  });
}

export const createZeroCostMultiModelRouter = (options = {}) => createMultiModelRouter({
  ...options,
  providers: options.providers || [createMockProvider()],
  defaultProvider: options.defaultProvider || 'mock',
  maxCostUsd: options.maxCostUsd ?? DEFAULT_MAX_COST_USD
});
