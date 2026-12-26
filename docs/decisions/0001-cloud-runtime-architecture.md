# ADR: Cloud runtime architecture for BROKER-1

- Status: Proposed; Oracle Cloud Always Free is the leading candidate, not yet verified in the user's account
- Date: 2026-12-14
- Scope: API, background worker, persistence, and free-tier deployment constraints

## Context

The current application is not a stateless web-only service:

- The API and worker are separate Node.js processes.
- The worker is a long-running polling loop; it claims tasks, renews leases, writes results, and reports heartbeats.
- Both processes must use the same durable SQLite database file through `BROKER_DB_PATH`.
- The storage adapter uses Node's `node:sqlite` `DatabaseSync` API and synchronous filesystem access.
- Docker Compose currently supplies the shared `broker_data` volume for API, worker, and backups.

A successful GitHub Actions test/build or a static website response does not provide an always-on API, shared persistent storage, or a running task worker.

## Decision

Do not deploy the current API/worker unchanged to a serverless runtime or claim a free 24/7 deployment until all runtime and storage requirements are proven.

Do not treat Cloudflare Workers + D1 as a drop-in replacement:
- Workers do not run this Node process as a permanent polling daemon.
- D1 is accessed through a service binding/API, not as the same local SQLite file opened by `DatabaseSync`.
- The current synchronous store and shared-file assumptions must be replaced, not hidden behind a deployment setting.

## Free-tier hosting assessment

### Candidate A — Oracle Cloud Infrastructure Always Free

This is currently the strongest candidate for the existing Docker Compose architecture because Oracle documents Always Free compute and block-volume resources that can host a regular Linux VM with a durable local filesystem.

Official limits currently documented by Oracle include:
- Ampere A1: 1,500 OCPU-hours and 9,000 GB-hours per month, equivalent to up to 2 OCPUs and 12 GB RAM continuously for an Always Free tenancy.
- Up to 200 GB combined Always Free boot and block-volume storage in the home region.
- Always Free compute must be provisioned in the tenancy's home region.
- Capacity is not guaranteed; an out-of-host-capacity response may require waiting or trying another availability domain.
- Oracle may reclaim idle Always Free compute if CPU, network, and (for A1) memory utilization remain below its published thresholds for seven days.

Sources:
- [Oracle Always Free resources and compute constraints](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
- [Oracle Free Tier account and trial rules](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm)

Proposed safe shape, only if the Console explicitly marks it Always Free eligible:
- One `VM.Standard.A1.Flex` instance, at most 2 OCPUs and 12 GB RAM total.
- Ubuntu or Oracle Linux image marked Always Free eligible.
- Boot volume kept within the shared 200 GB Always Free block-volume allowance (the minimum boot volume is documented as 47 GB).
- One VM running the API, worker, and backup scheduler through the existing Compose setup, sharing the same named volume.
- No paid load balancer, managed database, paid compute shape, extra volume, or trial-credit resource.

This remains a candidate, not a deployment. The user's OCI account, home region, shape availability, Always Free eligibility, and billing safeguards have not been checked. Oracle signup commonly requires a payment card for identity verification; do not proceed if the user does not accept that requirement. Do not upgrade to Pay As You Go or consume promotional trial credits.

### Candidate B — Render Free

Not suitable for the current always-on worker + SQLite design:
- Free web services spin down after 15 minutes without inbound traffic.
- Their local filesystem is ephemeral; SQLite files are lost on restart, redeploy, or spin-down.
- Persistent disks, background workers, and cron jobs require paid compute.
- Free Postgres expires after 30 days.

Source: [Render free service limitations](https://render.com/docs/free)

### Candidate C — Koyeb Free

Not suitable for the current architecture:
- One free web service has 512 MB RAM, 0.1 vCPU, and 2 GB SSD.
- Free instances cannot be Worker Services and cannot attach persistent volumes.
- They scale to zero after one hour without traffic.

Source: [Koyeb instance types and free instance limitations](https://www.koyeb.com/docs/reference/instances)

### Candidate D — Cloudflare Workers + D1

Potentially suitable only after a separate serverless redesign:
- Workers Free has a published 100,000 requests/day limit and 10 ms CPU time per invocation.
- D1 Free documents a 500 MB maximum database size, 5 GB account storage, and 50 read-query subrequests per Worker invocation.
- The current Node polling worker and synchronous `DatabaseSync` store cannot be deployed unchanged.
- D1 free daily read/write limits are enforced; when exceeded, queries fail until the daily reset.

Sources:
- [Workers platform limits](https://developers.cloudflare.com/workers/platform/limits/)
- [D1 platform limits](https://developers.cloudflare.com/d1/platform/limits/)
- [D1 free-tier limit enforcement](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/)

## Recommended path

1. Verify whether the user already has an OCI tenancy and whether its home region offers the Always Free A1 shape.
2. If the user approves OCI and the Console confirms every selected resource is Always Free, prepare one VM and run the existing Compose deployment with a durable volume.
3. Set compartment quotas and billing alerts/limits where available; select only resources explicitly marked Always Free eligible.
4. Keep provider/model APIs disabled unless separately budgeted and approved.
5. Test API + worker task execution, restarts, lease recovery, backups, and restore before calling it production-ready.
6. If OCI cannot be used, pursue a serverless/event-driven redesign rather than forcing the current architecture onto a sleeping free web host.

## Non-goals

- No provider account creation, billing activation, paid trial, card requirement, quota increase, or resource provisioning without explicit user approval.
- No production secrets in GitHub or source files.
- No model API calls or supplier/customer outreach.
- No merge or deployment approval is implied by this ADR.

## Required evidence before calling the service production-ready

- API and worker run on the selected platform for a measured soak period.
- A task is created, claimed, executed, and completed across the real API/worker boundary.
- Worker restart and lease-expiry recovery are demonstrated.
- Concurrent API/worker access and database locking are tested.
- Backup integrity and restore are demonstrated using a separate test database.
- Health/alerting, log retention, quotas, and failure behavior are documented.
- Authentication, authorization, abuse controls, and security review gates are closed.

## Current conclusion

Oracle Always Free is the leading candidate for hosting the current Node + SQLite + worker stack, but no OCI account or VM has been verified or provisioned. Keep deployment status as **not deployed / no verified 24-7 runtime** until the evidence above exists.
