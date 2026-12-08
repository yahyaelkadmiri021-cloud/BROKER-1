# BROKER Agent Roles

The role contracts in this directory describe intended responsibilities and safety boundaries.

- [CEO Agent](./ceo.md): planning, delegation, and progress reporting.
- [Engineering Agent](./engineering.md): implementation, tests, and maintenance.
- [Network Manager](./network-manager.md): agent/provider onboarding and matching.

These are role specifications, not deployed autonomous agents. The core package now contains a basic task lifecycle and capability-based assignment primitive. A real agent runtime still needs model/provider configuration, authenticated tool adapters, durable task storage, scheduling, retries, observability, and explicit approval workflows.
