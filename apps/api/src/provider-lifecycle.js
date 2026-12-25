// Deterministic provider lifecycle policy for the multi-model router.
// States are process-local and driven only by recorded local outcomes; no live
// provider connectivity is required, and no credentials are stored here.

export const PROVIDER_LIFECYCLE_STATES = Object.freeze({
  CONFIGURED: 'configured',
  AVAILABLE: 'available',
  DEGRADED: 'degraded',
  DISABLED: 'disabled'
});

export const DEFAULT_OPEN_AFTER_PERMANENT_FAILURES = 3;

const TRANSIENT_EXECUTION_CODES = new Set([
  'provider_timeout',
  'provider_network_error',
  'provider_rate_limited',
  'provider_http_408',
  'provider_http_429',
  'provider_http_500',
  'provider_http_502',
  'provider_http_503',
  'provider_http_504'
]);

// Events permitted from each state. A provider disabled by operator
// configuration (enabled === false) has no lifecycle transitions.
export const ALLOWED_TRANSITIONS = Object.freeze({
  configured: Object.freeze({ success: 'available', failure: 'degraded' }),
  available: Object.freeze({ success: 'available', failure: 'degraded' }),
  degraded: Object.freeze({ success: 'available', failure: 'degraded' }),
  disabled: Object.freeze({})
});

export function classifyExecutionFailure(error) {
  const code = typeof error?.code === 'string' && /^[a-z0-9_]{1,64}$/.test(error.code)
    ? error.code
    : 'provider_execution_failed';
  if (error?.retryable === true) {
    return { code, failureType: 'transient', retryable: true };
  }
  if (TRANSIENT_EXECUTION_CODES.has(code)) {
    return { code, failureType: 'transient', retryable: true };
  }
  if (code.startsWith('provider_http_')) {
    const status = Number(code.slice('provider_http_'.length));
    if (status === 408 || status === 429 || status >= 500) {
      return { code, failureType: 'transient', retryable: true };
    }
    return { code, failureType: 'permanent', retryable: false };
  }
  return { code, failureType: 'permanent', retryable: false };
}

export function createProviderState({
  enabled = true,
  openAfterPermanentFailures = DEFAULT_OPEN_AFTER_PERMANENT_FAILURES
} = {}) {
  const operatorDisabled = enabled === false;
  return {
    state: operatorDisabled
      ? PROVIDER_LIFECYCLE_STATES.DISABLED
      : PROVIDER_LIFECYCLE_STATES.CONFIGURED,
    reason: operatorDisabled ? 'operator_disabled' : null,
    circuitOpen: false,
    consecutiveFailures: 0,
    consecutiveTransientFailures: 0,
    consecutivePermanentFailures: 0,
    lastErrorCode: null,
    lastFailureType: null,
    lastCheckedAt: null,
    openedAt: null,
    recoveredAt: null,
    openAfterPermanentFailures
  };
}

export function canApplyTransition(state, event) {
  const allowed = ALLOWED_TRANSITIONS[state?.state];
  return Boolean(allowed && Object.prototype.hasOwnProperty.call(allowed, event));
}

export function recordExecutionFailure(state, classification, nowIso = new Date().toISOString()) {
  if (state.state === PROVIDER_LIFECYCLE_STATES.DISABLED) return state;
  state.state = PROVIDER_LIFECYCLE_STATES.DEGRADED;
  state.consecutiveFailures += 1;
  if (classification.failureType === 'transient') {
    state.consecutiveTransientFailures += 1;
  } else {
    state.consecutivePermanentFailures += 1;
  }
  state.lastErrorCode = classification.code;
  state.lastFailureType = classification.failureType;
  state.lastCheckedAt = nowIso;
  const threshold = Number.isFinite(state.openAfterPermanentFailures)
    ? state.openAfterPermanentFailures
    : 0;
  if (classification.failureType === 'permanent'
    && threshold > 0
    && state.consecutivePermanentFailures >= threshold
    && !state.circuitOpen) {
    state.circuitOpen = true;
    state.reason = 'circuit_open';
    state.openedAt = nowIso;
  }
  return state;
}

export function recordExecutionSuccess(state, nowIso = new Date().toISOString()) {
  if (state.state === PROVIDER_LIFECYCLE_STATES.DISABLED) return state;
  const recovering = state.state !== PROVIDER_LIFECYCLE_STATES.AVAILABLE || state.circuitOpen;
  state.state = PROVIDER_LIFECYCLE_STATES.AVAILABLE;
  state.reason = null;
  state.circuitOpen = false;
  state.consecutiveFailures = 0;
  state.consecutiveTransientFailures = 0;
  state.consecutivePermanentFailures = 0;
  state.lastErrorCode = null;
  state.lastFailureType = null;
  state.lastCheckedAt = nowIso;
  state.openedAt = null;
  state.recoveredAt = recovering ? nowIso : null;
  return state;
}

export function getRunBlock(state, { enabled = true } = {}) {
  if (enabled === false) {
    return { allowed: false, code: 'provider_disabled', reason: 'operator_disabled' };
  }
  if (state.circuitOpen) {
    return { allowed: false, code: 'provider_circuit_open', reason: 'circuit_open' };
  }
  return { allowed: true };
}

// Public metadata snapshot. Only whitelisted lifecycle fields are copied;
// provider adapters may hold credentials in closures or unused object fields,
// and those must never be serialized through the router.
export function describeProviderState(state) {
  return {
    state: state.state,
    reason: state.reason,
    circuitOpen: state.circuitOpen,
    consecutiveFailures: state.consecutiveFailures,
    consecutiveTransientFailures: state.consecutiveTransientFailures,
    consecutivePermanentFailures: state.consecutivePermanentFailures,
    lastErrorCode: state.lastErrorCode,
    lastFailureType: state.lastFailureType,
    lastCheckedAt: state.lastCheckedAt,
    openedAt: state.openedAt,
    recoveredAt: state.recoveredAt
  };
}
