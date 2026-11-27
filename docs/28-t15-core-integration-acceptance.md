# T15 Core Integration Acceptance

`apps/api/src/scripts/t15CoreIntegrationAcceptance.ts` executes the minimal cross-module acceptance in one disposable PostgreSQL database.

## Coverage

- A: synthetic Gmail business import and extraction/source identity.
- B: Gmail nonbusiness triage with no case-side effects.
- C: signed synthetic LINE webhook, durable inbox worker, and scoped identity.
- D: nonbusiness LINE event with no case/customer/extraction mutation.
- E: operator-created message-to-case link and target-context proposal.
- F: human `apply`, `keep`, and `edit` review decisions with audit history.
- G: stale link/baseline conflict protection.
- H: repository query consistency for customer, case detail, messages, and links.
- I: same-name isolation and irrelevant-content boundaries.

The script applies migrations 001-007 only, uses `AI_PROVIDER=rule`, disables dotenv, schedulers, provider credentials, and network-dependent integrations, and removes the disposable database in `finally`. Output is limited to sanitized test names and pass/fail counts. It does not run browser, business-verification, migration-008, or full reliability coverage. No real Gmail, LINE, or AI provider is contacted.

Run from the CaseBee checkout with local Docker PostgreSQL healthy:

```bash
npx tsx apps/api/src/scripts/t15CoreIntegrationAcceptance.ts
```

## Execution Record

The post-fix run completed with `9 passed; 0 failed`. A-I passed, including same-name Gmail isolation: a second Gmail sender with the same display name remained a distinct Customer and Case. The affected existing `crossPlatformLinkReliability.ts` run also passed all reported coverage, including Gmail+LINE linking, same-name no-auto-merge, scoped authorization, stale-version protection, review lifecycle, and migration replay. Both runs used fresh disposable local PostgreSQL databases, blocked provider/network access, and verified database cleanup. No new defect was reproduced; no application production files were changed.
