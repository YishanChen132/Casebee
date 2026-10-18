# P6-D3 Review Pipeline Reliability

## Scope and Safety

- Reuse the existing review repository, API, UI and pending/applied/kept/edited states.
- No Classification, RAG, Hybrid Search or extraction-rule changes.
- No production migrations, Gmail calls, case reanalysis or historical repairs were performed.
- CB-364336 and its historical extraction/review gap were not modified.
- All writing validation used explicitly named disposable PostgreSQL test databases.

## Migration 005

`database/migrations/005_p6d3_review_lifecycle.sql` adds:

- `ai_review_items.extraction_id`: nullable FK to the extraction which created the item.
- `ai_review_items.dedup_key`: nullable text with a unique index; multiple legacy nulls are valid.
- `ai_extractions.event_source`: nullable import/reanalysis origin.
- `ai_extractions.review_reason`: nullable lifecycle decision explanation.
- `ai_extractions.review_item_ids`: nullable JSONB linking an analysis to reused or newly created items.

Migrations 001-004 are unchanged. No status constraints or data backfill are introduced.
The upgrade acceptance creates a schema-004 database with legacy records in all four review states, applies 005 twice, and compares every original Case/Message/Extraction/Review column. New metadata remains null on legacy rows. The normal migration runner was also executed twice against that database.

## Coordination

Import and reanalysis call `coordinateMessageReview` with an explicit event source and the saved extraction ID.
The repository coordinates item creation, association, alerts and operational extraction status in a transaction under the Case row lock.

| Situation | Behavior |
| --- | --- |
| New message, actual conflict | Create pending review; preserve Case values |
| Same message/suggestion, pending exists | Reuse item |
| Same message/suggestion, decision exists | Preserve decision/history; do not reopen |
| Reanalysis without an existing review | Record historical difference; create no customer request |
| New message after prior decision | New message identity allows a new review |
| Review baseline no longer equals current Case | Keep evidence, expose `isStale`, disable actions |
| Previously reviewed field is explicitly null | Preserve null during analysis; do not silently refill |

Dedup identity is SHA-256 of canonical JSON for `[caseId, messageId, field, suggestedValue]`.
Object keys are sorted recursively. Null, empty arrays, numbers, strings, objects and array order remain distinct. Deliverables object property ordering does not change the key.

Before insertion, the repository searches existing same-message/field suggestions in both pending and terminal states, including rows with null legacy keys. Such rows are reused without backfilling their key or extraction ID. Case locking serializes legacy lookup/create; the unique index additionally protects new keys.

The original creating Extraction ID remains on the Review Item. Subsequent analyses reference that same item through `review_item_ids`, avoiding repeated review creation without losing analysis provenance.

## Decisions and Concurrency

Apply/keep/edit use one transaction and a consistent lock order: Case, then Review Item.

1. Require a pending item and active Case.
2. Compare the current Case field against the review baseline with type-preserving canonical equality.
3. Return HTTP 409 for a stale baseline or a previously decided item.
4. Validate the final value and atomically update Case, Item, History, related Alert and linked operational extraction state.
5. Keep records the actual current Case value. Deliverables decisions retain `user_confirmed` provenance.

Parallel decisions produce one winner and one history row. Other decisions roll back.

Case reads used for analysis also carry a non-serialized internal snapshot token. Import/reanalysis Case updates compare this token in SQL, preventing an analysis based on old data from undoing an intervening manual decision. A changed snapshot yields HTTP 409 rather than a silent overwrite; a newly saved analysis records `stale_analysis_baseline` when its Case update fails for this reason.

## Operational Status and Evidence

- `conflicting_fields`, `extracted_fields`, and prior decision histories are retained.
- Current message badges and UI actions use valid pending items, not raw historical conflict flags.
- A stale-only message is not labeled resolved merely because a review row exists.
- Linked extraction `needs_human_review` and `review_status` follow effective item state.
- Legacy unlinked extraction metadata remains untouched; its old flags are historical, not current UI authority.
- Reasons include `new_message_conflict`, `existing_pending_review`, `existing_decision`, `historical_difference`, `stale_review`, `stale_analysis_baseline`, and `no_conflict`.
- Manual Case edits refresh linked operational state and review alerts. If a pending baseline becomes valid again, its actionable state and linked alert are restored.
- Existing non-case message classification/recovery flags are unchanged.

## Tests

New commands/scripts:

- `npm run reliability:p6d3 --workspace @casebee/api`
- `apps/api/src/scripts/p6d3MigrationAcceptance.ts`

Both require `CASEBEE_TEST_MODE=true`, an explicit `CASEBEE_TEST_DATABASE_ID` beginning `casebee_p6d3_`, and matching URL/connected database names before writes. Migration acceptance requires an empty database; lifecycle reliability requires Migration 005 already applied. The parent test session owns database creation and deletion.

Lifecycle tests cover canonicalization, Mock Gmail imports, confirmed historical differences, repeated analyses, accepted/rejected suggestions, new messages after decisions, all decision actions, stale rejection, extraction associations, legacy null keys, 8-way creation races, parallel decisions, null-valued decisions, stale analysis snapshots, alert reactivation, HTTP 409 and message badge semantics.

The P6-D2 acceptance script applies 005 after completing its 004 upgrade assertions so its existing runtime integration checks remain executable against current code.

Validation results:

| Check | Result |
| --- | --- |
| 004 -> 005 upgrade with existing rows; SQL replay twice | PASS; original columns unchanged, new legacy metadata null |
| Normal `db:migrate` runner replay | PASS |
| `reliability:p6d3` | PASS, 18 scenario groups, including real HTTP 409 against an isolated API |
| Prior P6-D2 acceptance | PASS |
| `classification:p4` | PASS, 14/14 |
| `comparison:p5` | PASS, P5 development/holdout weak-field metrics 1.0 |
| `accuracy` | PASS; thread-context 90/90, existing current-only comparison errors retained |
| `reliability:p6b` | PASS, E01-E08 on a fresh isolated database |
| `type-check` / `build` | PASS |
| `smoke` | PASS, 23 extraction regressions; isolated DB seeded with RAG examples and existing Demo fixtures |
| `git diff --check` | PASS |

The initial implementation validation used five disposable databases, all dropped afterward. Final commit validation and the integration baseline are documented in [21-p6d3-integration-baseline.md](21-p6d3-integration-baseline.md). No runtime redesign was made during that final validation.

## Operational Limits

- Migration 005 must be deployed before starting the updated API; it was not applied to the production database in this task.
- No legacy duplicate reviews or orphaned historical flags are automatically repaired.
- Stale rows remain stored as pending evidence with `isStale=true`; no dismissed/superseded state or second UI was introduced.
- An analysis snapshot conflict returns 409 and retains analysis evidence; the client must retry explicitly.
- Message ingestion and analysis storage still precede the review coordination transaction. A process interruption can leave analysis with `awaiting_coordination`; the review system does not mark it actionable merely from raw conflict evidence.
- Browser click-through acceptance remains pending; API and SQL tests are not presented as browser evidence.
