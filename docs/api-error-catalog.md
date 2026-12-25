# API Error Code Catalog (v1, evidence-based)

Source of truth: `apps/api/src/server.js` and the core validators called by it.
This document only lists codes that exist on `viralyze-ai-app`; it does not define
new behavior. Unmerged drafts may add additional codes and must not be depended
on until they land (see `# Extension codes`).

## Response envelope

Every error response is JSON with a machine-readable `error` code and, where the
server adds context, a human-readable `message`:

```json
{ "error": "invalid_request", "message": "priceMinor must be a non-negative integer" }
```

HTTP classes used by this API:

| Class | Meaning in this service | Typical client action |
|---|---|---|
| 400 | Malformed payload or failed schema/business validation | Fix the request body before retrying |
| 401 | Missing or rejected credential | Authenticate with a valid token |
| 403 | Authenticated (or anonymous) caller lacks ownership/role/verification rights | Do not retry; request the correct account or scope |
| 404 | Route, resource, or referenced entity unknown | Verify the ID and URL |
| 409 | State conflict: duplicate ID, illegal transition, unavailable resource | Re-read current state, then retry a legal action |
| 413 | Body exceeds the accepted size cap | Reduce payload size |
| 422 | Core validator rejected a well-formed but semantically invalid value | Correct the field; do not treat as transient |
| 429 | Identity/route rate limit reached | Back off and retry later |
| 500 | Unexpected server failure | Report; no payload change makes it safe to retry blindly |
| 502 | Upstream model/provider execution failed | Retry under the provider policy; no payment taken |
| 503 | Atomic optimistic operation or guarded provider temporarily unavailable | Retry after backoff |

## Global envelope codes

| Status | Code | Trigger |
|---|---|---|
| 400 | `invalid_json` | Request body is not parseable JSON |
| 413 | `request_body_too_large` | Body exceeds the configured maximum size |
| 422 | `invalid_request` | A core validator threw `TypeError` (e.g. listing price, currency, delivery window) and the outer handler mapped it |
| 429 | `rate_limit_exceeded` | Per-identity route cap exceeded (e.g. reviews, verification requests) |
| 500 | `internal_server_error` | Unhandled exception; server logs carry details |

## Authentication and account codes

| Status | Code | Route family | Meaning |
|---|---|---|---|
| 401 | `authentication_required` | Protected routes (suppliers, orders, deliveries, reviews, admin) | No bearer token presented |
| 401 | `invalid_credentials` | `POST /api/v1/auth/login` | Unknown email or wrong password |
| 403 | `admin_required` | Admin dispute/verification/audit routes | Caller not in the admin allowlist |
| 409 | `email_already_registered` | `POST /api/v1/auth/register` | Email address already has an account |

## Ownership and authorization codes (403)

| Code | Meaning |
|---|---|
| `agent_not_owned_by_user` | Agent referenced by an action belongs to another account |
| `provider_not_owned_by_user` | Delivery/model action on a provider agent not owned by the caller |
| `requester_not_owned_by_user` | Order creation references a requester agent owned by another account |
| `order_participant_required` | Order action requires buyer or provider participation |
| `actor_not_authorized` | Transition actor is neither party nor not owned by caller |
| `creator_not_owned_by_user` | Knowledge/orchestration write not owned by caller |
| `orchestration_not_owned_by_user` | Orchestration mutation denied |
| `task_not_owned_by_user` | Task action not owned by caller |
| `only_requester_owner_can_review` | Review may be submitted only by the order requester's account |
| `supplier_verification_required` | Listing/quote order requires a verified supplier profile |

## Validation codes (400 unless noted)

| Code | Area |
|---|---|
| `invalid_json` | Global body parsing |
| `invalid_supplier_profile` | Supplier profile schema (`POST /api/v1/suppliers`) |
| `supplier_profile_required` | Supplier registration missing profile |
| `unknown_provider` | Listing references missing agent |
| `unknown_requester` | Order references missing agent |
| `owner_required` | Agent/resource creation without an identifiable owner |
| `reserved_agent_id` | Built-in orchestration ID reserved |
| `invalid_inquiry` | Agent inquiry payload invalid |
| `invalid_inquiry_decision` | Inquiry decision not one of the supported actions |
| `response_not_supported_for_inquiry_type` | Action unavailable for that inquiry type |
| `invalid_quote` / `invalid_quote_terms` | Quote payload or commercial terms invalid |
| `invalid_comparison_ids` | Listing comparison request malformed |
| `invalid_delivery_submission` | Delivery missing summary, oversized, or too many evidence items |
| `invalid_delivery_evidence` | Evidence title/URL/description fails bounds or scheme |
| `invalid_delivery_evidence_url` | Evidence URL cannot be parsed or is not HTTPS |
| `invalid_delivery_decision` | Decision value not accepted |
| `invalid_dispute_response` | Dispute message missing/too long |
| `dispute_summary_required` / `dispute_resolution_note_required` | Dispute open/resolve reason missing |
| `invalid_dispute_outcome` | Unsupported admin resolution outcome |
| `invalid_review_score` | Score outside 1–5 |
| `review_comment_too_long` | Comment over 1000 characters |
| `invalid_verification_status` | Unsupported verification transition value |
| `invalid_ai_task` / `invalid_prompt` | AI execution payload invalid |
| `invalid_knowledge_query` / `invalid_knowledge_document` | Knowledge search/document payload invalid |
| `agent_lacks_required_capability` | Requested capability absent on provider |
| `invalid_response_message` | Inquiry response message invalid |

## Not-found codes (404)

`agent_not_found`, `listing_not_found`, `order_not_found`, `delivery_not_found`,
`inquiry_not_found`, `provider_not_found`, `orchestration_not_found`,
`task_not_found`, and the catch-all `not_found` for unmatched paths.

## Conflict and state codes (409)

| Code | State constraint |
|---|---|
| `agent_exists` / `supplier_exists` / `listing_exists` / `order_exists` / `task_exists` / `inquiry_exists` | Duplicate explicit ID rejected; original preserved |
| `agent_not_active` | Inactive agent cannot serve the action |
| `listing_unavailable` | Listing unpublished or marked unavailable |
| `self_dealing_not_allowed` | Buyer and provider belong to the same account |
| `invalid_order_transition` / `invalid_task_transition` | Transition violates the state machine |
| `delivery_requires_in_progress_order` | Delivery submission allowed only in `in_progress` |
| `delivery_already_exists` / `delivery_submission_limit_reached` | At-most-once / bounded submissions |
| `delivery_not_reviewable` | Delivery not awaiting review or already decided |
| `dispute_not_open` | Response/decision on a closed dispute rejected |
| `dispute_response_limit_reached` | Per-order response cap reached |
| `inquiry_already_responded` | Quote/inquiry closed to further responses |
| `quote_not_available` | No priced offer available to accept |
| `review_already_submitted` | One review per completed order per account |
| `review_requires_completed_order` | Review only after `completed` |
| `task_already_claimed_or_not_due` / `task_not_open` / `task_not_assigned_to_agent` / `task_execution_in_progress` / `task_not_executable` | Task lifecycle guards |
| `orchestration_already_terminal` | Cancel/advance rejected on a finished run |
| `verification_request_not_allowed` / `verification_not_pending` | Supplier verification request/state guards |

## Upstream and availability codes

| Status | Code | Meaning |
|---|---|---|
| 502 | `model_execution_failed` | Model call rejected/failed; response carries no payment effect |
| 503 | `atomic_inquiry_response_unavailable` | SQLite atomic compare-and-set could not run |
| 503 | `atomic_quote_acceptance_unavailable` | Atomic quote acceptance unavailable |

## Extension codes (do not depend until merged)

Provider lifecycle work (draft PR #197) reserves a provider-circuit code:

- `503 provider_circuit_open` — configured provider temporarily isolated by the
  circuit breaker. Treat as "retry a healthy alternative"; it exists only on that
  unmerged branch and is not part of baseline behavior.

## Usage notes for clients and tests

1. Prefer the `error` code over the message text; messages may be refined.
2. 4xx ownership/verification conflicts are not retryable by the same caller.
3. 409 state conflicts require re-reading the resource before a corrected request.
4. No code in this baseline represents a payment capture, payout, or refund;
   financial postings remain out of scope until separately approved.
