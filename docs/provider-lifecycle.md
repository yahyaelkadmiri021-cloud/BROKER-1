# Provider Lifecycle and Recovery Policy

Scope: the in-process multi-model router (`apps/api/src/multi-model-router.js`) and its
deterministic policy module (`apps/api/src/provider-lifecycle.js`). This policy records
local outcomes only; it never performs a paid external call and never stores credentials.

## States

| State | Meaning | Entered when |
| --- | --- | --- |
| `configured` | Adapter registered and not yet called successfully | Router construction for an enabled provider |
| `available` | Last recorded execution succeeded | Successful `generate()` result |
| `degraded` | At least one recorded execution failure; circuit not open | Failure recorded for a transient or permanent error |
| `disabled` | Operator disabled the adapter (`enabled: false`) | Router construction; terminal for that adapter |

A disabled adapter remains terminal: failures and successes recorded against it are
ignored, and execution rejects with `provider_disabled`.

## Allowed transitions

| From | Success event | Failure event |
| --- | --- | --- |
| `configured` | `available` | `degraded` |
| `available` | `available` | `degraded` |
| `degraded` | `available` | `degraded` |
| `disabled` | none | none |

## Failure classification

`classifyExecutionFailure(error)` maps execution failures before they touch lifecycle
state. Preflight rejections (unknown provider, disabled provider, unknown cost, budget
exceeded, invalid provider id) do **not** record failure counters because no adapter call
was attempted.

| Failure class | Examples | Retryable |
| --- | --- | --- |
| `transient` | `provider_timeout`, `provider_network_error`, `provider_rate_limited`, HTTP 408/429/5xx, any error flagged `retryable: true` | yes |
| `permanent` | `provider_invalid_result`, `provider_invalid_json`, `provider_empty_completion`, HTTP 4xx, `model_api_key_missing`, `model_name_missing`, other non-retryable errors | no |

## Circuit policy

- Consecutive permanent failures are counted separately from transient failures.
- When `consecutivePermanentFailures` reaches `openAfterPermanentFailures` (default `3`;
  `0` disables automatic opening), the provider opens with `circuitOpen: true`,
  `reason: "circuit_open"`, and `openedAt` recorded.
- While open, normal runs reject with `provider_circuit_open` (HTTP 503 on the API)
  without calling the adapter.
- A supervised probe call `router.run(request, { probe: true })` may attempt one
  execution against an open circuit. A successful probe closes the circuit, records
  `recoveredAt`, resets counters, and returns the provider to `available`. A failed
  probe leaves the circuit open and refreshes failure evidence.
- A successful normal execution also closes the circuit and resets counters.

## Secret handling

- Adapter credentials live in construction-time closures (for example the OpenAI-compatible
  client); the lifecycle state never copies them.
- `listProviders()` returns an explicit whitelist of metadata fields; adapter object fields
  such as `apiKey` or `headers` are never serialized.
- Recorded error codes and audit events contain error codes only; request headers and
  response bodies are not persisted.

## Tests

- `apps/api/test/provider-lifecycle.test.js` — classification, transition table,
  threshold opening, transient degradation, probe recovery, disabled lock, zero threshold,
  and snapshot redaction.
- `apps/api/test/multi-model-router.test.js` — circuit opening/blocking, probe recovery,
  transient recovery, preflight non-mutation, and listing redaction.
- `apps/api/test/multi-model-api.test.js` — API metadata shape and 503 mapping for
  `provider_circuit_open`.

## Verified limits (not implemented here)

- State is process-local and resets on API/worker restart; durable cross-process health
  aggregation, external health probes, monitoring, and alerts remain roadmap items.
- No live provider connectivity claim: tests use deterministic mock or injected failures.
- This policy does not add payments, billing, or provider provisioning.
