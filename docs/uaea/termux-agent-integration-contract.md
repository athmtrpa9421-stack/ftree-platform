# UAEA Termux Agent Integration Contract

Status: design baseline; **not deployed**.

This document defines the safe boundary between FTREE governance, GitHub approval, the Cloudflare UAEA replay guard, and the Termux-AI execution agent. It is not evidence that these components are already connected.

## Required lifecycle

`Plan -> Govern -> Approve -> Execute -> Verify -> Report -> Improve`

Termux-AI is a subordinate executor. It must never approve its own plan, mint its own approval, or treat a local prompt as a remote UAEA approval receipt.

## Current verified infrastructure

- GitHub repository: `athmtrpa9421-stack/ftree-platform`, default branch `main`.
- GitHub Actions workflow: `.github/workflows/ci.yml`; checkout action is pinned to a full commit SHA.
- Cloudflare has a production Worker named `uaea-durable-replay-guard` with a Durable Object binding named `REPLAY_GUARD`.
- The Cloudflare inspection found no FTREE-named Worker, no custom route for the UAEA Worker, and Workers Logs/Traces disabled.
- The deployed Worker source and its API contract have not yet been inspected or matched to this document.

## Security invariants

1. Default deny. Missing configuration, network errors, invalid signatures, expired approvals, replayed approvals, mismatched hashes, and unknown action types all stop execution.
2. Human approval is mandatory for every write, script, package installation, Git mutation, database operation, network mutation, deployment, or privileged command.
3. Approval binds to an immutable plan hash, exact command hash, repository, commit SHA, actor, action scope, and expiry.
4. Approval receipts are single-use. Cloudflare Durable Object storage must atomically consume the receipt ID before execution is allowed.
5. Termux verifies a public-key signature locally. The signing private key must remain in Cloudflare secret storage; never put it in Termux, Git, logs, or ChatGPT.
6. No broad shell access is granted to the Cloudflare Worker. The Worker issues/consumes authorization receipts only; Termux executes locally after validation.
7. Every execution produces a result record containing request ID, receipt ID, hashes, timestamps, exit status, verification outcome, and evidence references. Do not store secrets or raw credential values.
8. A local interactive approval is not equivalent to a remote GitHub/Cloudflare approval.

## Proposed API contract (not yet implemented)

Base URL: the existing UAEA Worker URL, subject to source review and explicit versioned route configuration.

### Create approval receipt

`POST /v1/approvals`

Called only by a GitHub Actions job protected by a GitHub Environment requiring an authorized human reviewer. The job authenticates to the Worker with a dedicated GitHub Actions secret. The Worker must reject all other callers.

Request fields:
- `request_id`: random UUID generated for this plan.
- `plan_sha256`: lowercase 64-character SHA-256 digest.
- `command_sha256`: lowercase 64-character SHA-256 digest of the exact canonical command payload.
- `repository`: exact owner/name.
- `commit_sha`: immutable commit SHA.
- `action_scope`: one enumerated action class, never free-form shell authority.
- `approved_by`: GitHub actor recorded by the protected approval workflow.
- `expires_at`: short expiry, maximum five minutes from issuance.

Response: a signed receipt with a unique `receipt_id`, the same bound fields, and expiry. The signature is Ed25519 over canonical JSON. No secret key is returned.

### Consume receipt

`POST /v1/receipts/consume`

Termux submits the signed receipt. The Worker verifies issuer and expiry and atomically marks the receipt ID as consumed through the Durable Object. A repeated consume must fail. Termux independently verifies the Ed25519 signature and every bound field before allowing the exact approved action.

### Report evidence

`POST /v1/evidence`

Termux submits a bounded, secret-redacted execution result. The endpoint validates request/receipt linkage and stores or forwards the evidence record. The endpoint must not accept arbitrary SQL, shell commands, or file paths.

## GitHub Environment requirements

Before any live execution workflow can issue receipts, repository administrators must configure a protected environment named `uaea-approval` with required reviewers, prevent self-review where supported, and restrict deployment branches to reviewed automation branches. A workflow merely naming an Environment does not guarantee a human gate if that Environment has no protection rules.

The receipt-issuing workflow must:
- use `workflow_dispatch` or an explicitly reviewed PR event;
- request only minimum GitHub permissions;
- pin third-party Actions to full commit SHAs;
- wait at the protected Environment job before issuing a receipt;
- bind the approval to the exact commit and command hash;
- never run arbitrary user-provided shell text in the approval job.

## Cloudflare requirements

- Review the currently deployed `uaea-durable-replay-guard` source and compatibility date before changing it.
- Preserve the existing Durable Object namespace and migrations; do not replace the current Worker blindly.
- Keep the Ed25519 private key and GitHub-to-Worker authentication token as Cloudflare secrets.
- Enable Worker Logs/Traces with redaction before rollout.
- Add a versioned route only after the Worker API and tests are reviewed.
- Deploy to a preview environment first; production rollout requires a separate approval.

## Termux-AI requirements

- Keep governed mode enabled by default; autonomous mode must not override governance.
- Keep a narrow allowlist for simple read-only commands only.
- Route all other operations through a typed action planner; do not accept unrestricted shell text from remote requests.
- Require a valid, unexpired, unused receipt bound to the exact plan and action before execution.
- Verify results independently and report failures without retrying unsafe actions.
- If the remote gateway is unavailable, operate in read-only diagnostic mode only.

## Rollout gates

1. Inspect and archive the current Worker source and bindings.
2. Implement the versioned API without changing existing replay-guard behavior.
3. Add unit tests for expiry, signature tampering, wrong repository, wrong commit, wrong plan hash, wrong command hash, scope escalation, and replay.
4. Add Termux adapter tests for fail-closed network errors and receipt verification.
5. Validate GitHub Environment protection settings and action SHA pins.
6. Deploy preview and run non-mutating end-to-end tests.
7. Review evidence and logs; only then consider a separately approved production deployment.

## Explicit non-goals

This design does not give the agent unrestricted access to the phone, arbitrary accounts, credentials, the database, or production deployments. Human approval remains the authorization boundary. The current PR only records the contract and rollout gates; it does not activate the integration.
