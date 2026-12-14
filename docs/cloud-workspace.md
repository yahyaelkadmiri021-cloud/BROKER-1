# BROKER-1 Cloud Development Workspace

## Purpose

Use a disposable, recoverable cloud development session for repository inspection,
implementation, and tests without depending on a personal computer being online.
The current workspace is a Vercel Sandbox named broker1-deploy in the connected
Vercel project. Its current profile is 2 vCPUs, 4 GB RAM, and Node.js 24.

## Recovery model

The named sandbox is persistent, but an individual execution session is time-limited.
When a session stops, resume the named sandbox from its latest saved snapshot and
continue in a new session. Save a new snapshot after meaningful, verified changes.
A snapshot is a recovery point, not a continuously running server or a substitute
for a production deployment. Snapshot retention and sandbox availability depend on
the Vercel account and project limits.

## Repository setup

1. Open the named sandbox in the connected Vercel project.
2. Clone this repository and check out cloud-dev-setup (or the explicitly approved
   working branch):

   ```bash
   git clone --branch cloud-dev-setup https://github.com/yahyaelkadmiri021-cloud/BROKER-1.git
   cd BROKER-1
   ```

3. Run the repeatable local validation:

   ```bash
   bash scripts/cloud-workspace-check.sh
   ```

The script checks the Node.js major version, installs workspace dependencies, and
runs the complete npm workspace test suite. It does not deploy, push, merge, or
publish anything.

## Existing development container

.devcontainer/devcontainer.json provides an Ubuntu-based development container,
Node.js 24, Git, dependency installation, and port forwarding for the API/dashboard
on port 3000.

## Safe operating rules

- Never put API keys, passwords, tokens, or production data in the repository,
  snapshots, logs, or issue descriptions.
- Use environment variables or the platform's secret manager for credentials.
- Keep test and development databases separate from production data.
- Run tests before creating a pull request.
- Treat a green test run as evidence for that tested commit only.
- Do not deploy, merge, or change production infrastructure without explicit approval.
- Record the branch and commit SHA for each saved snapshot so recovery is traceable.

## Current limitations

- A recoverable sandbox is not an always-on 24/7 computer; sessions can stop and
  must be resumed.
- A saved snapshot does not automatically synchronize uncommitted files to GitHub.
- The multi-model Activepieces workflow currently analyses GitHub Issues in a
  sequential chain. Its successful mock-data test does not prove a live GitHub
  trigger payload or a production run.
- Continuous availability for the BROKER API and worker requires a separately
  configured hosting service, persistent database/volume, secrets, health checks,
  and a reviewed deployment.
