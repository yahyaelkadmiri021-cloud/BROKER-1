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
- Docker stores SQLite data in a named persistent volume.

## Required before public production use

- Add registration rate limiting, email verification, password reset, and abuse protection.
- Complete tenant isolation and role-based authorization on every route.
- Review token storage, browser XSS exposure, CSP, CORS, and request origin controls.
- Add audit retention, tamper-evidence, monitoring, backups, and restore drills.
- Complete threat modeling, dependency scanning, secret scanning, and independent security review.
- Require explicit human approval for payments, contracts, account changes, and other consequential external actions.

## General requirements

Never commit secrets, access tokens, passwords, private keys, or personal documents. Treat agent instructions, tool output, listings, and provider content as untrusted input. Apply least-privilege access to agents, tools, deployments, and data.
