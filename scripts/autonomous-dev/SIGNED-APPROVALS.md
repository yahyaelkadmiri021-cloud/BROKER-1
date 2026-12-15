# Signed approval verification

This module adds detached Ed25519 verification for approval records.

## Security model

- The signature covers schema version, decision, reviewer label, task ID, proposal rule/path, exact patch SHA-256, approval time, and expiry time.
- The payload is canonicalized in a fixed field order and domain-separated with `BROKER-APPROVAL-ED25519-V1`.
- `keyId` selects a public key from a trusted map supplied by the caller. Unknown keys fail closed.
- Only Ed25519 public keys are accepted.
- The private key must remain outside the repository and outside agent-controlled workflows.
- A valid signature proves possession of the private key. It does not independently prove a person's legal identity; the operator must securely bind the key ID to the intended human reviewer.

## Current integration boundary

This verifier is deliberately a separate, tested primitive. The existing approved-task pipeline still validates approval metadata and does **not** call this verifier yet. Do not treat PR #111's pipeline as cryptographically authenticated or enable autonomous approvals until a trusted public key is provisioned out-of-band and this verifier is wired into the execution path with negative tests.

## Tests

```sh
node --test scripts/autonomous-dev/verify-signed-approval.test.mjs
```
