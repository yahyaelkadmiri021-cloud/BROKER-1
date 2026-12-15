# Cloud development workspace

## Purpose
BROKER-1 includes a GitHub Codespaces-compatible development container in `.devcontainer/devcontainer.json`. It provides a browser-based Ubuntu/Node.js 24 workspace, installs repository dependencies, and forwards port 3000 for the application. This is the intended development computer for contributors who do not own a local computer.

## Important distinction
A checked-in devcontainer configuration is a reproducible workspace definition; it is **not** proof that a Codespace has been provisioned or is currently running. Creating, starting, stopping, and billing a Codespace must be done through the GitHub account UI. The connected automation available to this project does not currently expose a Codespaces create/start/status API.

## Create and open it from a phone
1. Sign in to GitHub in the browser using the account that has access to this repository.
2. Open https://github.com/yahyaelkadmiri021-cloud/BROKER-1
3. Open the green **Code** menu, choose **Codespaces**, then **Create codespace on viralyze-ai-app**.
4. Wait for the dev container to finish building and for `npm install --ignore-scripts` to complete.
5. In the Codespaces browser editor, open **Terminal → New Terminal** and run:

```bash
node --version
npm --version
npm test
docker compose config --quiet
```

6. To start the API for a development smoke test, set a temporary local-only secret and start the workspace API:

```bash
export BROKER_AUTH_SECRET="$(openssl rand -base64 48)"
npm --workspace @broker/api start
```

7. Open the **Ports** tab, find port 3000, and open its forwarded URL. Keep the port private; do not change the application to bind publicly without a reviewed deployment configuration.
8. Use the Source Control panel to inspect changes, create a feature branch, commit, and open a pull request.

The workspace may incur GitHub Codespaces usage against the account's included quota or paid allowance. Stop or delete the Codespace when finished if it is not needed. Do not leave it running 24/7 merely to keep a development shell alive.

## What runs automatically
- The devcontainer installs Node.js 24 and repository dependencies when the Codespace is created.
- GitHub Actions runs repository CI for pushes and pull requests.
- A scheduled maintenance workflow runs repository tests and container validation once per day and retains a short report artifact.

## What does not run automatically
- The Codespace is not guaranteed to stay alive 24/7.
- The scheduled workflow is a read-only health check; it does not let an AI agent rewrite code or merge changes.
- BROKER's model-backed workers require separately configured provider credentials and a deployed API/worker environment. Calls may cost money.
- Production hosting, secrets, monitoring, backups, and payments are not created by opening a Codespace.

## Troubleshooting
- If the build fails, open the Codespaces creation log and inspect the failing `postCreateCommand`.
- If dependencies fail, run `npm install --ignore-scripts` in the terminal and then `npm test`.
- If port 3000 is not visible, confirm the API process is running and inspect the terminal output.
- If Docker is unavailable in the Codespace, use the repository CI container job as the source of truth for container build validation.
- Never paste tokens, API keys, passwords, private keys, or production database contents into chat or commit them to the repository.
