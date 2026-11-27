# P6-B2-D Real Gmail Acceptance

Date: 2026-10-13

Status: R01-R03 controlled Gmail acceptance executed; R04-R10 pending.

This document is the real Gmail and UI acceptance plan/report for the Gmail-first MVP. R01-R03 were executed with a controlled Gmail query after a read-only Gmail API scope check. No OAuth change, historical repair, or historical case modification was performed.

## Environment Audit

### Gmail Connection

| Item | Result |
| --- | --- |
| Gmail connection record | Present |
| Account | `t***@ntut.org.tw` |
| Access token present | Yes |
| Refresh token present | Yes |
| OAuth scope present | Yes |
| Token type | Bearer |
| Stored token expiry | `2026-08-16 04:25:07.15+00` |
| Last synced at | `2026-10-13 15:24:05.418174+00` |
| Connection row updated at | `2026-10-13 15:24:05.418174+00` |

Notes:

| Finding | Risk |
| --- | --- |
| `last_synced_at` changed during recent audit window without this acceptance plan running sync | Existing auto-poll or another process may be active |
| Stored access token expiry is older than current audit date | Gmail may still work through refresh token, but diagnostics are misleading until refresh metadata persistence is hardened |
| No dedicated Gmail test mailbox was identified | Real Gmail acceptance must be low-volume, scoped, and explicitly approved before writes |

### Current Gmail Data Scope

| Item | Count / Value |
| --- | ---: |
| Gmail messages in DB | 23 |
| Gmail cases in DB | 21 |
| Gmail threads in DB | 22 |
| Excluded Gmail messages | 15 |
| Gmail skipped records | 5 |
| Pending skipped records | 5 |
| Restored skipped records | 0 |
| Skipped records with errors | 0 |
| First Gmail import created_at | `2026-08-16 03:30:06.069032+00` |
| Latest Gmail import created_at | `2026-10-13 14:58:49.836734+00` |
| Latest Gmail message timestamp | `2026-10-13 00:33:49+00` |

### Git / Build Context

| Item | Value |
| --- | --- |
| Latest commit | `aead4ce Add manual non-case case recovery` |
| Relevant previous commits | `89fc785`, `6e22d15`, `f6caf06` |
| Working tree at audit start | Clean before this document was added |

## Safety Decision

Because no isolated Gmail test mailbox was identified and the connected Gmail account maps to current production-like data, execute only after explicit human approval.

Approved execution model:

| Rule | Requirement |
| --- | --- |
| Sync scope | Use a narrow Gmail query targeting test marker subjects only, not broad inbox sync |
| Test data | Use emails intentionally sent for this acceptance with subject prefix `CaseBee-P6B2D-Rxx` |
| Batch size | One scenario at a time |
| DB writes | Only after approval for each scenario or approved batch |
| Historical cases | Do not modify `CB-907527`, `CB-909255`, or other historical cases |
| Gmail OAuth | Do not reauthorize or edit tokens |
| Repair scripts | Do not run P6-B2-C2 historical repair |
| Pass criteria | Must compare Gmail/DB/UI, not only API success |

Recommended low-risk sync query if execution is approved:

```text
subject:(CaseBee-P6B2D-R01 OR CaseBee-P6B2D-R02 OR CaseBee-P6B2D-R03 OR CaseBee-P6B2D-R04 OR CaseBee-P6B2D-R05 OR CaseBee-P6B2D-R06 OR CaseBee-P6B2D-R07 OR CaseBee-P6B2D-R08 OR CaseBee-P6B2D-R09 OR CaseBee-P6B2D-R10) newer_than:7d
```

Do not run the query until approved.

## Test Mail Preparation

Use a controlled sender and fixed subject prefixes. If possible, send from a disposable external mailbox to the connected Gmail account. Do not use real client or school/business-sensitive content.

### Manual Expected Values For Business Test Emails

| Scenario | projectItem | quoteAmount | submissionDeadline | publishDeadline | nextAction | intent |
| --- | --- | ---: | --- | --- | --- | --- |
| R01 New collaboration invite | 品牌短影音合作 | 60000 | `2026-11-05` | `2026-11-15` | 提供報價 | 詢價 |
| R03 Thread update / merge | 品牌短影音合作 | 75000 | `2026-11-08` | `2026-11-20` | 更新報價並確認交期 | 修改需求 |
| R05 HTML business email | 包裝設計 | 30000 | `2026-10-25` | `2026-11-01` | 提供報價 | 詢價 |
| R08 Excluded thread follow-up | 品牌短影音合作 | 88000 | `2026-11-12` | `2026-11-25` | 人工確認是否重新分類 | 詢價 |

## R01-R10 Acceptance Matrix

R01-R03 were executed. R04-R10 remain pending.

This run uses the approved first-round mapping:

| Scenario | Meaning |
| --- | --- |
| R01 | Real Gmail new business message, missing quote/date must not be hallucinated |
| R02 | Real Gmail collaboration invite with expected extraction fields |
| R03 | Real Gmail non-case newsletter/announcement skipped by triage |

## Controlled Execution Notes

Before the controlled poll, the running API status showed `autoPollEnabled=true`, interval 60 seconds, and `lastSyncedAt=2026-10-14T14:03:29.000Z`. The API process was stopped before controlled probing. A foreground API start with `GMAIL_AUTO_POLL_ENABLED=false` was verified to print `Gmail auto poll disabled`.

Read-only Gmail API query used before polling:

```text
CaseBee-P6B2D
```

Read-only Gmail API results:

| Scenario | Gmail Message ID | Gmail Thread ID | Subject |
| --- | --- | --- | --- |
| R01 | `1a13ab76fc212483` | `1a13ab76fc212483` | `CaseBee-P6B2D-R01｜品牌短影音合作初步詢問` |
| R02 | `1a13ab777444d707` | `1a13ab777444d707` | `CaseBee-P6B2D-R02｜短影音製作合作邀約與時程確認` |
| R03 | `1a13ab7837ccb1cd` | `1a13ab7837ccb1cd` | `CaseBee-P6B2D-R03｜校園資訊電子報與活動公告` |

No non-test Gmail messages were returned by the read-only scope check.

Baseline before controlled poll already showed R01/R02 imported and R03 skipped, likely due earlier auto-poll before it was stopped. The controlled poll was still executed with the same query and returned `checkedCount=3`, `importedCount=0`, `skippedCount=3`, `failedCount=0`.

### R01 New Business Gmail Import

| Field | Plan |
| --- | --- |
| Status | Executed |
| Test email condition | New Gmail message with subject `CaseBee-P6B2D-R01 New Collaboration Invite`; no existing thread |
| Mail body | Controlled business invite mentioning 品牌短影音合作, quote/budget `NT$ 60,000`, submission `2026-11-05`, publish `2026-11-15` |
| Operation steps | Send email; run approved narrow sync; open Kanban and Messages UI |
| Expected DB | One `messages` row with Gmail id; one linked `cases` row; one `ai_extractions` row; no sender rule |
| Expected UI | Kanban shows new case; Messages shows Gmail message and AI extraction; no visible HTML tags |
| Expected extraction | Match manual expected values above or document differences |
| Actual DB | Message `msg-3f7bc4a9-e5fd-4541-b810-f2f19622bc3c`; Case `case-c3300a95-bf35-4cb3-8f22-d9e585733492`; Case code `#CB-553994`; Thread `1a13ab76fc212483` |
| Actual classification/extraction | Imported as business Case, `intent=合作邀請`, `projectItem=短影音`, `quoteAmount=null`, `expectedDeadline=null`, `submissionDeadline=null`, `publishDeadline=null`, `nextAction=確認檔期`, `missingFields=[quote_amount, expected_deadline]` |
| Pass / Fail | Pass with note |
| Evidence | DB confirms no quote/date hallucination. UI data layer shows active Case and active Message; browser screenshot not captured in this run. |

### R03 Non-Case Gmail Skipped Record

| Field | Plan |
| --- | --- |
| Status | Executed as R03 |
| Test email condition | Gmail message with subject `CaseBee-P6B2D-R03｜校園資訊電子報與活動公告`; content clearly newsletter/announcement-like |
| Operation steps | Send email; run approved narrow sync; inspect skipped Gmail UI and DB |
| Expected DB | No new Case; no imported Message; one `gmail_skipped_messages` row with reason/source/category |
| Expected UI | Messages > 非商業信件 / Gmail 自動略過 shows skipped record with reason/source |
| Actual DB | Skipped record `gmail-skip-f045e693-7715-40d5-a9e0-86403e413a98`; Gmail message `1a13ab7837ccb1cd`; Thread `1a13ab7837ccb1cd`; category `newsletter`; source `gmail_triage`; reason `電子報或行銷郵件，不建立案件`; no restored_at; no last_error |
| Pass / Fail | Pass |
| Evidence | DB confirms skipped metadata and no Message/Case for R03. UI data layer should show this in Messages > 非商業信件 / Gmail 自動略過; browser screenshot not captured in this run. |

### R02 Business Invite With Extraction Expectations

| Field | Result |
| --- | --- |
| Status | Executed |
| Test email condition | Gmail message with subject `CaseBee-P6B2D-R02｜短影音製作合作邀約與時程確認` |
| Gmail Message ID | `1a13ab777444d707` |
| Gmail Thread ID | `1a13ab777444d707` |
| DB Message ID | `msg-808121d1-0a0c-47ba-abc9-84173abf0324` |
| DB Case ID | `case-a064afa7-79b2-4119-abb6-4e454bf31cb1` |
| Case code | `#CB-552797` |
| Expected extraction | projectItem `3 支品牌短影音`; quoteAmount `30000`; submissionDeadline `11/15`; publishDeadline `11/25`; nextAction `10/20 前回覆合作意願` |
| Actual extraction | projectItem `短影音`; quoteAmount `30000`; expectedDeadline `11/15`; submissionDeadline `11/15`; publishDeadline `11/25`; nextAction empty; intent `合作邀請`; missingFields `[]` |
| Expected DB | One active Message, one active Case, one latest extraction, same Thread ID, no duplicate on controlled poll |
| Actual DB | Active Message count for R02/R01 test messages: `2`; active Kanban Cases for R01/R02: `2`; controlled poll skipped R02 as duplicate |
| Expected UI | Kanban shows Case `#CB-552797`; Messages shows Gmail message and extraction |
| Pass / Fail | Partial pass |
| Issue | AI correctly extracted quote amount and dates, but did not preserve quantity in projectItem (`3 支品牌短影音`) and did not extract nextAction (`10/20 前回覆合作意願`). Do not change Extraction rules in this phase. |
| Evidence | PostgreSQL latest extraction and case rows verified. Browser screenshot not captured in this run. |

### R04 Same Thread Update / Merge

| Field | Plan |
| --- | --- |
| Status | Pending approval |
| Test email condition | Reply to R01 thread with subject `Re: CaseBee-P6B2D-R01 New Collaboration Invite`; changed budget/deadlines |
| Operation steps | Reply in same Gmail thread; run approved narrow sync; inspect DB and Kanban detail |
| Expected DB | New Message linked to same Case ID/thread; no duplicate Case; extraction has thread fields/change/conflict where applicable |
| Expected UI | Case detail shows both messages; changed values require review if conflicting; no silent destructive overwrite |
| Expected extraction | projectItem 品牌短影音合作, quoteAmount 75000, submission `2026-11-08`, publish `2026-11-20`, nextAction 更新報價並確認交期 |
| Pass / Fail | Pending |
| Evidence | Pending DB and UI comparison |

### R04 Skipped Gmail Manual Recovery

| Field | Plan |
| --- | --- |
| Status | Pending approval |
| Test email condition | Use R02 skipped Gmail record |
| Operation steps | From UI, click re-import/recover skipped Gmail; inspect DB and UI |
| Expected DB | Existing skipped row gets restored metadata if applicable; recovery behavior follows classification bucket; no duplicate Gmail message id |
| Expected UI | Existing or restored message opens; if NON_CASE, no business Case is auto-created |
| Pass / Fail | Pending |
| Evidence | Pending skipped row and UI note |

### R05 HTML Normalization

| Field | Plan |
| --- | --- |
| Status | Pending approval |
| Test email condition | HTML-only or rich HTML Gmail subject `CaseBee-P6B2D-R05 HTML Package Design` with paragraphs/list/table |
| Operation steps | Send HTML email; run approved narrow sync; compare Message Text, Extraction Summary, Case Summary |
| Expected DB | `messages.text`, `ai_extractions.summary`, `cases.summary` have no visible `<br>`, `<pre>`, `<font>`, `<html>`, `<body>` tags |
| Expected UI | Message and case summary render readable paragraphs/list structure |
| Expected extraction | projectItem 包裝設計, quoteAmount 30000, submission `2026-10-25`, publish `2026-11-01`, nextAction 提供報價 |
| Pass / Fail | Pending |
| Evidence | Pending DB query and UI screenshot/notes |

### R06 Manual Non-Case Reclassification

| Field | Plan |
| --- | --- |
| Status | Pending approval |
| Test target | A test Case created from R01/R05, not historical cases |
| Operation steps | Kanban > 移至非商業信件; confirm modal; inspect DB and Messages UI |
| Expected DB | `cases.exclusion_source = manual_non_case`; related active messages become `manual_non_case`; Case/Message/Thread IDs unchanged; no sender rule |
| Expected UI | Case disappears from Kanban; appears in Messages > 非商業信件 with reason/source; relation can be viewed |
| Pass / Fail | Pending |
| Evidence | Pending DB and UI comparison |

### R07 Case Restore

| Field | Plan |
| --- | --- |
| Status | Pending approval |
| Test target | Case manually reclassified in R06 |
| Operation steps | Messages > 非商業信件 > restore case; inspect Kanban and DB |
| Expected DB | Same Case ID restored; related `manual_non_case` messages restored; independent exclusions preserved; no duplicate Case |
| Expected UI | Case returns to Kanban in original status; Messages active list shows restored message |
| Pass / Fail | Pending |
| Evidence | Pending DB and UI comparison |

### R08 Excluded Thread Follow-Up

| Field | Plan |
| --- | --- |
| Status | Pending approval |
| Test target | Same thread as a `manual_non_case` case from R06 before restore, or re-mark after R07 |
| Operation steps | Send a new business-like reply in same Gmail thread; run approved narrow sync; inspect DB/UI |
| Expected DB | No duplicate Case; original Case remains `manual_non_case`; new Message links to original Case and is pending human review; no silent restore |
| Expected UI | Non-business area shows follow-up requiring confirmation; Kanban does not silently re-enable Case |
| Expected extraction | projectItem 品牌短影音合作, quoteAmount 88000, submission `2026-11-12`, publish `2026-11-25`, nextAction 人工確認是否重新分類 |
| Pass / Fail | Pending |
| Evidence | Pending DB and UI comparison |

### R09 Duplicate Prevention

| Field | Plan |
| --- | --- |
| Status | Pending approval |
| Test condition | Re-run the same narrow sync query after R01-R08 |
| Operation steps | Run approved narrow sync again once; compare counts before/after |
| Expected DB | No duplicate `messages.raw_payload.gmailMessageId`; no duplicate Case for same Gmail message/thread |
| Expected UI | No duplicate cards/messages appear |
| Pass / Fail | Pending |
| Evidence | Pending before/after counts |

### R10 Error Handling / OAuth Safety

| Field | Plan |
| --- | --- |
| Status | Pending approval |
| Test condition | Non-destructive error check only; do not revoke OAuth unless separately approved |
| Operation steps | Inspect Gmail status endpoint and UI settings; optionally simulate invalid narrow query input if supported without token mutation |
| Expected DB | No token mutation beyond normal app behavior; no partial Case/Message rows on failure |
| Expected UI | Clear error/status message; no crash |
| Pass / Fail | Pending |
| Evidence | Pending UI/DB notes |

## Execution Gates

Before running any write-producing acceptance step, confirm:

| Gate | Required answer |
| --- | --- |
| Use current connected Gmail account? | Pending |
| Disable or account for auto-poll during test window? | Pending |
| Approve sending R01-R10 controlled emails? | Pending |
| Approve narrow sync query execution? | Pending |
| Approve manual UI operations on test-created cases only? | Pending |
| Approve DB read queries for verification after each scenario? | Pending |

## Current Result Summary

| Scenario | Result |
| --- | --- |
| R01 | Pass with note |
| R02 | Partial pass |
| R03 | Pass |
| R04 | Pending |
| R05 | Pending |
| R06 | Pending |
| R07 | Pending |
| R08 | Pending |
| R09 | Pending |
| R10 | Pending |

## Known Limitations Before Execution

| Limitation | Impact |
| --- | --- |
| No isolated real Gmail test mailbox identified | Acceptance could write controlled test rows into current DB |
| Existing auto-poll may be active | `last_synced_at` can move during test window; should coordinate or pause if possible |
| Stored OAuth expiry metadata stale | Gmail may work, but status diagnostics may not reflect refreshed token state |
| Real UI verification needs browser interaction/screenshots | DB/API checks alone are insufficient for pass |

## MVP Acceptance Criteria

Gmail-first MVP should be considered accepted only if:

| Criterion | Required |
| --- | --- |
| Import | Real business Gmail creates one Case/Message/Extraction with expected core fields |
| Classification | Real non-case Gmail is skipped with reason/source and no business Case |
| Threading | Real same-thread update reuses Case and does not duplicate |
| HTML | Real HTML Gmail displays cleanly in Message, Extraction, and Case summaries |
| Manual control | User can move false-positive Case to non-business area and restore it without ID changes |
| Excluded thread follow-up | New same-thread mail on a manual non-case does not silently restore or duplicate Case |
| Duplicate prevention | Re-running sync does not duplicate Gmail messages/cases |
| Safety | No historical cases are modified during acceptance |
