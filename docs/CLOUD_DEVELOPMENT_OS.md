# BROKER Cloud Development OS

## Purpose

Provide one reproducible development environment and a safe, repeatable maintenance loop for BROKER-1 and future repositories.

## What this bootstrap provides

- A Codespaces-compatible devcontainer based on Node.js 24.
- Docker-in-Docker support for Compose and container validation.
- Port 3000 forwarding for the BROKER API/dashboard.
- A scheduled GitHub Actions maintenance check and a manual dispatch.
- A single documented operating policy for project discovery, prioritization, testing, review, and approvals.

## Operating loop

1. **Inventory** — inspect the default branch, open pull requests, CI status, roadmap, and project-specific instructions.
2. **Prioritize** — select one small, high-value, reversible task from the roadmap or an actionable CI failure.
3. **Isolate** — create a feature branch; never work directly on the default branch.
4. **Understand** — read relevant implementation, tests, architecture, and security constraints before editing.
5. **Implement** — make the smallest coherent change and add regression tests.
6. **Verify** — run the relevant tests, full `npm test`, and container checks when applicable.
7. **Review** — inspect the diff for security, tenant isolation, secrets, migrations, cost, and regressions.
8. **Publish for review** — open a pull request with evidence, test results, risks, and rollback notes.
9. **Learn** — record failures and follow-up tasks in the roadmap; never mark work complete without evidence.

## Autonomy and approval boundaries

The maintenance runner is read-only with respect to repository contents. It does not merge pull requests, deploy production, change secrets, access customer data, spend money, or perform irreversible migrations.

A coding agent may propose and implement changes only on an isolated branch with least-privilege credentials. Require human approval before:
- merging changes into the default branch;
- production or public deployment;
- enabling paid model/API/provider usage;
- changing credentials, secrets, billing, or access controls;
- destructive database migrations, data deletion, or customer-data access;
- payment, contract, legal, or external customer commitments.

Use mock AI providers and synthetic data by default. Never place API keys in source files, logs, issues, or pull-request descriptions.

## Runtime truth

GitHub Actions provides temporary hosted runners for scheduled checks; it is not a persistent computer. A Codespace is created separately by the repository owner using the GitHub Codespaces interface after this devcontainer is merged into the default branch. Codespaces availability, free quota, and idle timeout depend on the GitHub account and current plan.

This repository currently has no verified always-on cloud VM. Do not describe the system as 24/7 until a persistent runtime, its health checks, storage, restart policy, budget, and monitoring have all been configured and tested.

## Enablement

1. Review and merge this bootstrap pull request.
2. On GitHub, open the repository and choose **Code → Codespaces → Create codespace on viralyze-ai-app**.
3. Confirm the machine size and included quota before creating it. Choose the smallest suitable option.
4. In the Codespace terminal run `npm test`; use `npm run` to inspect available scripts.
5. Enable the scheduled GitHub Actions workflow after reviewing repository Actions settings and the included free quota.

## Current limits and next milestones

- The current GitHub connector can inspect and edit repository files and create branches/PRs, but cannot create or control a Codespace terminal.
- Scheduled Actions can verify the repository but cannot independently author safe code changes without a separately configured coding agent/model and scoped credentials.
- Next: add a project registry for multiple repositories, structured task queue, CI/PR inventory, agent execution adapter, patch safety checks, approval records, and run history.
- Do not configure any paid runtime or API without explicit approval.
