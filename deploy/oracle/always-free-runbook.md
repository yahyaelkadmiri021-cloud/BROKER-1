# Oracle Cloud Always Free deployment runbook

This runbook prepares a cautious single-VM deployment of BROKER-1. It does not provision resources or guarantee that Oracle has capacity in the user's home region.

## 1. Free-tier guardrails

Use only resources that the OCI Console explicitly labels **Always Free eligible**.

For the current documented A1 allowance, the upper bound is 2 OCPUs and 12 GB RAM total per tenancy, with 200 GB combined boot/block-volume storage in the home region. A single `VM.Standard.A1.Flex` VM configured at no more than 2 OCPUs and 12 GB RAM is the preferred shape for the existing API, worker, Qdrant, and backup containers, subject to region capacity and image availability.

- Choose the tenancy's home region before provisioning; Always Free compute must be created there.
- Choose an Ubuntu or Oracle Linux image marked Always Free eligible and compatible with ARM64.
- Keep the boot volume at the minimum offered size and within the tenancy's shared 200 GB Always Free storage allowance.
- Do not create a paid load balancer, paid compute shape, extra volume, managed database, paid support, or paid trial resource.
- Do not upgrade to Pay As You Go and do not consume the promotional trial credits.
- Stop if the Console does not clearly label every selected resource Always Free eligible.
- Oracle may reclaim idle Always Free compute under its published inactivity policy; this is not a contractual 24/7 SLA.

Official references:
- https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm
- https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm

## 2. Network and account safety

1. Use an SSH key pair; do not enable password-based SSH.
2. Restrict SSH ingress to the administrator's current IP address in an NSG or security list.
3. Do not expose the Docker API, SQLite files, Qdrant port 6333, or the API's port 3000 directly to the public internet.
4. Before public access, place a reviewed TLS reverse proxy in front of the API and expose only HTTPS. The API currently has early-MVP security limitations and is not approved for real customer or financial data.
5. Keep the SSH private key and all application secrets outside the repository and cloud-init user-data.

## 3. Prepare the VM

After the VM is created and reachable by SSH, install Docker Engine and the Docker Compose plugin using the official instructions for the selected Linux distribution. Confirm:

```bash
docker --version
docker compose version
uname -m
```

For an A1 VM, `uname -m` should report `aarch64`. Confirm that every image used by the Compose file supports the VM architecture before starting services.

## 4. Deploy without enabling paid model calls

Clone the public repository and create a private environment file:

```bash
git clone https://github.com/yahyaelkadmiri021-cloud/BROKER-1.git
cd BROKER-1
umask 077
cp .env.example .env
openssl rand -base64 48
```

Put a newly generated value of at least 32 characters in `BROKER_AUTH_SECRET` in `.env`. Keep model-provider and embedding credentials empty. Do not paste secrets into GitHub Issues, PR comments, or source files.

Set the API port mapping to loopback only in `.env`:

```dotenv
PORT=127.0.0.1:3000
```

Then start the existing stack:

```bash
docker compose config --quiet
docker compose up -d --build
docker compose ps
curl --fail http://127.0.0.1:3000/health
```

The Compose stack starts the API, task worker, local backup scheduler, and Qdrant. API and worker share the named `broker_data` volume. Keep Qdrant's port private.

## 5. Verify real execution

Do not treat a healthy API response as proof that the worker is processing tasks.

- Confirm the API container is healthy.
- Confirm the worker container remains running and its heartbeat appears in `/health`.
- Create a harmless test task using a test account and the deterministic mock provider.
- Verify the task moves through assignment and completion without setting any paid model credentials.
- Restart the worker and API; verify records remain present.
- Inspect backup output and complete a restore test against a separate test database before storing real data.

Example operational commands:

```bash
docker compose logs --tail=100 broker broker-worker broker-backup
docker compose exec broker node -e "fetch('http://127.0.0.1:3000/health').then(async r => { console.log(await r.text()); process.exit(r.ok ? 0 : 1); })"
```

## 6. Known limitations

- This is a single-VM deployment: it is not highly available.
- The current backup scheduler stores backups on the same named volume as the primary database; this is not off-site backup.
- OCI Always Free capacity and idle-resource reclamation mean continuous availability is not guaranteed.
- The app still lacks a completed production security review and several production marketplace controls.
- Provider/model calls remain disabled until a separate explicit budget and provider approval are supplied.

## 7. Completion evidence

Record the following before describing this as deployed:
- OCI tenancy and home region confirmed.
- Every provisioned resource visibly marked Always Free eligible.
- VM shape and boot-volume quota verified.
- API and worker container status captured.
- Real API-to-worker test task completed.
- Restart persistence test passed.
- Backup restore test passed.
- TLS, access controls, and monitoring reviewed.

Until those checks are completed, status remains **deployment prepared only; not provisioned or verified 24/7**.
