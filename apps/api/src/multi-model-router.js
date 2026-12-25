import {
  DEFAULT_OPEN_AFTER_PERMANENT_FAILURES,
  classifyExecutionFailure,
  createProviderState,
  recordExecutionFailure,
  recordExecutionSuccess,
  getRunBlock,
  describeProviderState
} from './provider-lifecycle.js';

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
  maxCostUsd = DEFAULT_MAX_COST_USD,
  openAfterPermanentFailures = DEFAULT_OPEN_AFTER_PERMANENT_FAILURES
} = {}) {
  if (!Array.isArray(providers) || providers.length === 0) {
    throw new TypeError('at least one provider must be registered');
  }
  if (!Number.isFinite(maxCostUsd) || maxCostUsd < 0) {
    throw new TypeError('maxCostUsd must be a finite non-negative number');
  }

  const registry = new Map();
  const providerStates = new Map();
  for (const provider of providers) {
    if (!provider || !safeProviderId(provider.id) || typeof provider.generate !== 'function') {
      throw new TypeError('provider must have a valid id and generate function');
    }
    if (registry.has(provider.id)) throw new TypeError('duplicate provider id: ' + provider.id);
    registry.set(provider.id, provider);
    providerStates.set(provider.id, createProviderState({
      enabled: provider.enabled,
      openAfterPermanentFailures
    }));
  }
  if (!registry.has(defaultProvider)) {
    throw new TypeError('default provider is not registered: ' + defaultProvider);
  }

  return Object.freeze({
    defaultProvider,
    budgetUsd: maxCostUsd,
    listProviders() {
      return [...registry.values()].map((provider) => ({
        id: provider.id,
        displayName: provider.displayName || provider.id,
        enabled: provider.enabled !== false,
        ...describeProviderState(providerStates.get(provider.id)),
        capabilities: Array.isArray(provider.capabilities) ? [...provider.capabilities] : [],
        costStatus: Number.isFinite(provider.estimatedCostUsd)
          ? 'estimated'
          : 'unknown'
      }));
    },

    async run(request = {}, options = {}) {
      const providerId = request.providerId || defaultProvider;
      if (!safeProviderId(providerId)) throw providerError('invalid_provider_id', 'Provider id is invalid');
      const provider = registry.get(providerId);
      if (!provider) throw providerError('provider_not_registered', 'Requested provider is not registered');
      if (provider.enabled === false) throw providerError('provider_disabled', 'Requested provider is disabled');

      const estimate = typeof provider.estimateCost === 'function'
        ? provider.estimateCost(request)
        : provider.estimatedCostUsd;
      if (!Number.isFinite(estimate) || estimate < 0) {
        throw providerError('provider_cost_unknown', 'Provider cost must be known before execution');
      }
      if (estimate > maxCostUsd) {
        throw providerError('provider_budget_exceeded', 'Provider call exceeds the configured run budget');
      }

      const state = providerStates.get(providerId);
      const runBlock = getRunBlock(state, { enabled: provider.enabled });
      const allowProbe = options.probe === true && runBlock.code === 'provider_circuit_open';
      if (!runBlock.allowed && !allowProbe) {
        throw providerError(runBlock.code, runBlock.code === 'provider_circuit_open'
          ? 'Provider circuit is open after consecutive permanent failures'
          : 'Requested provider is disabled');
      }

      let result;
      try {
        result = await provider.generate(request);
        if (!result || typeof result.content !== 'string' || !result.content.trim()) {
          const invalid = providerError('provider_invalid_result', 'Provider returned an invalid result');
          invalid.retryable = false;
          throw invalid;
        }
      } catch (error) {
        const classification = classifyExecutionFailure(error);
        recordExecutionFailure(state, classification);
        throw error;
      }
      recordExecutionSuccess(state);
      return {
        content: result.content.trim(),
        model: typeof result.model === 'string' ? result.model : provider.id,
        provider: provider.id,
        usage: result.usage && typeof result.usage === 'object' ? result.usage : null
      };
    }
  });
}

export const createZeroCostMultiModelRouter = (options = {}) => createMultiModelRouter({
  ...options,
  providers: options.providers || [createMockProvider()],
  defaultProvider: options.defaultProvider || 'mock',
  maxCostUsd: options.maxCostUsd ?? DEFAULT_MAX_COST_USD
});
