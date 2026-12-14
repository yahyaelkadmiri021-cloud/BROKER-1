# BROKER-1 Deployment Readiness

## Why a successful HTTP response is not enough

The live API's GET /health response is expected to identify itself as:

- status: "ok"
- service: "broker-api"

A static landing-page mirror may also return HTTP 200. It is not an API deployment and must not be treated as one. Run the strict check with:

    node scripts/check-live-health.mjs https://YOUR_API_HOST/health

The checker rejects non-JSON responses, HTTP errors, static mirrors, and services that do not identify as broker-api. Run it against a health URL reachable by the shell running the check; if the host is protected by an interactive platform login, use the host's supported authenticated health-check mechanism or a public API hostname.

## Verified state (2026-12-14)

- GitHub Actions CI for the cloud-workspace-bootstrap commit passed.
- The repository API can run locally and exposes a real /health handler.
- The currently inspected Vercel production deployment returned HTTP 200 from /health, but its payload identified itself as static-mirror and stated that POST endpoints require a live API deployment.
- Therefore, the inspected Vercel URL is not evidence of a live API or worker.
- No persistent production database or continuously running worker host has been verified.

## Production gates

Do not announce a production API as live until all of these are verified:

1. Deploy the Node.js API to a host that supports the repository's runtime and health route.
2. Configure a durable database/storage location. The current SQLite store must not rely on an ephemeral serverless filesystem.
3. Run the worker as a separate supervised process against the same durable store.
4. Set secrets through the host's secret manager; never commit them or place them in snapshots.
5. Verify GET /health using the strict checker above.
6. Verify a real authenticated API operation and confirm worker heartbeat freshness.
7. Verify backup and restore from the production data store.

A Vercel Sandbox snapshot is a recoverable development checkpoint, not an always-on API host or production database.
