import { randomUUID } from 'node:crypto';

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
  budgetLedger = null
} = {}) {
  if (!Array.isArray(providers) || providers.length === 0) {
    throw new TypeError('at least one provider must be registered');
  }
  if (!Number.isFinite(maxCostUsd) || maxCostUsd < 0) {
    throw new TypeError('maxCostUsd must be a finite non-negative number');
  }

  const registry = new Map();
  // This ledger is scoped to this router process. Reservations are synchronous,
  // so concurrent calls cannot all spend the same remaining balance.
  let spentCostUsd = 0;
  let reservedCostUsd = 0;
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
    getStatus() {
      const ledger = typeof budgetLedger?.getAiBudgetStatus === 'function' ? budgetLedger.getAiBudgetStatus() : { spentCostUsd, reservedCostUsd };
      return {
        defaultProvider, maxCostUsd,
        spentCostUsd: Number(ledger.spentCostUsd.toFixed(8)),
        reservedCostUsd: Number(ledger.reservedCostUsd.toFixed(8)),
        remainingCostUsd: Number(Math.max(0, maxCostUsd - ledger.spentCostUsd - ledger.reservedCostUsd).toFixed(8))
      };
    },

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
      let providerId = request.providerId || defaultProvider;
      if (providerId === 'auto') {
        const capability = request.task?.requiredCapability;
        const candidates = [...registry.values()]
          .filter((item) => item.id !== 'mock' && item.enabled !== false)
          .filter((item) => !capability || (Array.isArray(item.capabilities) && item.capabilities.includes(capability)))
          .filter((item) => {
            const estimate = typeof item.estimateCost === 'function' ? item.estimateCost(request) : item.estimatedCostUsd;
            return Number.isFinite(estimate) && estimate >= 0;
          })
          .sort((a, b) => {
            const costA = typeof a.estimateCost === 'function' ? a.estimateCost(request) : a.estimatedCostUsd;
            const costB = typeof b.estimateCost === 'function' ? b.estimateCost(request) : b.estimatedCostUsd;
            return costA - costB || a.id.localeCompare(b.id);
          });
        providerId = candidates[0]?.id ?? defaultProvider;
      }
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
      const reservationId = randomUUID();
      if (typeof budgetLedger?.reserveAiBudget === 'function') {
        const accepted = budgetLedger.reserveAiBudget(reservationId, estimate, maxCostUsd, Date.now() + 600000);
        if (!accepted) throw providerError('provider_budget_exceeded', 'Provider call exceeds the remaining cumulative budget');
      } else {
        const available = maxCostUsd - spentCostUsd - reservedCostUsd;
        if (estimate > available + 1e-10) throw providerError('provider_budget_exceeded', 'Provider call exceeds the remaining cumulative budget');
        reservedCostUsd += estimate;
      }
      let chargedCostUsd = estimate;
      try {
        const result = await provider.generate(request);
        if (!result || typeof result.content !== 'string' || !result.content.trim()) {
          throw providerError('provider_invalid_result', 'Provider returned an invalid result');
        }
        const reportedCost = result.usage && typeof result.usage === 'object'
          ? (Number.isFinite(result.usage.costUsd) ? result.usage.costUsd
            : Number.isFinite(result.usage.estimatedCostUsd) ? result.usage.estimatedCostUsd
              : null)
          : null;
        if (reportedCost !== null && reportedCost >= 0) {
          // Never credit below the pre-call estimate; a higher actual cost is retained.
          chargedCostUsd = Math.max(estimate, reportedCost);
        }
        return {
          content: result.content.trim(),
          model: typeof result.model === 'string' ? result.model : provider.id,
          provider: provider.id,
          usage: result.usage && typeof result.usage === 'object' ? result.usage : null
        };
      } finally {
        // Conservatively charge the estimate even when the provider errors after dispatch.
        if (typeof budgetLedger?.settleAiBudget === 'function') budgetLedger.settleAiBudget(reservationId, chargedCostUsd);
        else { reservedCostUsd = Math.max(0, reservedCostUsd - estimate); spentCostUsd += chargedCostUsd; }
      }
    }
  });
}

export const createZeroCostMultiModelRouter = (options = {}) => createMultiModelRouter({
  ...options,
  providers: options.providers || [createMockProvider()],
  defaultProvider: options.defaultProvider || 'mock',
  maxCostUsd: options.maxCostUsd ?? DEFAULT_MAX_COST_USD
});
