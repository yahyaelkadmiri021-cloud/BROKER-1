# Oracle Cloud Always Free deployment runbook

This runbook targets the Oracle Cloud Infrastructure (OCI) Always Free allowance documented on 14 December 2026. It does not create resources or upgrade an account.

## Free-tier limits to respect

- Ampere A1: 1,500 OCPU-hours and 9,000 GB-hours per month, equivalent to a maximum combined allocation of 2 OCPUs and 12 GB RAM continuously.
- Block Volume: 200 GB total in the tenancy home region, shared by boot and block volumes.
- The free allocation is available only in the tenancy home region. Confirm that each resource is labeled **Always Free-eligible** before creating it.
- Oracle documents idle-instance reclamation when CPU, network, and (for A1) memory utilization remain below its thresholds over a 7-day period. This means Always Free is not a guaranteed always-on production host.
- Capacity may be unavailable in a selected availability domain. Do not upgrade to Pay As You Go to solve capacity shortages when the requirement is zero spend.

Official references:
- https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm
- https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm
- https://www.oracle.com/cloud/free/faq/

## Account and billing safety

1. Use only the user's existing Oracle account, if one exists. Do not create duplicate accounts.
2. Oracle may request a phone number and an eligible credit/debit card for identity verification. A prepaid or virtual card may not be accepted.
3. Oracle says the card is not charged unless the account is upgraded. Never click **Upgrade**, **Pay As You Go**, or accept a paid offer for this zero-spend deployment.
4. Do not create resources that lack the **Always Free-eligible** label. Do not use trial credits as a substitute for Always Free.
5. Check the tenancy home region before provisioning. Always Free compute and block volumes must be created there.

## Suggested VM shape

Use one Ubuntu ARM64 VM.Standard.A1.Flex instance with at most 2 OCPUs and 12 GB memory. Use a 50 GB boot volume initially. The VM, boot volume, and any attached resources must each be marked Always Free-eligible. Do not allocate a second A1 instance or extra OCPUs/RAM.

This is a constrained pilot environment, not a production availability guarantee. Qdrant plus API, worker, and backup containers consume memory; monitor memory and disk before enabling optional services.

## VM bootstrap helper

After you have manually created and verified an Ubuntu ARM64 A1 VM whose compute and boot volume are explicitly marked **Always Free-eligible**, you can use the repository helper to prepare the host:

```bash
git clone --depth 1 https://github.com/yahyaelkadmiri021-cloud/BROKER-1.git /tmp/BROKER-1-bootstrap
sudo bash /tmp/BROKER-1-bootstrap/scripts/oci-bootstrap.sh
```

The helper installs Ubuntu Docker Engine/Compose packages, clones or fast-forward updates the repository under `/opt/BROKER-1`, creates a new `.env` with a random authentication secret only if no `.env` exists, locks its permissions, and runs the read-only preflight. It does not create OCI resources, edit security lists/NSGs, open ports, start containers, or enable paid model providers. Review the script before running it. If an existing `.env` is present, the helper preserves its contents and only restricts its file permissions.

If you prefer manual installation, continue with the steps below. Do not run both methods against the same installation directory at the same time.

## Network and application safety

1. Create a VCN and subnet only with Always Free-eligible networking resources.
2. Keep SSH access restricted to the owner's current public IP where possible. Never expose SSH to the whole internet.
3. Keep the BROKER API bound to localhost. Copy `.env.example` to `.env`, generate a unique secret locally, and retain `PORT=127.0.0.1:3000`.
4. Do not open TCP 3000 publicly. Add a reverse proxy with HTTPS before public access; keep its configuration and certificates separate from the application.
5. Leave `BROKER_TRUST_PROXY=false` unless the API is reachable only through a reverse proxy you control. If you enable it, set `BROKER_TRUSTED_PROXY_IPS` to the exact IP address(es) of that proxy; startup fails if the allowlist is missing or malformed. Configure the proxy to **overwrite** the incoming `X-Forwarded-For` header with the actual client address (for example, Nginx `$remote_addr`); do not append to a client-supplied value. The API honors forwarded addresses only when the immediate TCP peer matches the configured allowlist. Keep the API listener private and block direct public access to it.
6. Set `.env` permissions to 600. Never commit it or paste secrets into GitHub issues, chat, or source files.
7. Run the read-only preflight before starting services:

   ```bash
   chmod 600 .env
   bash scripts/oci-preflight.sh
   docker compose config --quiet
   ```

8. Only after reviewing the resource labels, network rules, secret, and expected costs, start the stack:

   ```bash
   docker compose up -d --build
   docker compose ps
   docker compose logs --tail=100 broker broker-worker broker-backup
   ```

9. Verify the API locally with `curl http://127.0.0.1:3000/health`. Confirm the worker heartbeat and backup logs. Test a backup restore before storing real data.

## Operational limits

- The app's internal estimated-cost/budget fields are not a provider billing cap.
- Keep model providers disabled (`BROKER_AI_DEFAULT_PROVIDER=mock`, budget 0) until the provider's own free quota and billing controls have been checked.
- Local SQLite backups in the same VM/volume do not protect against loss of the VM or volume. Export encrypted copies off-host only to a destination that is independently confirmed free.
- OCI Always Free does not include an uptime SLA or guaranteed capacity. Idle compute may be reclaimed. Do not promise 24/7 availability to customers on this tier.
- Never upgrade the tenancy or create paid resources to fix capacity, storage, bandwidth, or performance constraints.

## Current deployment state

Writing this runbook and passing CI does not mean an OCI account, VM, domain, HTTPS endpoint, or running deployment exists. Record the instance OCID, public IP, resource labels, region, health checks, and backup restore test only after they have actually been observed.
