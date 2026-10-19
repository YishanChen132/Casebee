# LINE Messaging API MVP

## Scope

Selective port from `t112ab0019-alt/Casebee` commit `feb88d1fab3e115d4e90362747675d745a3e2d77`, based on main `a9a6c213de604f0a4091d30c78a978fb8a339818`.
No merge/cherry-pick, LINE Login, private-account chat/history reader, outbound sending, multi-account settings or business-verification integration was added.

## Porting Register

| External source | Main destination | Disposition and necessary changes |
| --- | --- | --- |
| `apps/api/src/services/lineService.ts`, text-event predicate / `handleLineWebhookEvents` | `apps/api/src/services/lineService.ts`, `normalizeLineEvent` / `processLineEvent` | Retain text-event detection and mapping pattern; validate event/message/source/time/text, use webhookEventId, correct group/room conversation ID, persist before processing, never skip merely because isRedelivery is true |
| Same file, `verifyLineSignature` | Same function in main LINE service | Retain HMAC-SHA256, Base64 and timingSafeEqual; remove missing-secret bypass; compare original request bytes |
| Same file, `getLineDisplayName` | Same function in main LINE service | Retain optional bot profile fetch and user-ID fallback; add 5s timeout, URL encoding and group/room member endpoints; tokens never persisted in inbox |
| Same file, LINE text -> `importMessage` call | Worker and existing `messageImportService` seam | Preserve reuse of CaseBee import; add classification admission, scoped stable customer, connection/conversation metadata, atomic database scope and existing Review Coordination |
| External `server.ts` raw capture/webhook route | Main `server.ts` route before general JSON middleware | Keep route purpose; require raw Buffer, fail closed, ACK only after durable commit; worker/recovery runs after receipt |
| External static LINE Settings label | Existing main Settings row with status API | Do not port static connected claim; show configured, actual last processing, pending/failed counts and optional profile configuration |

Main Gmail OAuth/poll/MIME/triage, Classification rules, Extraction rules, RAG/Hybrid Search and Review Lifecycle were not replaced.

## Migration 006

`database/migrations/006_line_mvp.sql` is forward-only; 001-005 are unchanged.

- Existing `platform_connections`: add nullable `external_account_id`. Existing platform uniqueness remains; MVP permits exactly one LINE official-account binding. A different configured channel cannot silently overwrite the binding.
- Existing `customers`: add nullable `connection_id` FK and `external_sender_id`, with unique connection/sender identity. Legacy rows remain null. Name matching does not adopt scoped LINE customers.
- Existing `messages`: add nullable connection, external message/event IDs, conversation type and external conversation ID. A connection/message unique index prevents duplicate external messages.
- One new `line_webhook_events` table: durable event/message identities, validated minimal text/source/time, status, attempts, next retry time, safe failure code and linked internal Message ID. Unique connection/event and connection/message keys. No secret, access token, reply token or complete unfiltered webhook body is stored.

No separate LINE Case model, cross-platform identity merge table, conversation management UI or historical backfill is introduced.

## Configuration

- `LINE_CHANNEL_ID`: stable Channel ID from the LINE developer configuration, not a sender/group/room ID.
- `LINE_CHANNEL_SECRET`: required for webhook authentication; never a bypass flag.
- `LINE_CHANNEL_ACCESS_TOKEN`: optional for display-name lookup; absent/failed lookup uses sender ID.
- `LINE_WORKER_ENABLED`: defaults to enabled; `false` disables immediate/background worker processing for controlled tests or maintenance, not durable intake.

The optional worker starts only when channel ID and secret are present. Settings distinguishes configuration from verified live connectivity. Changing channel identity requires explicit operational handling; multi-account/rebinding UI is not implemented.

Migration 005 and 006 must be present in the target database before enabling this updated LINE runtime. They were tested in isolated databases only; no production migration or real `.env` edit was performed for this task.

## Data Flow

1. `POST /api/webhooks/line` consumes exact `application/json` bytes via route-specific `express.raw` before the general JSON parser. Body limit: 1MB; batch limit: 100 events.
2. Missing configuration returns 503; missing/invalid signature returns 401; invalid signed JSON/envelope returns 400. No event processing occurs before successful verification.
3. Valid text events are normalized. Unsupported or malformed individual events receive a safe ignored receipt rather than poisoning other valid events. Database-invalid text/time is rejected during normalization.
4. A database transaction binds the single channel and commits inbox receipts. Only then does HTTP return success. A storage error returns 503 without a successful receipt ACK.
5. The immediate/background worker selects due receipts. A PostgreSQL transaction-level account lock prevents overlapping workers from processing the same source concurrently. Earlier unresolved events block only the same conversation.
6. Sender identity is `(connectionId, userId)`. Conversation identity is JSON encoding of `['LINE', connectionId, sourceType, userId/groupId/roomId]`. Case/thread queries also explicitly filter platform and connection; reanalysis preserves scope.
7. Existing classifier is reused. Explicit non-case messages and uncertain initial messages are stored without Case/Extraction/customer creation. Unknown follow-ups can use an existing conversation Case; explicit non-case notices do not update it.
8. Business messages use existing `importMessage`, Extraction/Deliverables, Thread Merge, missing-field logic, rules and P6-D3 Review Coordination. A stable scoped Customer is supplied instead of name-based creation. Initial group case ownership remains with its creating customer; group member messages share the group conversation, not the sender's other conversations.
9. All processing writes, including nested Review transactions, run on one scoped PostgreSQL connection. Nested repository BEGIN/COMMIT/ROLLBACK use savepoints and cannot commit the outer processing scope. The inbox is marked processed and linked to Message only in the same successful commit.
10. Failure rolls back Message/Case/Customer/Extraction/Review/Alert writes and records `failed`, attempts, safe `processing_failed` code and capped backoff. Redelivery can make the failed receipt due immediately. The 5s worker scan also recovers previously received/failed events without needing another webhook.

The database scope helper in `db/pool.ts` delegates unchanged to the normal pool outside LINE's explicit transaction scope. All scoped asynchronous work must be awaited; do not overlap independent nested savepoint transactions. Database rollback cannot undo remote AI/profile calls.

## Existing UI

- Existing Messages source badge and LINE filter are retained.
- Conversation kind and provider conversation ID distinguish one-to-one, group and room contexts from Gmail.
- Existing Case links, Case Detail Deliverables/Extraction, Kanban and Review UI are reused.
- `GET /api/integrations/line/status` exposes only non-secret configuration/receipt-processing metadata; Settings has a small refresh/status row, not a credentials editor.
- No browser screenshot/click-through or live official-account result is claimed by automated tests.

## Tests and Validation

All writing tests require an explicit matching isolated test database. New scripts validate test mode, database-name prefix, DATABASE_URL and current_database before writes. No real Gmail/LINE/provider credentials are used.

- `npm run reliability:line --workspace @casebee/api`: signed service-level intake, exact-body/missing-secret rejection, duplicates/redelivery, concurrent intake/processing, malformed/NUL/time inputs, single-channel binding, user/group/room isolation, same-name sender safety, non-case handling, cross-platform collision safety, extraction, reviews, human protection and late-failure recovery.
- `apps/api/src/scripts/lineMvpHttpAcceptance.ts`: actual temporary local API, HTTP rejection/ACK semantics, persisted receipt before processing, duplicates, actual core pipeline, API data visibility, missing-secret server; optional `CASEBEE_TEST_INTAKE_FAILURE=true` verifies storage failure returns 503 and retry succeeds.
- `apps/api/src/scripts/lineMvpMigrationAcceptance.ts`: synthetic schema005 legacy rows -> 006 twice; old columns unchanged, nullable origin fields remain null, inbox/index checks.
- Existing P4, P5, P6-B, P6-D2, P6-D3, accuracy, type-check, build, smoke and diff checks remain the regression baseline. P6-B uses a fresh isolated DB and mock Gmail.

Final validation results:

| Check | Result |
| --- | --- |
| LINE service reliability | PASS, 15 scenario groups; no live external requests |
| Signed local HTTP acceptance | PASS, including missing-secret 503, invalid-signature 401, exact-body verification, durable-before-ACK and duplicate receipt |
| HTTP intake storage failure | PASS, injected failure returns 503 without receipt; retry returns 200 |
| Migration 005 -> 006 twice | PASS, legacy columns unchanged and new origin columns null |
| Normal migration runner replay | PASS in isolated DB |
| P6-D2 / P6-D3 acceptance | PASS; P6-D3 18 scenario groups |
| P6-B mock Gmail | PASS, E01-E08 on fresh isolated DB |
| P4 / P5 | PASS, P4 14/14; P5 development/holdout metrics 1.0 |
| Accuracy | PASS, thread-context 90/90; existing current-only comparison errors retained |
| Type-check / build / smoke | PASS; smoke 23 extraction regressions |
| Git diff whitespace | PASS |

Implementation validation used seven disposable test databases, all dropped afterward. Final review repeated every listed regression using six newly created isolated databases, including fresh LINE and Gmail fixtures and the optional HTTP storage-failure case; all checks passed and all six databases were dropped. No runtime feature changes were made during final review.

No formal Migration 005/006, real Channel test, production/Gmail data update or browser click-through was performed. Local automated MVP gates pass; live-channel and visual acceptance are still pending. The approval-gated next-stage procedure is [23-real-line-acceptance-preparation.md](23-real-line-acceptance-preparation.md).

## Change Inventory

New files:

- `apps/api/src/services/lineService.ts`
- `apps/api/src/repositories/lineRepository.ts`
- `database/migrations/006_line_mvp.sql`
- `apps/api/src/scripts/lineMvpReliability.ts`
- `apps/api/src/scripts/lineMvpHttpAcceptance.ts`
- `apps/api/src/scripts/lineMvpMigrationAcceptance.ts`
- `docs/22-line-mvp-integration.md`
- `docs/23-real-line-acceptance-preparation.md` (final-review preparation only)

Modified files:

- `apps/api/src/db/pool.ts`: opt-in scoped transaction/savepoint support.
- `apps/api/src/repositories/messagesRepository.ts`: scoped lookup and nullable external identity mapping.
- `apps/api/src/repositories/customersRepository.ts`: prevent source-scoped identities from name-only adoption and unrelated customer-detail messages.
- `apps/api/src/repositories/mappers.ts`, `packages/shared/src/index.ts`: additive origin/status fields, legacy-safe mappings.
- `apps/api/src/services/messageImportService.ts`: optional scoped origin and supplied stable customer; existing pipeline remains shared.
- `apps/api/src/services/messageReanalysisService.ts`: preserve message scope.
- `apps/api/src/services/threadContextService.ts`: source-correct summary wording only; merge rules unchanged.
- `apps/api/src/server.ts`: raw signed webhook, durable ACK, worker and status endpoint.
- `apps/web/src/pages/MessagesPage.tsx`, `SettingsPage.tsx`, `services/api.ts`: minimal conversation/source/status visibility.
- `apps/api/package.json`, `.env.example`, `README.md`, `docs/06-integration-line.md`: test command, non-secret configuration examples and current integration guidance.

Gmail service/scheduler, classifier, extraction rules, RAG, AI Review repository/coordination and migrations001-005 have no diff from the main baseline. Pre-existing untracked docs/17 and docs/19 were left untouched.

## Limits and Next Stage

- This is official-account inbound text only. Images/audio/files/stickers, follow/unfollow/postback/unsend handling, outbound replies/push and LINE Login are not implemented; unsupported events are retained as ignored metadata.
- Events without reliable sender or conversation identity are ignored with a reason, not guessed. In particular, group/room events without userId do not create a customer/case.
- Initial uncertain text has no automatic Case. Existing conversation follow-ups can be analyzed; no separate triage UI or historical-customer request is invented.
- No cross-platform manual Customer/Case linking UI. Next phase can add explicit confirmed relationships; never merge by similar display names.
- No multi-project-per-conversation selection UI or complete multi-account management; retain existing Case merge/review behavior within one scoped conversation.
- Processing is intentionally serialized per official account. Retry backoff is capped at 300s; no dead-letter management UI or per-event error detail editor is added.
- DB transactions can remain open while optional existing AI providers run. Rule-mode processing and mocked profiles are the verified local test baseline; provider latency/availability and operational throughput require separate live validation.
- Existing API lacks full application authentication/authorization. Do not expose administrative/read/mutation routes to the internet merely to enable the webhook; public deployment is not approved by this MVP.
- Production Migration 005/006, live LINE token/webhook configuration and browser acceptance remain explicit follow-up gates. No formal Gmail or historical Case was changed.
- Final review commits the reviewed MVP and preparation documents only. No Push or real-service activation is implied; live acceptance remains separately approval-gated.
