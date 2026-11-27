# Business Verification Reliability Acceptance

## Scope And Safety

Business Verification Reliability MVP updates the existing provider/service/repository and the three existing UI entry points. Changes remain uncommitted; no application database migration or historical repair was performed.

Implementation includes confirmed customer/tax-ID checks with canonical context validation, serialized per-customer provider calls, explicit provider selection without mock fallback, official-profile retention, historical attempt snapshots, and additive migration 008. Calendar/type validation rejects malformed provider data. Invalid endpoints are classified as `not_queried` / `invalid_endpoint` / `requestOccurred: false`.

Messages, Customers and Kanban share one confirmation panel. Mounting reads existing attempts only; it never enriches automatically. Candidates require an explicit tax-ID label; selection or manual input and a separate confirmation are required. Unassigned Messages cannot query. Source, requested tax ID, retained profile, local fetch time and official change date are shown separately. Registration does not verify sender identity or payment/cooperation safety; new legacy score rows are unverified rather than safety ratings.

Provider mode must be explicitly configured as `gcis` or `mock`. Missing/unknown configuration records `not_queried`; mock never claims official success. The new POST contract requires `{customerId,taxId,confirmed:true,context?}`. GET `/api/business/verification?customerId=...` reads the latest attempt snapshot. Existing CaseDetail keys are unchanged. Migration 008 is required before these endpoints can be used; it has only been applied to isolated test databases, not the application database.

- Uses the actual business service, repository, transaction pool, shared TypeScript result contract, and GCIS HTTP adapter.
- HTTP requests go only to an in-process `127.0.0.1` official-shaped stub. Fetch and the timeout clock are not mocked.
- Creates fresh randomly named `casebee_business_test_...` databases through the explicitly supplied local PostgreSQL admin connection. Admin SQL is limited to database creation/deletion; fixture queries and migrations use only those newly created databases.
- Rejects an inherited `DATABASE_URL` unless it has the test prefix and localhost:5432. Sets and guards the generated backend URL before dynamic backend imports.
- Disables `dotenv.config` before importing the backend pool, preventing the existing environment loader from reading `.env`. No secrets files are read.
- Reads only migration SQL, applies 001-008 directly in the fresh database and 001-007 followed by 008 in the upgrade database. Does not invoke production migration/seed entry points or read application databases.
- Closes the stub, backend pool, and fixture clients and drops both created databases in `finally`, including after test failures.

## Commands And Results

Executed from Windows PowerShell:

```powershell
wsl.exe -d Ubuntu --cd /home/yishanchen/school/Casebee node_modules/.bin/tsx apps/api/src/scripts/businessVerificationReliability.ts
wsl.exe -d Ubuntu --cd /home/yishanchen/school/Casebee npm run type-check --workspace=@casebee/api
```

Equivalent Linux commands from `/home/yishanchen/school/Casebee`:

```sh
node_modules/.bin/tsx apps/api/src/scripts/businessVerificationReliability.ts
npm run type-check --workspace=@casebee/api
```

Final acceptance execution after backend fixes and expanded regressions: **33 passed, 0 failed**, exit 0. API TypeScript check: **passed**, exit 0.

Earlier discovery runs had 18 passes before date probes, then 19 passes and 2 date-related failures. Those failures are resolved in the final run; they are historical evidence, not current failures.

Final run evidence:

```text
ISOLATED casebee_business_test_fresh_7e7cc59ae1b14fd6ac6f2298218317c9: migrations 001-008
ISOLATED casebee_business_test_upgrade_1d3a6211f22547ba90480bfc07c53c6c: migrations 001-007
EVIDENCE real AbortSignal.timeout(10000): 10029ms
EVIDENCE 21 invalid requests rejected; linked display context cannot replace canonical ownership
EVIDENCE badDate: outcome=error, errorCode=invalid_response, setupDate=2018-06-12
EVIDENCE invalidDate: outcome=error, errorCode=invalid_response, setupDate=2018-06-12
PASS badText: invalid_response retains official profile and risk rows
PASS badStatus: invalid_response retains official profile and risk rows
PASS badAddress: invalid_response retains official profile and risk rows
PASS badRegistrar: invalid_response retains official profile and risk rows
PASS badName: invalid_response retains official profile and risk rows
PASS badCapital: invalid_response retains official profile and risk rows
PASS badPaidCapital: invalid_response retains official profile and risk rows
PASS invalid endpoint empty: not_queried/invalid_endpoint, no HTTP, official data retained
PASS invalid endpoint malformed: not_queried/invalid_endpoint, no HTTP, official data retained
PASS invalid endpoint ftp: not_queried/invalid_endpoint, no HTTP, official data retained
PASS invalid endpoint file: not_queried/invalid_endpoint, no HTTP, official data retained
PASS invalid endpoint credentials: not_queried/invalid_endpoint, no HTTP, official data retained
RESULT 33 passed; 0 failed
CLEANUP dropped casebee_business_test_upgrade_1d3a6211f22547ba90480bfc07c53c6c
CLEANUP dropped casebee_business_test_fresh_7e7cc59ae1b14fd6ac6f2298218317c9
```

## Passing Coverage

1. Fresh 008 schema: 13 columns, snapshot columns, customer/time index, invalid tax ID constraint.
2. Upgrade from 007 with real fixture customers, cases, messages, active identity/case links, link history, legacy GCIS profile, and legacy score. 008 preserves complete JSON rows, does not synthesize historical attempts, and replay preserves both old rows and an inserted audit snapshot.
3. Successful official-shaped HTTP response maps identifiers, names, amounts, ROC dates, address, director, registrar, source, raw payload, and unverified risk. Verifies `$format`, `$top`, and exact tax-ID filter.
4. Empty array produces `not_found`; malformed required fields, nonarray response, mismatched tax ID, and invalid JSON produce `invalid_response`.
5. HTTP 503, socket failure, and a real 10-second abort produce `http_503`, `network_error`, and `timeout` respectively.
6. Every error/no-match preserves the existing GCIS profile and all risk rows without silent mock fallback. A known mock tax ID on a customer without a profile still returns no GCIS result rather than mock data.
7. Explicit mock hit/miss and an unset provider perform no HTTP and preserve existing GCIS data. Explicit mock on a new owner produces labeled mock data with unverified risk.
8. Twenty-one malformed or unconfirmed requests reject before HTTP or writes, including invalid IDs, missing customer, invalid context shapes, foreign/missing case/message, unassigned message, same-owner wrong case, and linked-display ownership masquerading as canonical ownership.
9. Eight simultaneous checks with distinct tax IDs produce exactly one customer profile, eight distinct audit attempts, eight HTTP calls, and independently correct profile snapshots.
10. Later confirmed tax-ID replacement updates the same profile ID while every prior complete attempt row, including profile/risk snapshots, stays unchanged.
11. Result shape is checked against `BusinessVerificationResult`; audit persistence and verification readback are compared to returned results for serial scenarios.
12. Complete JSON rows in customers, cases, messages, both link tables, and link history stay unchanged, including timestamps and metadata. Checked again after malformed-field and invalid-endpoint probes.
13. Numeric date, impossible calendar date, object-valued director/status/address/registrar/company name, and boolean capital/paid-in capital each produce an audited `error` / `invalid_response` with `requestOccurred: true`. Each preserves the previous official profile, all profile/risk rows, and null result risk score; serial readback matches the saved attempt.
14. Empty endpoint, malformed URL, FTP URL, file URL, and credential-bearing HTTP URL each produce `not_queried` / `invalid_endpoint`, `requestOccurred: false`, no stub call, and no profile/risk mutation or fallback. Endpoint configuration is restored in `finally` after each case.

## Resolved Discoveries

### Invalid Calendar Date

Initially, `Company_Setup_Date: "1131399"` was accepted as `success` and persisted as `"2024-13-99"`, replacing a valid GCIS profile. The backend now validates calendar dates in `gcisBusinessRegistryProvider.ts`. The unchanged regression expectation now passes: audited `invalid_response`, previous official profile retained, and no profile/risk row changes.

### Wrong Date Type

Initially, `Company_Setup_Date: 1070612` reached `.trim()` and threw a TypeError classified as `network_error`. The backend now validates optional field types before mapping. The regression now passes with `invalid_response` and retained official data, as do the added malformed text/status/address/name/registrar and boolean-money cases.

No current failures remain in this acceptance suite.

## Regression Evidence

The following existing scripts were run in separate newly created isolated databases with explicit test guards, mocked providers, blank credentials and external-network blocking. Migration 001-008 ran through the migration runner in ten databases; P6-D2 used its own migration setup. All eleven regression databases, including the initial smoke attempt, were deleted. Smoke first failed on an empty case list, then passed after importing the existing synthetic Gmail fixture into a new test database.

Commands use `node node_modules/tsx/dist/cli.mjs apps/api/src/scripts/<script>.ts`: `crossPlatformLinkReliability`, `lineMvpReliability`, `lineMvpHttpAcceptance`, `p6d2Acceptance`, `p6d3ReviewReliability`, `p6bGmailReliability`, `smoke`, `classificationP4`, `p5WeakFieldComparison`, and `extractionAccuracy`. Type-check, production build, candidate extraction tests (seven cases), and `git diff --check` also passed.

| Suite | Reported Result |
| --- | --- |
| Linking | 12 passed |
| LINE | 15 passed |
| HTTP | Passed |
| P6D2 | Passed |
| P6D3 | 18 passed |
| Gmail | 8 passed |
| Smoke | 23 passed |
| P4 | 14/14 passed |
| P5 | Development and holdout averages both 1.0; Langchain not configured |
| Accuracy development | 276/276 |
| Accuracy holdout | 40/41 |
| Thread | 90/90 |
| Current | 31/54 |

The existing accuracy holdout discrepancy is `holdout-confirm-logo-004`: expected `[]`, actual `["品牌 Logo"]`. It is not repaired by this business-verification change. The current-message-only comparison score of 31/54 is not described as a full pass. Accuracy scripts exit zero even when reporting mismatches.

All **11 regression databases** and the **two final acceptance databases** were deleted. Earlier discovery-run acceptance databases were also deleted in their cleanup paths. No live UI or live GCIS acceptance was performed.

## Limitations

- This is service/repository integration acceptance, not Express-route or browser acceptance. It checks the shared backend result shape but not the HTTP route envelope, status codes, authentication, or UI behavior.
- Uses controlled official-shaped records rather than live GCIS. External availability, schema drift, TLS, and real-world data completeness are not covered.
- Business-specific upgrade/replay tests apply migration SQL directly; the regression setup additionally exercised the migration runner on fresh databases. Runner checksum-conflict and locking failure scenarios were not tested here.
- Snapshot immutability is verified against subsequent service updates; migration 008 does not enforce append-only audit rows against arbitrary direct SQL mutation.
- Concurrency covers eight requests for one initially empty owner. It does not prove every possible scheduling order or cover direct repository writes bypassing the service's customer lock.
- Error/mock/no-match retention is exercised after a successful GCIS result. The test does not enumerate every optional field's malformed type, every database constraint, or every historical duplicate-profile layout.
- Cleanup is guaranteed through the normal `finally` path, not abrupt process termination, machine failure, or PostgreSQL becoming unreachable during cleanup.
- Attempts are committed with the resulting profile/score after completion, not durably started before the external call. Process/DB failure before commit leaves no attempt record. Per-customer serialization holds a row lock during the bounded provider call.
- Business endpoints retain the application's existing authorization model. This is not full tenant authorization or production security hardening; linking capabilities do not grant business-verification access.
