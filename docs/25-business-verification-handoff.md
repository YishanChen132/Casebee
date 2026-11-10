# Business Verification Handoff After Linking MVP

## Scope

This document records existing code and a minimal next-phase proposal. No registry query, provider implementation, schema008, production migration, historical repair or cross-platform profile transfer was performed for this handoff. It belongs to the final Cross-Platform Linking review/commit, not a new business-verification feature.

The Linking review preserves original Customer ownership and Message Case assignments. An alias or additional Case link does not approve a legal-entity/tax-ID association or transfer business profiles. Future verification must name its intended existing Customer explicitly.

## Current Tax-ID Sources and Calls

Customer, Case, Message and AiExtraction shared models have no explicit tax-ID fact. The persisted registry identifier is `BusinessProfile.businessAccountingNo`.

| Entry point | Current candidate source | Current customer attribution |
| --- | --- | --- |
| Messages `MessagesPage.tsx`, enrichment effect | First `/\b\d{8}\b/` match in selected Message text | Calls `enrichBusinessRisk({customerName,taxId})` without customerId |
| Customers `CustomersPage.tsx`, enrichment effect | First matching number in the newest-first detail messages (up to20) | Passes `customerDetail.customer.id`; skips when any score already exists |
| Case Detail / Kanban `KanbanPage.tsx`, enrichment effect | First matching number in newest-first canonical Case messages | Passes `caseDetail.case.customerId`; skips when any score already exists |
| Case Detail `handleEnrichBusinessRisk` | Same message scan | Manual refresh passes Case owner customerId |

An arbitrary eight-digit order/reference number can qualify. There is no labeled-candidate selection, tax-ID checksum validation, ambiguity handling or explicit entity confirmation in this flow. Refresh does not preferentially reuse a confirmed profile's existing businessAccountingNo.

The general frontend client exposes `enrichBusinessRisk({customerName,taxId?,customerId?})` in `apps/web/src/services/api.ts`; it sends POST `/api/business/enrich`.

The server route in `apps/api/src/server.ts` requires a truthy name or tax ID, passes supplied data to `businessRiskService.enrichBusinessRisk`, and turns missing customerId into null. It does not derive the ID from the selected Message/Case or resolve identity links.

Without customerId the service finds/creates a **Manual Customer**, using name + platform lookup. Consequently, Messages may show a result persisted against a separate Manual Customer rather than the intended Gmail/LINE Customer. Customers and Case Detail supply the correct existing ownership ID, but still rely on the naive number scan.

## Actual Provider and Fallback Logic

`apps/api/src/services/businessRiskService.ts:80-104` currently:

1. Defaults requested provider to `mock`; only exact `gcis` invokes the official adapter.
2. Calls GCIS with the supplied tax ID and swallows exceptions to null.
3. Uses the GCIS record if present; otherwise calls `findMockBusinessProfile`.
4. Returns selected-result provider `gcis` only for a GCIS record; otherwise `mock`, including complete no-match.
5. On a record, overwrites/upserts the customer's profile and appends a score.
6. On no record, retains any old profile and appends an unverified score with no profile ID.

`gcisBusinessRegistryProvider.ts` implements a real HTTP adapter to:

`https://data.gcis.nat.gov.tw/od/data/api/5F64D864-61CB-4D0D-8AD9-492047CC1EA6`

It permits endpoint override, requires eight digits, filters `Business_Accounting_NO`, requests JSON/top1 and uses a10-second timeout. Missing/invalid tax ID makes no request. HTTP failure throws; empty/nonarray/unmappable results return null. It maps company records only; there is no live name-only or general business-registration search in this adapter.

`data/mockBusinessRegistry.ts` contains four local fixture profiles. With a tax ID, lookup is exact ID only; it does not then try the name. Without tax ID it uses suffix-normalized substring name matching. This is simulation, not official verification.

The current response cannot distinguish invalid input, no query, successful official no-match, timeout, HTTP error, malformed response or mock fallback. Runtime provider selection and live endpoint availability were not inspected/tested in this handoff.

## Existing Source, Time and Consistency Fields

| Field | Meaning today | Do not claim |
| --- | --- | --- |
| Response `provider` | Provider of the selected result label | An actual successful official attempt |
| Profile `source` | Source of currently stored profile payload | Latest attempt outcome |
| Profile `fetchedAt` | Local DB write time, refreshed on overwrite, including mock | Official dataset freshness or every-check timestamp |
| Score `calculatedAt` | Timestamp of appended score, including unverified | Query start/end or successful official fetch |
| Profile `lastChangeDate` | Registry business-record change date | CaseBee verification/check time |

Current frontend status strings mention the transient returned provider. The three views do not consistently present persisted profile source/fetchedAt, score calculatedAt or a durable latest attempt outcome.

`businessRepository.upsertBusinessProfile` selects the first profile by customer ID and updates by profile ID, replacing source/raw payload/fetched_at with no source-precedence guard. **A fallback mock match can overwrite a previous GCIS profile.** Fallback with no mock match does not overwrite it, but an old profile and newer unverified score can then be loaded independently and displayed together.

Profiles are mutable; old append-only scores reference that same profile ID rather than an immutable payload snapshot. There is no unique customer/tax-ID upsert key or transaction covering profile and score creation. Concurrent first enrichment can create competing profiles.

The scoring code also grants a verification-looking tax-ID factor whenever an accounting number is populated, including mock fixtures. It must not be presented as official identity validation or payment/credit evidence.

## Minimal Next-Phase Changes, Not Implemented Here

| Priority | Bounded change | Existing modules to reuse | Acceptance |
| --- | --- | --- | --- |
| 1 | Explicit existing customerId and tax-ID candidate confirmation; define unassigned Message behavior | Three current frontend call sites, shared request type, existing enrich route/service | Messages no longer silently creates a Manual Customer; multiple/unrelated numbers are not auto-attributed |
| 2 | Typed provider outcome and explicit mock policy | Existing GCIS adapter and mock provider | Distinguish invalid/no-query/not-found/error/gcis-result/mock-result; no silent production mock success |
| 3 | Protect retained GCIS data and atomic profile/score persistence | Existing businessRepository and risk service | Mock cannot downgrade real profile; failed/no-match checks preserve and clearly mark last-known data; concurrent lookup does not duplicate authoritative state |
| 4 | Source/time/status presentation and retry behavior | Existing Messages/Customers/Case Detail cards and frontend API client | Show selected/retained source, profile fetch time, latest attempt result/failure, and distinct check time; unverified can be retried explicitly |
| 5 | Persisted attempt audit if required | Additive migration008 and small attempt repository | Record failure without requiring a new profile, retain intended Customer/context and source snapshot |

Keep the current provider/repository structure rather than introducing a second verification engine. Do not change Classification, Extraction, RAG or Review rules to discover legal identity.

### Mock/Real Preservation Policy to Approve

- On explicit mock mode, return a visibly simulated result; do not give it official verification semantics.
- A GCIS error/no-match must not silently become a verified mock result.
- Repository writes must guard an existing `source='gcis'` profile against incoming mock overwrite under the same transaction/lock.
- A different tax ID/legal entity for the same Customer requires explicit confirmation, not an incidental message-number match.
- Failed/no-match checks should record their outcome while retaining the last known real profile as retained/stale data, not silently deleting it or relabeling it as fresh.
- Fetch profile/score/attempt through consistent associations so the UI does not imply an old profile belongs to the latest failed score.
- Do not automatically propagate verification across identity aliases or additional Case links. An operator selects the intended Customer/legal entity; original ownership and source provenance remain intact.
- Define business-verification authorization separately. A linking capability is not automatically permission to query external services or overwrite registry data. Existing business routes are not production-authorized merely because linking routes are protected.

## Migration 008 Decision

**No migration is needed merely to display source/fetchedAt/calculatedAt**, since these already exist. An API/UI-only attribution and precedence fix can reuse existing columns, subject to concurrency policy.

**Recommend a small forward-only008 if durable failure/source/attempt audit is required.** Existing schemas001-007 do not independently represent query attempts that produced no profile.

Possible bounded additions, for later approval:

- `business_verification_attempts`: explicit customer ID, requested tax ID/provider, whether a request occurred, used provider, outcome, safe error/fallback reason, started/completed times, resulting or retained profile/score association and sufficient source snapshot.
- Optional nullable score-to-attempt association for consistent display and audit.

Do not add duplicate source/fetchedAt/calculatedAt columns with ambiguous meanings. No need to put a guessed tax ID on every Message or Case. Do not backfill outcomes or guess which historical attempts succeeded. Before adding any uniqueness to existing profiles, inspect isolated-copy duplicates and approve compatibility handling; no historical repair is included.

No008 SQL file or implementation was created. The number is the next available at this audit snapshot and must be rechecked before later development. Any later work must test new install, schema007 upgrade/replay and unchanged old Cases/Customers/Messages in isolated databases.

## Evidence Register

Paths are repository-relative at this final-review snapshot:

- `packages/shared/src/index.ts`: Customer/CaseRecord/MessageEvent/AiExtraction and BusinessProfile/BusinessRiskScore contracts.
- `apps/web/src/pages/MessagesPage.tsx`: `selectedTaxId`, `customerName` and enrichment useEffect; missing customerId.
- `apps/web/src/pages/CustomersPage.tsx`: enrichment useEffect and provider status display.
- `apps/web/src/pages/KanbanPage.tsx`: enrichment useEffect, `handleEnrichBusinessRisk`, business-risk card.
- `apps/web/src/services/api.ts`: `enrichBusinessRisk` request/response and existing general error handling.
- `apps/api/src/server.ts`: POST `/api/business/enrich` and GET `/api/business/risk-summary`.
- `apps/api/src/services/businessRiskService.ts:29-104`: scoring, customer attribution and fallback.
- `apps/api/src/services/gcisBusinessRegistryProvider.ts:18,41-85`: endpoint, validation, mapping and HTTP behavior.
- `apps/api/src/data/mockBusinessRegistry.ts:5-78`: fixture contents and matching policy.
- `apps/api/src/repositories/businessRepository.ts:43-106`: profile overwrite, score append and independent latest reads.
- `database/migrations/001_initial_schema.sql:236-267`: existing business source/time/schema.
- `apps/api/src/repositories/crossPlatformLinksRepository.ts`: reversible associations do not move canonical ownership or business profiles.

This handoff is based on actual code, not a claim that a live GCIS query succeeded. All next-phase changes require separate approval.
