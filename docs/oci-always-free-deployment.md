# OCI Always Free Deployment Runbook (ARM64)

This guide is a deployment plan, not proof that a cloud instance exists. It uses only resources explicitly marked **Always Free** in the OCI Console. Do not select paid shapes, paid storage, load balancers, or upgrade the tenancy to Pay As You Go.

## 1. Free-resource target

For a small single-host Compose deployment, the intended target is:

- Shape: `VM.Standard.A1.Flex` (Ampere ARM64).
- Total allocation: at most 2 OCPUs and 12 GB RAM across the tenancy.
- Boot volume: start with the default 50 GB; it counts against the 200 GB Always Free combined boot/block-volume allowance.
- OS: Ubuntu Server ARM64 image marked Always Free eligible.
- Region: the tenancy home region for Always Free compute and block volume.
- Public IPv4: one ephemeral public IP if available; no paid reserved IP.
- One VM runs API, worker, backup scheduler, and Qdrant in Docker Compose.

Oracle may report host-capacity errors. If the A1 shape is unavailable, wait or stop; do not select a paid shape as a workaround. Oracle may reclaim idle Always Free compute when CPU, network, and (for A1) memory utilization remain below its published thresholds over a seven-day period. This is not a guaranteed production SLA.

## 2. Create the VM safely

1. Create one OCI Free Tier tenancy using the official Free Tier flow. One account per person. Keep it in the Free/Always Free state; do not upgrade to Pay As You Go.
2. In the tenancy home region, create a VM using the exact A1.Flex shape and stay within 2 OCPUs / 12 GB total.
3. Choose Ubuntu Server ARM64 and the smallest practical boot volume (50 GB).
4. Generate an SSH key pair on your own device and upload only the public key. Keep the private key private.
5. Use a public subnet with an ephemeral public IPv4 address only if available without charge.
6. In the VCN security list or Network Security Group, allow:
   - TCP 22 only from your current public IP (/32), not from the whole internet.
   - TCP 80 and 443 from the internet for a domain with HTTPS.
   - Do **not** open TCP 3000, 6333, or Docker's remote API port.
7. Do not create paid block volumes, load balancers, NAT gateways, or other resources that are not clearly marked Always Free.

If the Console shows a price, a paid label, a quota warning that requires an upgrade, or an uncertain charge, cancel that step.

## 3. Install Docker on Ubuntu ARM64

Connect using your SSH private key from your own device:

```bash
ssh ubuntu@YOUR_VM_PUBLIC_IP
```

Install Docker Engine and the Compose plugin using Docker's official Ubuntu instructions. Verify:

```bash
docker --version
docker compose version
```

Do not enable the Docker daemon's unauthenticated TCP socket.

## 4. Deploy BROKER-1 with persistent volumes

The repository is public. Clone the approved default branch after the deployment changes have been reviewed and merged:

```bash
git clone --branch viralyze-ai-app https://github.com/yahyaelkadmiri021-cloud/BROKER-1.git
cd BROKER-1
```

Create a private environment file on the VM. Do not commit it or paste its secret into chat:

```bash
umask 077
cat > .env <<EOF
PORT=127.0.0.1:3000
BROKER_AUTH_SECRET=$(openssl rand -base64 48)
BROKER_LLM_BASE_URL=https://api.openai.com/v1
BROKER_LLM_MODEL=
BROKER_LLM_API_KEY=
BROKER_EMBEDDING_BASE_URL=
BROKER_EMBEDDING_MODEL=
BROKER_EMBEDDING_API_KEY=
EOF
chmod 600 .env
```

The LLM and embedding settings are intentionally blank. BROKER's API, worker, scheduled backups, and Qdrant can start without provider credentials, but model-backed work and embeddings will not run until a provider is configured. Do not assume provider APIs are free.

The host-side bind in `PORT` keeps the API reachable only from the VM itself. The Compose file continues to expose Qdrant only on the internal Docker network. Start the stack:

```bash
docker compose config
docker compose up -d --build
docker compose ps
curl --fail http://127.0.0.1:3000/health
```

Named volumes `broker_data` and `qdrant_data` preserve SQLite/backups and Qdrant data across container recreation. They do not protect against loss of the VM or its boot volume.

## 5. HTTPS before public use

Do not expose the API directly on port 3000. Before public use:

1. Obtain a domain you control and create an A record pointing to the VM's public IPv4 address.
2. Install Caddy from its official Ubuntu package instructions.
3. Configure a Caddy site for that domain with `reverse_proxy 127.0.0.1:3000`.
4. Allow inbound TCP 80 and 443 in OCI and the host firewall; keep port 3000 private.
5. Confirm the certificate is issued and HTTPS works before sharing the service URL.

If no domain is available, keep the service private and use an SSH tunnel for local testing instead of publishing an unencrypted endpoint.

## 6. Health, restart, and backups

```bash
docker compose ps
docker compose logs --tail=100 broker broker-worker broker-backup qdrant
curl --fail http://127.0.0.1:3000/health
```

Compose uses restart policies and health checks. The backup scheduler writes SQLite snapshots into `broker_data` and retains a configured local history. These snapshots are on the same VM volume; they are not disaster recovery. Copy encrypted backups to a separate off-host destination only after confirming that destination's Always Free quota, access policy, and API request limits. OCI Object Storage has a small Always Free allowance; never enable a paid tier or exceed the allowance.

## 7. Cost and operational guardrails

- Use only Console resources explicitly labelled Always Free and within the published tenancy limits.
- Do not switch to Pay As You Go, add a payment-based upgrade, select paid shapes, or create billable networking/storage resources.
- Check OCI Limits, Quotas and Usage after creation and periodically thereafter.
- Keep the VM within the A1 free allocation and monitor disk usage, backups, RAM, CPU, and network.
- Always Free compute can be reclaimed for sustained idleness; this cannot be disabled by this repository.
- No deployment is complete until the VM is provisioned, Compose services are healthy, HTTPS is verified, data survives a VM/container restart, and a restore test has been run.

## Official references

- [Oracle Cloud Free Tier](https://www.oracle.com/cloud/free/)
- [OCI Always Free Resources and idle compute reclamation](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
- [OCI: Creating an instance](https://docs.oracle.com/en-us/iaas/Content/Compute/Tasks/launchinginstance.htm)
- [Docker Engine on Ubuntu](https://docs.docker.com/engine/install/ubuntu/)
- [Caddy installation](https://caddyserver.com/docs/install)
