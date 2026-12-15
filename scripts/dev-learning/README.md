# Bounded self-learning development memory

This module lets the development system learn from structured outcomes without storing source code, prompts, credentials, customer data, or free-form notes.

## Record an observation

Use the exported `createLearningStore` API from a trusted runner:

```js
import { createLearningStore } from './learning.mjs';

const learning = createLearningStore({ rootDir: process.cwd() });
learning.recordOutcome({
  project: 'broker-1',
  category: 'tests',
  outcome: 'success',
  source: 'ci',
  lessonCode: 'tests_passed',
  testsPassed: true
});
```

Only predefined categories, outcomes, sources, and lesson codes are accepted. A successful observation must correspond to passing tests; a failure must correspond to failed tests. Blocked work is recorded separately.

## CLI

Record a CI result or a human-reviewed outcome:

```bash
node scripts/dev-learning/cli.mjs record broker-1 tests success tests_passed ci true
node scripts/dev-learning/cli.mjs record broker-1 security failure review_changes_requested review false
node scripts/dev-learning/cli.mjs recommend broker-1
```

Only the documented enums and boolean test result are accepted; arbitrary notes and command strings are rejected.

## How learning works

- Observations are stored locally in `.broker-dev/learning.jsonl`.
- Each record is chained to the previous record with SHA-256. This detects accidental edits, reordering, and removal of records from the middle of the file.
- Important integrity limit: this is an unkeyed hash chain, not a digital signature. Someone able to rewrite the file can recompute the hashes, and deleting a valid suffix cannot be detected without an independently stored checkpoint. Do not treat it as tamper-proof or as an audit log.
- The memory is append-only through this API, limited to 10,000 records and 2 MiB.
- Priority recommendations use historical success/failure rates, with a neutral score until at least three completed observations exist in a category.
- Learned adjustments are bounded to +/-10 points and cannot change task permissions, safety rules, tests, branch protections, budgets, or approval requirements.

## Privacy and operations

The memory file is ignored by Git and must remain local to the development workspace. It contains only allowlisted metadata. Keep one writer per workspace; do not share this JSONL file across concurrent writers or untrusted tenants. Back it up only as private operational metadata and clear it through an explicit owner-controlled maintenance action.

## Current boundary

This is a learning-memory and prioritization foundation, not a model that retrains itself. It does not call an LLM, read arbitrary repository content, create patches, execute shell commands, or change its own code. A future agent may consume these recommendations, but every code change must still pass the existing patch-safety, test, independent-review, and human-approval gates.
