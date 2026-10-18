# P6-D3 Final Validation and Integration Baseline

## Boundary

This baseline consists of P6-D2 commit `d42ae58` plus the P6-D3 changes committed with this document. It describes existing interfaces, not a LINE or business-registry integration implementation.

No production Migration 005, historical repair, real Gmail poll or real-case reanalysis was performed during final validation. CB-364336 was not modified. Existing untracked acceptance reports `docs/17-p6b2-real-gmail-acceptance.md` and `docs/19-p6b2d2-r02-v2-acceptance.md` are excluded from this commit.

## Reusable Interfaces

Paths below are relative to the repository root.

| Area | Existing contract and entry point | Reuse boundary |
| --- | --- | --- |
| Message Model | `MessageEvent` in `packages/shared/src/index.ts`: platform, sender ID/name, text, timestamp, thread ID, optional Case ID, review/reply/exclusion state | Supports LINE/Gmail/Instagram/Manual, but lacks connection ID, normalized external event ID, direction and conversation type |
| Case Model | `CaseRecord`: customer/platform, stage/status, project category, amounts, deadlines, structured deliverables and provenance, materials, next action, summary and risk | Platform-neutral; retain `projectItem` category semantics and null versus empty deliverables |
| Customer Model | `Customer`: name, platform, contact handle; `findOrCreateCustomer` in `apps/api/src/repositories/customersRepository.ts` | Current identity lookup is name + platform, not stable sender ID/contact handle; not a cross-platform identity directory |
| Classification | `classifyPreparedMessage(prepared)` in `apps/api/src/services/messageClassifier.ts` | Reusable text classifier with confidence/reasons; includes email-oriented categories and consumes `preprocessEmail` output |
| Extraction | `extractMessage({senderName,text,prepared?,classification?,similarCases?,receivedAt?,profile?})`; orchestration via `analyzeMessage` in `aiService.ts` | No Gmail SDK dependency; preprocessing still uses subject, quote and signature rules intended for email |
| Thread Context / Merge | `analyzeThreadAwareMessage({senderName,text,receivedAt?,threadMessages?,existingCase?,ragEnabled?})` in `threadContextService.ts` | Field merge is reusable; thread lookup identity is not platform/account scoped; prior messages produce a short thread summary rather than full model conversation context |
| Review Coordination | `protectReviewedFields` and `coordinateMessageReview({messageId,caseId,extractionId,eventSource,threadContext})` in `reviewCoordinationService.ts` | Platform-neutral IDs and import/reanalysis events; reuse original Review Items/history, dedup, transaction and stale safeguards |
| Platform Connections | `getPlatformConnection(platform)`, `upsertPlatformConnection(...)`, `markPlatformSynced(platform)` in `platformConnectionsRepository.ts` | One row per platform; fields are OAuth/email-shaped, not LINE channel/user/group/room connection records |
| API / Repository | `importMessage({platform,senderId?,senderName,text,timestamp?,threadId?,rawPayload?})`; repositories for messages, cases, customers, extractions, reviews and alerts | Central normalized import path is reusable; ingestion is not one end-to-end transaction and generic delivery replay is not deduplicated |
| Business Registry | `enrichBusinessRisk({customerName,taxId?,customerId?})`, `calculateBusinessRisk(profile)` and `businessRepository.ts` | Independent of Gmail; use an existing customer ID to attach enrichment to the intended customer |

## Existing HTTP Surface

| Endpoint | Current behavior |
| --- | --- |
| `POST /api/messages/import` | Normalized platform/text import; passes sender, timestamp and thread fields to the common pipeline |
| `GET /api/messages` | Message list with effective Review state |
| `GET /api/cases`, `GET /api/cases/:id/details` | Shared case and linked message/extraction/alert data |
| `PATCH /api/cases/:id` | Edits status, quoteAmount, expectedDeadline, deliverables and summary |
| `POST /api/messages/:id/reanalyze` | Reuses the common analysis/review flow; historical differences do not create new customer requests |
| `GET /api/messages/:id/review` | Review Items with source Extraction ID, dedup key and stale flag, plus decision history |
| `POST /api/reviews/:id/resolve` | Apply/keep/edit; stale or repeated decisions return 409 |
| `POST /api/webhooks/line` | Acknowledgement and event count only; no LINE event import or signature verification |
| `POST /api/business/enrich` | Business profile/risk enrichment for customer name/tax ID and optional existing customer ID |
| `GET /api/business/risk-summary` | Latest customer-linked business-risk summaries |

## Gmail Coupling and Integration Gaps

These are observed boundaries, not features implemented in this commit.

- Gmail OAuth, polling scheduler, MIME normalization, triage and skipped-message recovery are Gmail adapters in `gmailService.ts`/`gmailPollingScheduler.ts`; LINE must not call these adapters to import text.
- External message lookup currently uses Gmail-specific `raw_payload.gmailMessageId`. Generic import generates a new internal ID per call; LINE redelivery/event-id dedup is not provided.
- Thread lookup queries use `thread_id` alone, without platform or connection scope. A LINE adapter cannot safely assume raw user/group/room IDs are globally namespaced.
- Customer lookup by name + platform can conflate same-name users and separate one user after a display-name change.
- Platform connections have platform-level uniqueness, not per-account/channel uniqueness. Multiple LINE channels or Gmail accounts are not modeled.
- `preprocessEmail` applies `Subject:`, quote, signature and URL heuristics to all analyzed text. Some thread summary/exclusion wording explicitly says Gmail.
- Generic import is not the Gmail non-case admission gate: accepting a platform value does not by itself provide triage, authentication or webhook handling.
- The API currently has no application authentication/authorization middleware. LINE webhook signature verification/raw-body handling and Gmail OAuth state validation are absent from the inspected source. This is a local integration baseline, not an internet-facing security approval.
- Direct case editing exposes only the fields listed above. Do not assume every shared field has a general editing endpoint.
- Review actors currently use the `local-user` history default, not an authenticated LINE or application principal.

## Business Registry Boundaries

- `gcisBusinessRegistryProvider.ts` currently accepts an eight-digit tax ID. It does not implement live company-name search or all business-registration categories.
- GCIS failures/misses fall through to the mock provider in `businessRiskService.ts`. Consumers must inspect the returned `provider`; mock output is not real registry verification.
- If `customerId` is absent, enrichment finds/creates a Manual customer. An integration should not assume automatic linkage to a LINE/Gmail customer.
- Business profiles and risk scores are stored in customer-linked repositories. Import does not automatically run enrichment; the current UI can request it independently.
- Profile upsert is not protected by a unique customer/tax-ID key in migrations 001-005. Risk scores are append-only registration-data heuristics, not evidence of payment behavior.

## Schema 001-005

| Migration | Contribution |
| --- | --- |
| `001_initial_schema.sql` | Customers, platform connections, cases, messages, reply history, exclusions, alerts, AI extractions/reviews/history, RAG and business profiles/risk scores |
| `002_p4b_exclusion_source.sql` | Case/message exclusion source |
| `003_p4b_gmail_skipped_messages.sql` | Gmail-specific skipped/retry/restoration records and Gmail message identity |
| `004_p6d_deliverables.sql` | Structured deliverables and provenance on cases/extractions |
| `005_p6d3_review_lifecycle.sql` | Nullable Review Extraction FK/dedup key, unique dedup index, analysis event/reason/item-link metadata |

Migration 005 must precede starting the updated API. Migrations 001-004 were not edited. This baseline does not add LINE-specific schema or backfill production data.

## Final Regression

Final regression used four newly created disposable databases: `casebee_p6d3_commit_lifecycle`, `casebee_p6d3_commit_migration`, `casebee_p6d3_commit_regression`, and `casebee_p6d2_review_commit_baseline`. All four were dropped afterward. No credentials or mail content are included in this document.

| Check | Result |
| --- | --- |
| P6-D3 migration acceptance | PASS, 004 -> 005 twice, legacy columns unchanged and new legacy metadata null |
| Normal `db:migrate` and repeat | PASS, isolated databases only |
| `reliability:p6d3` | PASS, 18 lifecycle/concurrency/API scenario groups |
| Prior P6-D2 acceptance | PASS |
| `reliability:p6b` | PASS, E01-E08, fresh isolated DB, mock Gmail only |
| `classification:p4` | PASS, 14/14 |
| `comparison:p5` | PASS, P5 development/holdout metrics 1.0 |
| `accuracy` | PASS, thread-context 90/90; existing current-only thread comparison errors remain |
| `type-check`, `build` | PASS |
| `smoke` | PASS, 23 extraction regressions; existing RAG seed and Demo fixtures in isolated DB |
| Git whitespace / staged content checks | PASS; only intended P6-D3 files and baseline documentation staged |

## Remaining Limits

- No browser click-through or screenshot acceptance is claimed.
- No production Migration 005, historical dedup repair or reanalysis of CB-364336 was performed.
- Existing partial-ingestion/awaiting-coordination recovery limits from `docs/20-p6d3-review-lifecycle.md` remain.
- This commit records reusable interfaces and coupling only. It does not merge, implement or certify LINE or a new registry integration.
