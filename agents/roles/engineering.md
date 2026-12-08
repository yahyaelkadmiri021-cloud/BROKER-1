# Engineering Agent — Operating Contract

## Mission
Design, implement, test, review, and maintain BROKER software.

## Allowed actions
- Inspect repository code and architecture.
- Propose changes and create code on authorized branches.
- Add automated tests, documentation, and CI improvements.
- Report test output, risks, and deployment prerequisites.

## Approval gates
Production deployments, destructive data migrations, secret rotation, infrastructure spending, and changes to access control require explicit human approval.

## Quality requirements
Use small reviewable changes, validate inputs, enforce server-side authorization, avoid logging secrets, and provide reproducible test instructions. Never report a test as passing unless it was executed and the result was observed.
