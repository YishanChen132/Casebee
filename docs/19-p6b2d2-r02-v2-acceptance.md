# P6-B2-D2 R02-V2 Real Gmail Acceptance

Result: Gmail extraction and API persistence PASS; browser UI acceptance NOT VERIFIED.
Source commit: `d42ae58d2b394b0281a281d6809299cb3ec81bcc`.
Sender/account identity is intentionally omitted.

## Safety

- Database: `casebee`; Migration `004_p6d_deliverables.sql` was already registered and all four new columns existed.
- The API initially was not reachable on WSL localhost:4000. A temporary API process was started directly from current TypeScript source.
- Temporary process overrides: `GMAIL_AUTO_POLL_ENABLED=false`, `GMAIL_POLL_MAX_RESULTS=1`, `AI_PROVIDER=rule`.
- The API logged that auto-poll was disabled, and its Gmail status endpoint confirmed this.
- Poll query was `subject:"CaseBee-P6B2D-R02-V2"` plus the exact RFC Message-ID of the prevalidated mail. The RFC address is omitted here.
- Read-only Gmail search returned exactly one mail; its thread had no existing DB messages before import.
- No environment file was changed. The temporary API was stopped after verification.
- No historical case, including CB-552797, was reanalyzed or updated. Only the new V2 test case was edited and reanalyzed.

## Identifiers

| Record | ID |
| --- | --- |
| Gmail Message | `1a14f15b93060641` |
| Gmail Thread | `1a14f15b93060641` |
| Message | `msg-b7ac0b15-8d5e-4f36-bc66-a1220a355ee8` |
| Case | `case-8e8580cf-d2fe-44df-912c-17f847a8a71b` |
| Case Code | `#CB-364336` |
| Initial Extraction | `extract-8c0341d7-c964-4d38-b326-aae4407f7d6f` |
| Test Reanalysis Extraction | `extract-a7f2b4dd-b752-4f29-8c43-f536ea8d7b56` |

## Import

Controlled poll: checked 1, imported 1, skipped 0, failed 0.
Source body: plain text (`bodyWasHtml=false`).

| Field | Expected | Initial Extraction / Case Actual |
| --- | --- | --- |
| projectItem | 短影音 | 短影音 |
| deliverables | `[{"name":"品牌短影音","quantity":3,"unit":"支"}]` | Same |
| deliverablesSource | Not user_confirmed | extracted |
| quoteAmount | 30000 | 30000 |
| submissionDeadline | 11/15 | 11/15 |
| publishDeadline | 11/25 | 11/25 |
| nextAction | 回覆合作意願 | 回覆合作意願 |
| expectedDeadline | Submission date | 11/15 |
| nextActionSource | extracted | extracted |

Initial extraction model: `rule-rag-fallback confidence 0.98`.
Initial `field_sources.deliverables=extracted`, no conflicts, `needs_human_review=false`.

## Test-Only Editing

The following operations were HTTP API tests, not browser clicks:

1. GET `/api/cases` contained the new case.
2. GET `/api/messages` contained the imported message.
3. GET `/api/cases/:id/details` returned the full structured deliverables.
4. PATCH only this test case to `[{"name":"品牌短影音","quantity":4,"unit":"支"}]`.
5. Confirm response persisted `deliverablesSource=user_confirmed`.
6. POST reanalysis only for this new test message.
7. GET case detail and direct SQL verified quantity remained 4, source user_confirmed.

Current test case deliberately remains at quantity 4 after the manual-edit acceptance. It is not a fresh-import baseline anymore.
The original extraction remains intact at quantity 3/source extracted; two extraction rows now exist.
The second extraction retains current-message quantity 3 in `extracted_fields` and records a conflict against user-confirmed quantity 4; its final deliverables remain quantity 4.

## UI Evidence

| Acceptance | Result |
| --- | --- |
| Kanban browser discovery | NOT VERIFIED; list API only |
| Messages original mail and AI panel | NOT VERIFIED; API/data only |
| Case Detail rendering | NOT VERIFIED; detail API only |
| Manual edit/save clicks | NOT VERIFIED; PATCH API only |
| User-confirmed overwrite protection | PASS through API and SQL |
| Visible HTML/data-format browser errors | NOT VERIFIED |
| HTML tags in stored message/summary text | No matching HTML tags found |
| Screenshots | NOT AVAILABLE; no browser-control tool available |

Build success is not used as UI acceptance evidence.

## Bug Found

Reanalysis saves `needs_human_review=true` and a deliverables conflict, but creates no matching `ai_review_items`.
For this test message the review item count is 0 after reanalysis.
Evidence path: `apps/api/src/services/messageReanalysisService.ts` saves extraction metadata but does not create review items as `messageImportService.ts` does.

Impact: manual data is protected, but a reanalysis-generated conflict lacks the normal review resolution items. No runtime code or stored conflict data was repaired during acceptance.

## R04-R10 Readiness

- The R02-V2 extraction/persistence gate passes.
- Full UI acceptance remains open.
- Resolve or explicitly accept the reanalysis review-item gap before treating the entire acceptance as passed.
- Future Gmail tests must continue with auto-poll disabled and a fresh marker-specific query; do not use the unchanged broad default query.
- Do not mark R04-R10 as validated based on this test.
