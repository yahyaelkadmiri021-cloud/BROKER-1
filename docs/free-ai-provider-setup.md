# Free-tier AI provider setup (BROKER-1)

This guide enables a **small, manual Gemini API smoke test**. It does not make BROKER production-ready or guarantee 24/7 operation.

## Important billing boundary

- Create/use an API key only for a Google AI Studio project explicitly shown as **Free**.
- Do not link Cloud Billing to that project. Do not upgrade it to a paid tier.
- Confirm the selected model is marked free in the current Gemini API pricing page and that its free-tier quota is visible in AI Studio.
- If the free quota is exhausted, stop and wait for quota reset. Do not add billing or switch to a paid key.
- BROKER's `BROKER_AI_MAX_COST_USD` is an application-side estimated-cost guardrail, **not** a Google billing cap and not proof that a provider call is free.
- Google may use data submitted on the free tier to improve its products. Do not send secrets, personal data, customer records, payment data, or confidential supplier information.

Official pages:
- API key management: https://aistudio.google.com/app/apikey
- Billing and tiers: https://ai.google.dev/gemini-api/docs/billing
- Rate limits: https://ai.google.dev/gemini-api/docs/rate-limits
- Pricing: https://ai.google.dev/gemini-api/docs/pricing

## Configure a local test

1. In Google AI Studio, create or select a project whose plan is **Free** and create an API key for that project.
2. Keep the key private. Never paste it into GitHub source, an issue, a chat, or a committed `.env` file.
3. Copy `.env.example` to a local `.env` file (already ignored by Git).
4. Set the following values in the local `.env` file. Choose a model name currently marked free in your own AI Studio project and the official pricing page; availability changes.

```dotenv
GEMINI_API_KEY=your_free_tier_key
GEMINI_MODEL=your_current_free_model_id
GEMINI_ESTIMATED_COST_USD=0.000001
BROKER_AI_MAX_COST_USD=0.001
BROKER_AI_DEFAULT_PROVIDER=gemini
BROKER_AI_ROUTING_MODE=default
```

The tiny positive estimate and budget above exist only because the current router requires a positive estimate and positive application budget before enabling an external provider. They are **not** Google's price, a spend cap, or a guarantee of free usage. Keep the Google project on the Free tier with billing unlinked.

5. Start the API and worker only for a short manual test. Do not expose the service publicly.
6. Check the provider status endpoint `GET /api/v1/ai/providers`, then submit one harmless test task. Verify the returned provider is `gemini` (not `mock`) and inspect the budget status.
7. If Google returns quota/rate-limit errors, stop testing; do not add billing to work around them.

## Deployment secrets

When a deployment target has been explicitly selected and verified as free, add the same values through that host's encrypted runtime-secret settings. Do not commit secrets to this repository or put them in build logs. Never assume GitHub Actions repository secrets are automatically available to the running application.

## Current limitations

- A provider key is user-owned; BROKER cannot mint a real Google API key without access to the user's Google account.
- Free-tier quotas are model- and project-specific and can change.
- This setup is for a controlled smoke test only. The repository README still lists production gaps, including complete authorization, abuse prevention, monitoring, dispute/payment workflows, and a completed security review.
- Do not use this setup for real customer data or autonomous purchasing.
