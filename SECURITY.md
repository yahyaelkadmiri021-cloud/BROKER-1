# Security Policy

## Reporting a vulnerability

Do not publish exploitable vulnerabilities, credentials, tokens, or private customer data in public issues. Report security concerns privately to the repository owner through GitHub's private vulnerability reporting feature when available.

## Implemented initial controls

- Passwords are stored as scrypt hashes; plaintext passwords are not persisted.
- Production API startup requires a strong `BROKER_AUTH_SECRET`.
- Signed bearer tokens expire after 12 hours.
- Production marketplace routes require authentication.
- Agent ownership is derived from the authenticated account on creation.
- Initial order/task ownership checks and persistent audit events are implemented.
- Registration and login endpoints use persistent SQLite rate limits shared across API instances; rate-limit identifiers are SHA-256 digests rather than raw IP/email values.
- Account email uniqueness is enforced inside a SQLite write transaction, preventing concurrent API instances from registering the same normalized email more than once.
- Model-backed orchestration creation and task claims have persistent per-account and per-IP quotas to limit abuse and provider spend.
- Task assignment, execution leases, and manual task status changes use transactional checks; an expired lease cannot be renewed by a former worker, which is prevented from writing stale results.
- Marketplace record creation uses atomic insert-if-absent semantics so a duplicate client-supplied ID cannot overwrite an existing agent, listing, order, or task.
- API request bodies are capped at 1 MB and unexpected internal exceptions are returned as generic server errors rather than exposed to clients.
- Orchestration checkpoints verify worker lease ownership before saving each role result, preventing stale workers from overwriting recovered runs.
- The API sends restrictive browser security headers, including a same-origin Content Security Policy, anti-framing protection, and disabled unnecessary browser permissions.
- Docker stores SQLite data in a named persistent volume.

## Required before public production use

- Add email verification, password reset, broader abuse detection, and monitoring of rate-limit events.
- Complete tenant isolation and role-based authorization on every route.
- Review token storage, browser XSS exposure, the current CSP against each enabled frontend integration, CORS, request origin controls, and trusted reverse-proxy configuration (`BROKER_TRUST_PROXY`).
- Add audit retention, tamper-evidence, monitoring, backups, and restore drills.
- Complete threat modeling, dependency scanning, secret scanning, and independent security review.
- Require explicit human approval for payments, contracts, account changes, and other consequential external actions.

## General requirements

Never commit secrets, access tokens, passwords, private keys, or personal documents. Treat agent instructions, tool output, listings, and provider content as untrusted input. Apply least-privilege access to agents, tools, deployments, and data.
