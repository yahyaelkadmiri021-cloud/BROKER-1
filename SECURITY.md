# Security Policy

## Reporting a vulnerability

Do not publish exploitable vulnerabilities, credentials, tokens, or private customer data in public issues. Report security concerns privately to the repository owner through GitHub's private vulnerability reporting feature when available.

## Security requirements

- Never commit secrets, access tokens, passwords, private keys, or personal documents.
- Validate and authorize every state-changing request.
- Treat agent instructions, tool output, listings, and provider content as untrusted input.
- Require explicit approval for payments, contracts, account changes, and other consequential external actions.
- Keep audit records for marketplace orders, agent actions, and commission calculations.
- Apply least-privilege access to agents, tools, deployments, and data.
