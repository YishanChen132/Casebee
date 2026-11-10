# Reversible Cross-Platform Customer and Case Linking MVP

## Targeted Model Review

- A Message has an original `case_id`; a Case has an original `customer_id`. There was no reversible cross-platform identity mapping or message-to-additional-Case relation.
- Gmail preserves its provider thread ID; LINE uses a connection/source-kind/provider-conversation namespace and explicit connection/sender metadata.
- LINE Customer identity is connection + external sender ID. Gmail's legacy Customer resolution is still name + platform; this task does not rewrite historical or same-platform customer resolution.
- Existing manual Case fields and reviewed values are protected by the existing Merge/Review contract; Deliverables have explicit `user_confirmed` provenance.
- Existing application endpoints do not have a complete login/tenant authorization model. New linking operations therefore use a narrowly scoped, fail-closed operator capability, not an invented authenticated user from request JSON.

## Semantics

Identity linking records an exact Message sender identity (platform, original connection or legacy-null connection, sender ID) and a human-confirmed target Customer. It does not rename, delete or physically merge either original Customer. The target Customer panel shows authorized associated sender messages and original Case references; original cards/counts remain based on original ownership.

Case linking adds a reference from one selected Message to one additional target Case. It never changes the Message's original `case_id`, sender, platform, Gmail thread ID or LINE conversation identity. The original Case retains its Messages, Extractions and historical ownership, even if every message is additionally associated elsewhere. A previously unassigned Message retains its null original Case.

Only one active target Customer per source identity and one active additional Case per Message are supported. A different target requires explicit unlink first. Future messages continue the original platform/conversation pipeline; selecting one old Message does not silently reroute a whole conversation or rewrite new Case ownership.

Undo marks the association inactive and appends history. Original Customer/Case/Message/Extraction rows are not deleted or moved. Re-linking a historical pair reuses its association ID and increments its version; old create payloads cannot resurrect a revoked association.

## Migration 007

`007_cross_platform_links.sql` adds:

- `customer_identity_links`: exact sender snapshot, source Message, original Customer reference, target Customer, active/version and creator/activator/revoker metadata.
- `case_message_links`: source Message, immutable original Case reference, additional target Case, active/version and actor/time metadata.
- `cross_platform_link_history`: append-only link/unlink/propose actions, server-verified actor, version and optional proposal audit details.
- Nullable Extraction `analysis_case_id` / `case_message_link_id` to distinguish target-context evidence from original Case analysis.
- Nullable Review `context_active` / `context_link_id` for association provenance and revocation eligibility. Existing rows default to legacy-null eligibility.

New unique indexes enforce active identity/message linkage and historical pair identity. New tables/FKs are additive; 001-006 are unchanged. No historical links are guessed or backfilled. Migration 005-007 was not applied to any production/formal database in this implementation.

## Authorization Boundary

The new APIs are disabled with HTTP 503 unless a valid `CROSS_PLATFORM_LINK_OPERATORS` JSON configuration is injected through trusted server environment configuration. No credentials are stored in application tables, UI storage or logs.

Each configured entry has:

```text
id: stable operator identifier
token: random runtime secret (at least 24 printable ASCII characters; use high entropy)
customerIds: explicit allowed Customer IDs
caseIds: explicit allowed Case IDs
messageIds: optional explicit IDs for unassigned Messages only
```

There are no wildcard grants. Case access also requires its owning Customer grant. Assigned source Messages require their original Case and Customer grants; unassigned Messages require an explicit Message grant. Identity linking additionally checks a known scoped LINE sender Customer when present. All source and target checks are server-side.

Requests use `Authorization: Bearer ...`. Operator identity comes only from the verified server entry, never body `actor`, `operator` or display name. The UI password state is in-memory only, with explicit loading and invalidated responses on credential/selection changes. No localStorage/sessionStorage or credential editor is introduced.

Missing/invalid credentials return 401; insufficient scope 403; missing confirmation/invalid payload 400; stale source/link/review state 409. Feature/configuration failure is closed. The context endpoint returns only permitted resources and associated history. Source-message and target-context reviews are not mixed in the legacy unauthenticated review read view.

This is authorization for the new linking and linked-review boundary, not a replacement for whole-application authentication. Existing unrelated legacy CRUD/read routes still require a separately approved production security plan before public exposure.

## API and UI

All paths below require linking authorization:

| Endpoint | Purpose |
| --- | --- |
| GET `/api/linking/context` | Scoped selection resources, identity/case links, audit history and linked Review Items |
| POST `/api/linking/identity-links` | Explicit sender-to-Customer confirmation |
| POST `/api/linking/identity-links/:id/unlink` | Version-checked identity association undo |
| POST `/api/linking/case-links` | Add one Message to an existing target Case, without moving origin |
| POST `/api/linking/case-links/:id/unlink` | Version-checked additional Case association undo |
| POST `/api/linking/case-links/:id/propose` | Separate explicit submission of source evidence for target-field Review |
| POST `/api/linking/reviews/:id/resolve` | Existing apply/keep/edit decision contract with scoped authorization and link-version validation |

The legacy `/api/reviews/:id/resolve` detects linked Reviews and enforces the same credentials, scope and observed link version; it is not a bypass. Ordinary original-case Review behavior is retained.

Create calls require `confirmed=true` and `expectedSourceCaseId` including explicit null. Reusing a historical association also requires its observed `expectedLinkVersion`. Undo/propose require `expectedVersion`. Linked decisions require `expectedLinkVersion` in addition to the existing field-baseline check.

Existing Customers, Messages and Case Detail panels embed one small reusable linking panel. It shows source platform/identity/conversation, immutable original Case versus additional target, explicit selectors/confirmation, active/inactive links and actor/time history. Source records and original statistics are labeled as retained. No Messages/Kanban redesign or automatic matching is introduced.

Creation selectors exclude excluded resources. Historical links remain visible for authorized undo, including source messages older than the recent selection window. The context returns recent candidate messages plus linked sources and the latest 500 audit actions; complete history remains stored.

## Fields, Proposals and Existing Review Contract

Creating or undoing an association does not analyze or overwrite Case fields. The user can separately choose to propose the linked Message's information.

That action runs the existing analysis/merge and reviewed-field protection functions against the explicitly chosen target Case. Supported differing facts are submitted to the existing Review repository as pending proposals, including fills of previously missing target facts. No authoritative target field is automatically updated. The target-context Extraction has its own ID and original Message reference; original Case Detail excludes these additional-context analyses to avoid misrepresenting them as original-case extraction.

This is an explicit import of evidence into a new Case context, not background reanalysis or a new webhook/customer message. Metadata records `manual_link_proposal:<reason>` and link audit identifies the approving operator. Existing dedup and applied/kept/edited decisions are reused.

If an unresolved linked proposal became stale after a target edit, a fresh explicit proposal may rebase that pending item's baseline. It archives the prior baseline, new baseline, suggested value, creating Extraction and current analysis ID in link audit details. It does not rewrite terminal decisions or decision history. Rebase increments the association version, so an older confirmation cannot apply against the new baseline. This behavior is limited to explicit linked proposals; generic background reanalysis/stale-decision rules are unchanged.

Unlinking deactivates unresolved Review contexts and synchronizes related operational flags/alerts while retaining conflict evidence and stored pending records. A revoked context cannot be applied. Re-linking can reactivate only unresolved proposals; field-baseline checks still apply, and terminal decisions never reopen.

Previously accepted or manually edited target fields are human decisions. Unlink does not roll them back. Restoring a field requires a new explicit edit/Review decision; silently restoring old snapshots would risk overwriting subsequent work.

## Transactions and Concurrency

- Linking changes run in a database transaction, with a linking-operation advisory lock and consistent Case/Message locks.
- Unique active/pair indexes and transaction lookup prevent duplicate associations under repeated/concurrent operations.
- Initial duplicates are idempotent; lifecycle changes require observed versions. Delayed initial create or decision requests cannot undo intervening revocation/relink actions.
- Association audit and state changes commit together. Original Cases are never orphaned by moving their messages.
- Existing Review transactions run through the scoped transaction/savepoint helper. Linked decisions preserve Case/Item/History/Alert consistency and record the verified operator actor.

## Tests and Operational Limits

New `reliability:links` and `crossPlatformLinkMigrationAcceptance.ts` require `CASEBEE_TEST_MODE=true`, a `casebee_link_test_` database name, explicit matching DATABASE_URL/current_database and isolated fixtures. The reliability harness disables dotenv credential inheritance and outbound fetch/HTTP in parent and temporary API children.

Coverage includes synthetic signed LINE ingestion, Gmail import, differing and identical names, original identity/thread/Case retention, identity and case undo/retarget/relink, two operators, repeat/concurrent creation, stale source/link/decision rejection, explicit target proposals, manual field preservation, all Review actions, unauthorized/forged actors and legacy resolve bypass, inactive pending contexts, rebase provenance and migration replay. Migration upgrade testing compares all original schema006 rows after 007 executes twice and checks legacy-null metadata.

No production data, formal migrations, real Gmail/LINE sync, cross-platform automatic identity merge, registry implementation or push is part of this implementation/final review. Browser click-through remains unverified; API/SQL tests do not substitute for visual acceptance.

### Validation Results

| Check | Result |
| --- | --- |
| `reliability:links` | PASS, 12 coverage groups, including real local HTTP authorization and two operators |
| 006 -> 007 upgrade / replay | PASS, all original columns unchanged and new legacy metadata null |
| Normal migration runner / replay | PASS, isolated DB only |
| LINE service reliability / signed local HTTP | PASS, 15 LINE groups and storage-failure/retry acceptance |
| Mock Gmail P6-B | PASS, E01-E08 on fresh isolated DB |
| P6-D2 / P6-D3 | PASS, including 18 P6-D3 groups |
| Classification P4 / comparison P5 | PASS, 14/14 P4 and P5 development/holdout metrics 1.0 |
| Accuracy | PASS, thread-context 90/90; existing current-only comparison errors retained |
| Type-check / build / smoke | PASS; smoke 23 extraction regressions |
| Git whitespace check | PASS |

One added rebase test initially used amounts below the existing extraction rule's minimum; its fixture was corrected to 10000/20000/15000 without changing extraction rules. Final writing validation used seven disposable databases, all dropped afterward. Temporary API children were stopped. No formal database or external Gmail/LINE service was used.

Final commit review repeated every listed check in seven newly created isolated databases; all passed, all seven databases were dropped and owned temporary API children were stopped. Review confirmed sender identity/original message.case_id retention, no automatic cross-platform name merge, audited undo without reverting accepted fields, linked decision version/baseline 409 checks, unique active links and disabled-by-default authorization. Existing unauthenticated CRUD was not expanded to expose linking operations or linked-target review data. A small frontend error-parser correction reads backend `error.message` so authorization/stale reasons display correctly; no feature or Review rule was added during final review.

Business verification is documentation-only in [25-business-verification-handoff.md](25-business-verification-handoff.md). No008 SQL, provider change or real registry query was introduced.

### Change Inventory and Remaining Limits

New files:

- `database/migrations/007_cross_platform_links.sql`
- `apps/api/src/crossPlatformLinkRoutes.ts`
- `apps/api/src/repositories/crossPlatformLinksRepository.ts`
- `apps/api/src/services/linkingAuthorization.ts`
- `apps/api/src/services/crossPlatformLinkingService.ts`
- `apps/api/src/scripts/crossPlatformLinkReliability.ts`
- `apps/api/src/scripts/crossPlatformLinkMigrationAcceptance.ts`
- `apps/web/src/components/CrossPlatformLinkPanel.tsx`
- `docs/24-cross-platform-linking-mvp.md`
- `docs/25-business-verification-handoff.md` (final-review handoff only)

Modified files: shared types, API registration/linked-review guard, Case/Message/Review relationship metadata boundaries, the existing web API client and three page entry points, API test scripts manifest, and the blank environment example setting. Generic Review states, suggested-value dedup and decision rules are retained; new metadata admits explicit linked target contexts and invalidates revoked contexts. Classic migrations005/006 remain compatible with the existing regression tests.

The Kanban async refresh is selection-version guarded so a late linked-review refresh cannot install a previous Case under the current selection. Association-only operations refresh their scoped linking context rather than unnecessarily reloading unrelated parent data.

Important limits:

- Feature activation requires approved Migration 007 and trusted operator configuration; it is disabled by default. No formal Migration 005-007 was run.
- Authorization protects new linking and linked-review operations, including the legacy resolve entry for linked items. It does not retroactively secure unrelated unauthenticated legacy application endpoints or create a tenant/user-login system. Keep this local/private until whole-application security is separately addressed.
- Original Customer cards, Case ownership and statistics are not physically merged. Canonical Customer/target Case association views are additive and operator-scoped.
- Future conversation messages are not automatically rerouted into an additional Case, and undo does not reverse already accepted manual field decisions.
- Live Gmail/LINE linking and actual browser click-through/screenshots remain pending; no visual PASS is claimed.
- Final review commits only the reviewed linking MVP and handoff documents. Existing untracked docs/17 and docs/19 remain excluded and untouched. No push or live-service activation is implied by the commit.
