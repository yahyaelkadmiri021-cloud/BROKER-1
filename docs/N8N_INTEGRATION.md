# BROKER + n8n integration (hybrid architecture)

## Current verified baseline

- Repository: `yahyaelkadmiri021-cloud/BROKER-1`
- Default branch: `viralyze-ai-app`
- API: Node.js; persistence: SQLite; background worker and backup scheduler: Docker Compose; vector retrieval: Qdrant when configured.
- The public, read-only `GET /health` endpoint reports API status and aggregate worker heartbeat counts.
- The latest default-branch CI run inspected for this integration was run #1037 and completed successfully. This is baseline evidence, not a test of an n8n instance.

## Integration boundary

Use n8n as an external workflow/orchestration adapter, not as BROKER's source of truth. Keep business rules, identity, authorization, idempotency, audit records, order state, and money calculations in the BROKER API/database. n8n should call documented API endpoints over HTTPS.

Initial permissions are read-only. Do not put provider keys, BROKER auth tokens, or customer data in workflow JSON. Do not use arbitrary URLs supplied by an agent. Any future write workflow must use a dedicated least-privilege credential, an allowlisted endpoint, an idempotency key, server-side authorization, audit logging, and an explicit owner approval gate for consequential actions.

## Included workflow

`workflows/n8n/broker-health-monitor.json` is an inactive, manually triggered n8n workflow:

1. Calls `GET https://YOUR-BROKER-HOST/health`.
2. Fails if the API response does not report `status: ok`.
3. Normalizes active/stale worker counts and the last heartbeat timestamp.
4. Performs no writes and sends no external messages.

### Import and configure

1. In n8n, choose **Workflows → Import from File** and select the JSON file.
2. Open **Read BROKER health** and replace `https://YOUR-BROKER-HOST` with the HTTPS origin of your deployed BROKER API (do not include `/health` twice).
3. Save, then click **Execute Workflow**.
4. Confirm the final node reports `apiStatus: ok`. Check `workerHealth` separately: `no-active-worker` is not healthy worker coverage even if the API itself is up.
5. Keep the workflow inactive until you deliberately choose a schedule and alert destination.

## Not yet connected or verified

- No n8n instance or n8n credential is connected to this ChatGPT session, so importing, activating, and executing the workflow against a live BROKER host cannot be done or claimed here.
- The repository tree inspected on `viralyze-ai-app` did not contain exported n8n workflows.
- No live BROKER deployment URL was verified.
- This first workflow is a health-monitoring adapter only. It does not submit orchestrations, create tasks, contact suppliers, or perform commerce actions.

## Next integration phases

1. Add authenticated, owner-scoped read workflows for provider status, tasks, orchestrations, and audit events.
2. Define a dedicated n8n service identity/token lifecycle; never reuse a human's long-lived token in exported workflow JSON.
3. Add write workflows only after API authorization, exact-action approvals, idempotency, and audit tests are demonstrated.
4. Add a staging environment and run end-to-end tests before scheduling or production activation.
