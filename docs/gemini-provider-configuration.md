# Gemini provider configuration

BROKER starts with the local `mock` provider and a zero external-call budget. Gemini is opt-in.

## Required environment

Set these values in the deployment secret manager (not in Git):

- `GEMINI_API_KEY`: API key created in Google AI Studio.
- `GEMINI_MODEL`: a model ID currently available to the Google AI Studio project.
- `GEMINI_ESTIMATED_COST_USD`: a positive internal per-call estimate used by BROKER's guard.
- `BROKER_AI_MAX_COST_USD`: a positive internal maximum for one model execution.
- `BROKER_AI_DEFAULT_PROVIDER=gemini`: optional; selects Gemini as the default after it passes the checks.

The endpoint defaults to Google's OpenAI-compatible endpoint:
`https://generativelanguage.googleapis.com/v1beta/openai/`

BROKER enables Gemini only when the key, model, positive estimate, and positive internal budget are all present. Otherwise Gemini is reported as disabled and the local mock remains the default. Requests above the configured internal budget are rejected before the provider is called.

## Important cost limitation

The estimate and budget are application-side safeguards, not Google billing controls, not a guaranteed price, and not a guarantee that an API call is free. They do not cap provider-side charges. Before enabling a real key, verify the Google AI Studio project is on the intended Free Tier, do not link billing if you want to avoid paid usage, and check current model eligibility and quotas in AI Studio. If the free quota is exhausted, stop testing; do not attach billing as a workaround.

Never commit API keys or paste them into issues, chat, logs, or source files. Add them only to the host's secret manager. Do not send private customer, payment, or credential data to model providers.

## Verification

1. Start with all Gemini settings empty and confirm `GET /api/v1/ai/providers` reports `mock` enabled and `gemini` disabled.
2. Add the required Gemini settings in the host secret manager.
3. Confirm the provider status endpoint reports Gemini enabled without returning the API key.
4. Run a non-sensitive smoke test using `POST /api/v1/ai/execute` with `providerId: "gemini"`.
5. Stop testing if Google reports a quota or billing error. Never infer that the internal budget limits external billing.
