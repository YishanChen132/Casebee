# P6-B2 Repair Approval Manifest

Date: 2026-10-13

Status: pending human approval. This document is not an authorization to write production data.

Source report: `docs/15-p6b2-historical-data-repair-preview.md`

Scope: field-level approval manifest for historical Gmail display-text cleanup and historical non-case review. This manifest does not approve changing quote amount, deadlines, project item, status, review state, sender exclusion rules, Gmail OAuth credentials, or historical extraction rows.

## Approval Checklist

Fill these values before P6-B2-C2 repair execution.

| Item | Approval |
| --- | --- |
| Approve display-only cleanup for `#CB-907527` | Pending |
| Approve display-only cleanup for `#CB-909255` | Pending |
| Approve any manual cleanup for `#CB-006962` | Pending |
| Approve excluding/archiving `#CB-907527` | Pending, separate action |
| Approve excluding/archiving `#CB-909255` | Pending, separate action |
| Approve metadata-only `raw_payload.threadId` backfill | Pending, separate action |

## Global Safety Rules

All future repair writes must follow these rules.

| Rule | Requirement |
| --- | --- |
| Field whitelist | Only `messages.text`, `cases.summary`, and `ai_extractions.summary` are eligible for HTML display cleanup in this manifest |
| Business fields | Do not update `project_item`, `quote_amount`, `expected_deadline`, `submission_deadline`, `publish_deadline`, `next_action`, `missing_fields`, `status`, `review_status`, `needs_human_review`, or exclusion fields |
| Record scope | Every update must target a single known record ID and a single whitelisted column |
| Before-value guard | Every update must include `WHERE id = ... AND <column> = <expected_before_value>` |
| No broad updates | No `UPDATE` without exact primary key and before-value comparison |
| No deletes | Do not delete Case, Message, Extraction, skipped Gmail, review, or alert records |
| No reanalysis | Do not re-run extraction/classification for all historical Gmail messages |
| No Gmail activity | Do not poll/sync Gmail and do not reauthorize OAuth as part of repair |
| Backup first | Copy exact target rows into backup tables before any approved write |
| Stop on mismatch | If any before-value guard fails, stop the batch and re-audit before continuing |

## Machine-Readable Manifest Preview

This JSON is a preview only. It must not be treated as approval until the approval checklist is explicitly completed by a human reviewer.

```json
{
  "manifestVersion": "p6b2-c1",
  "appliesChanges": false,
  "approvalRequired": true,
  "allowedTables": ["messages", "cases", "ai_extractions"],
  "allowedFields": ["text", "summary"],
  "forbiddenFields": [
    "project_item",
    "quote_amount",
    "expected_deadline",
    "submission_deadline",
    "publish_deadline",
    "next_action",
    "missing_fields",
    "status",
    "review_status",
    "needs_human_review",
    "excluded_at",
    "excluded_reason",
    "exclusion_source"
  ],
  "targetCases": ["#CB-907527", "#CB-909255", "#CB-006962"]
}
```

## HTML Repair Approval Items

The values below are shortened previews for review. P6-B2-C2 must use full exact before/after values from a fresh dry-run report, not these truncated previews, when constructing guarded updates.

### `#CB-907527`

Decision status: pending human confirmation.

Risk: medium. Message body can be display-cleaned, but summaries contain already-truncated `<fo...` fragments that cannot be reliably restored.

Dependencies:

| Dependency | Status |
| --- | --- |
| Confirm this is non-case school admission announcement | Pending |
| Confirm whether Case should be excluded/archived | Pending, separate action |
| Confirm display-only cleanup should proceed even before exclusion decision | Pending |

Approved field whitelist for this case:

| Table | Record ID | Field | Allowed? |
| --- | --- | --- | --- |
| `messages` | `msg-0b68bb60-1714-40fd-b38e-ff73e6a27dc0` | `text` | Pending approval |
| `messages` | `msg-ad3ebc6c-6029-43eb-b675-89d76479592d` | `text` | Pending approval |
| `ai_extractions` | `extract-6e547128-a4f5-4877-9beb-81253edd7466` | `summary` | Pending approval |
| `ai_extractions` | `extract-748649de-cfcd-43fb-bee9-393c8364d877` | `summary` | Pending approval |
| `cases` | `case-44a8cb9a-0ce3-417a-99a4-d905299235e5` | `summary` | Pending approval |

Field-level preview:

| Table | Record ID | Field | Before preview | After preview | Reason | Risk | Human confirmation | Safe rollback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `messages` | `msg-0b68bb60-1714-40fd-b38e-ff73e6a27dc0` | `text` | `Subject: 國立清華大學「116學年度碩士班甄試」－推薦完成通知函 <pre> <br> 親愛的申請者... <font color=red>...` | `Subject: 國立清華大學「116學年度碩士班甄試」－推薦完成通知函 親愛的申請者： 您好 !! ... 國立清華大學 招生策略中心 敬上` | Remove visible HTML tags from historical imported text | Medium | Required | Yes, if full before value is backed up |
| `messages` | `msg-ad3ebc6c-6029-43eb-b675-89d76479592d` | `text` | `Subject: 國立清華大學「116學年度碩士班甄試」－推薦完成通知函 <pre> <br> 親愛的申請者... <font color=red>...` | `Subject: 國立清華大學「116學年度碩士班甄試」－推薦完成通知函 親愛的申請者： 您好 !! ... 國立清華大學 招生策略中心 敬上` | Remove visible HTML tags from historical imported text | Medium | Required | Yes, if full before value is backed up |
| `ai_extractions` | `extract-6e547128-a4f5-4877-9beb-81253edd7466` | `summary` | `<b><br> 的訊息判斷為「一般訊息」；仍缺 專案項目... <pre> <br> 親愛的申請者...` | `的訊息判斷為「一般訊息」；仍缺 專案項目... 國立清華大學「116學年度碩士班甄試」... <fo...。` | Remove visible tags in summary; cannot recover truncated fragment | Medium-high | Required | Yes, but rollback restores polluted summary |
| `ai_extractions` | `extract-748649de-cfcd-43fb-bee9-393c8364d877` | `summary` | `<b><br> 的訊息判斷為「一般訊息」；仍缺 專案項目... Thread context: 已沿用同一 Gmail thread...` | `的訊息判斷為「一般訊息」；仍缺 專案項目... Thread context: 已沿用同一 Gmail thread...` | Remove visible tags in summary; preserve thread context sentence | Medium-high | Required | Yes, but rollback restores polluted summary |
| `cases` | `case-44a8cb9a-0ce3-417a-99a4-d905299235e5` | `summary` | `<b><br> 的訊息判斷為「一般訊息」；仍缺 專案項目... Thread context: 已沿用同一 Gmail thread...` | `的訊息判斷為「一般訊息」；仍缺 專案項目... Thread context: 已沿用同一 Gmail thread...` | Remove visible tags in case summary; no business field changes | Medium-high | Required | Yes, if full row backup exists |

### `#CB-909255`

Decision status: pending human confirmation.

Risk: medium. Message body can be display-cleaned, but summary contains already-truncated `<fo...` fragment that cannot be reliably restored. Current status is `需求確認中`, so exclusion or archival requires separate explicit approval.

Dependencies:

| Dependency | Status |
| --- | --- |
| Confirm this is non-case school admission announcement | Pending |
| Confirm whether Case should be excluded/archived | Pending, separate action |
| Confirm display-only cleanup should proceed even before exclusion decision | Pending |

Approved field whitelist for this case:

| Table | Record ID | Field | Allowed? |
| --- | --- | --- | --- |
| `messages` | `msg-ff32c80b-4fe4-4eb6-9a6c-5234569e5217` | `text` | Pending approval |
| `ai_extractions` | `extract-d5cd3fdb-e4d9-4136-8743-3b9e625adacf` | `summary` | Pending approval |
| `cases` | `case-b15a3146-bae0-44dd-b85b-94fde9ec09d1` | `summary` | Pending approval |

Field-level preview:

| Table | Record ID | Field | Before preview | After preview | Reason | Risk | Human confirmation | Safe rollback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `messages` | `msg-ff32c80b-4fe4-4eb6-9a6c-5234569e5217` | `text` | `Subject: 國立清華大學「116學年度碩士班甄試」－推薦完成通知函 <pre> <br> 親愛的申請者... <font color=red>...` | `Subject: 國立清華大學「116學年度碩士班甄試」－推薦完成通知函 親愛的申請者： 您好 !! ... 國立清華大學 招生策略中心 敬上` | Remove visible HTML tags from historical imported text | Medium | Required | Yes, if full before value is backed up |
| `ai_extractions` | `extract-d5cd3fdb-e4d9-4136-8743-3b9e625adacf` | `summary` | `<b><br> 的訊息判斷為「一般訊息」；仍缺 專案項目... <pre> <br> 親愛的申請者...` | `的訊息判斷為「一般訊息」；仍缺 專案項目... 國立清華大學「116學年度碩士班甄試」... <fo...。` | Remove visible tags in summary; cannot recover truncated fragment | Medium-high | Required | Yes, but rollback restores polluted summary |
| `cases` | `case-b15a3146-bae0-44dd-b85b-94fde9ec09d1` | `summary` | `<b><br> 的訊息判斷為「一般訊息」；仍缺 專案項目... <pre> <br> 親愛的申請者...` | `的訊息判斷為「一般訊息」；仍缺 專案項目... 國立清華大學「116學年度碩士班甄試」... <fo...。` | Remove visible tags in case summary; no business field changes | Medium-high | Required | Yes, if full row backup exists |

### `#CB-006962`

Decision status: pending human confirmation. Default recommendation is no automatic repair.

Risk: high. Existing DB data lacks original Gmail MIME, `raw_payload.originalBody`, `raw_payload.normalizedText`, and `raw_payload.readableContent`. Tag stripping leaves CSS/template text, so an automatic cleanup would not produce reliable readable content.

Dependencies:

| Dependency | Status |
| --- | --- |
| Confirm whether display cleanup is desired despite high risk | Pending |
| Review original mailbox content manually if possible | Pending |
| Confirm this already-excluded case should remain excluded | Pending |

Approved field whitelist for this case:

| Table | Record ID | Field | Allowed? |
| --- | --- | --- | --- |
| `messages` | `msg-68f4efe7-5925-4c57-8d2f-02abdd5f0148` | `text` | Not recommended; requires explicit approval |
| `ai_extractions` | `extract-075a6d2c-f569-4b62-9aee-1a5cecedac46` | `summary` | Not recommended; requires explicit approval |
| `cases` | `case-3fa394e4-55cf-496c-b9b0-28fc3604d539` | `summary` | Not recommended; requires explicit approval |

Field-level preview:

| Table | Record ID | Field | Before preview | After preview | Reason | Risk | Human confirmation | Safe rollback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `messages` | `msg-68f4efe7-5925-4c57-8d2f-02abdd5f0148` | `text` | `Subject: 【AI 轉型趨勢】... <!doctype html> <html><head><meta charset="utf-8">...` | `Subject: 【AI 轉型趨勢】... .action{width: 700px; margin:0 auto;}...` | Remove tags only; result still contains CSS/template text | High | Required, explicit | Yes, if full before value is backed up |
| `ai_extractions` | `extract-075a6d2c-f569-4b62-9aee-1a5cecedac46` | `summary` | `天下學習 傳來「Subject: 【AI 轉型趨勢】... <!doctype html> <html><head>...` | `天下學習 傳來「Subject: 【AI 轉型趨勢】... .action{width: 700px; margin:0 auto;}...` | Remove tags only; does not reconstruct readable summary | High | Required, explicit | Yes, but rollback restores polluted summary |
| `cases` | `case-3fa394e4-55cf-496c-b9b0-28fc3604d539` | `summary` | `天下學習 傳來「Subject: 【AI 轉型趨勢】... <!doctype html> <html><head>...` | `天下學習 傳來「Subject: 【AI 轉型趨勢】... .action{width: 700px; margin:0 auto;}...` | Remove tags only; does not reconstruct readable case summary | High | Required, explicit | Yes, if full row backup exists |

## Historical Non-Case Review Manifest

### Already Excluded, No Action Recommended

These cases match current P4 non-case rules and are already excluded. No further repair is approved by this manifest.

| Case | Current P4 bucket | Current status | Existing state | Recommendation |
| --- | --- | --- | --- | --- |
| `#CB-006149` | newsletter | `潛在詢問` | Excluded | No action |
| `#CB-006437` | newsletter | `待修改` | Excluded | No action |
| `#CB-006735` | newsletter | `潛在詢問` | Excluded | No action |
| `#CB-006962` | newsletter | `潛在詢問` | Excluded | No exclusion action; optional manual display cleanup only |
| `#CB-007244` | newsletter | `潛在詢問` | Excluded | No action |
| `#CB-007593` | calendar_invite | `待修改` | Excluded | No action |
| `#CB-007826` | calendar_invite | `潛在詢問` | Excluded | No action |
| `#CB-008059` | verification_code | `潛在詢問` | Excluded | No action |
| `#CB-008296` | announcement | `潛在詢問` | Excluded | No action |
| `#CB-008551` | announcement | `潛在詢問` | Excluded | No action |
| `#CB-773223` | verification_code | `潛在詢問` | Excluded | No action |

### Active, Awaiting Human Confirmation

These cases match current P4 non-case rules but are still active. This manifest does not approve changing exclusion state.

| Case | Current P4 bucket | Current status | Evidence | Recommendation |
| --- | --- | --- | --- | --- |
| `#CB-907527` | announcement | `潛在詢問` | School admission/recommendation completion notice | Human confirm before exclude/archive; display cleanup may be approved separately |
| `#CB-909255` | announcement | `需求確認中` | School admission/recommendation completion notice | Human confirm before exclude/archive; display cleanup may be approved separately |

### Evidence Insufficient, Do Not Modify Automatically

| Case | Reason |
| --- | --- |
| `#CB-006962` | Already excluded, but readable content cannot be reliably reconstructed from current DB values |
| `#CB-907527` | Active status and missing original MIME require human confirmation before exclusion or summary cleanup |
| `#CB-909255` | Active `需求確認中` status requires human confirmation before exclusion or summary cleanup |

## Before-Value Guard Design

P6-B2-C2 must construct updates with exact full before values from a fresh dry-run immediately before applying.

Example shape for message text repair:

```sql
UPDATE messages
SET text = $after_text
WHERE id = $message_id
  AND text = $expected_before_text;
```

Example shape for case summary repair:

```sql
UPDATE cases
SET summary = $after_summary
WHERE id = $case_id
  AND summary = $expected_before_summary;
```

Example shape for extraction summary repair:

```sql
UPDATE ai_extractions
SET summary = $after_summary
WHERE id = $extraction_id
  AND summary = $expected_before_summary;
```

Batch safety requirements:

| Requirement | Action |
| --- | --- |
| Expected row count | Each field update must affect exactly 1 row |
| Mismatch handling | If any update affects 0 rows, rollback transaction and re-run read-only preview |
| Unexpected row count | If any update affects more than 1 row, rollback immediately and investigate |
| Transaction | Apply approved records in one transaction per approved case |
| Logging | Log record IDs and field names only; do not log full sensitive message bodies in terminal output |

## Backup Plan

Before any approved P6-B2-C2 update, create scoped backup tables using exact IDs from the approved manifest.

```sql
CREATE TABLE repair_backup_p6b2_c2_messages AS
SELECT * FROM messages
WHERE id IN (
  'msg-0b68bb60-1714-40fd-b38e-ff73e6a27dc0',
  'msg-ad3ebc6c-6029-43eb-b675-89d76479592d',
  'msg-ff32c80b-4fe4-4eb6-9a6c-5234569e5217',
  'msg-68f4efe7-5925-4c57-8d2f-02abdd5f0148'
);

CREATE TABLE repair_backup_p6b2_c2_cases AS
SELECT * FROM cases
WHERE id IN (
  'case-44a8cb9a-0ce3-417a-99a4-d905299235e5',
  'case-b15a3146-bae0-44dd-b85b-94fde9ec09d1',
  'case-3fa394e4-55cf-496c-b9b0-28fc3604d539'
);

CREATE TABLE repair_backup_p6b2_c2_ai_extractions AS
SELECT * FROM ai_extractions
WHERE id IN (
  'extract-6e547128-a4f5-4877-9beb-81253edd7466',
  'extract-748649de-cfcd-43fb-bee9-393c8364d877',
  'extract-d5cd3fdb-e4d9-4136-8743-3b9e625adacf',
  'extract-075a6d2c-f569-4b62-9aee-1a5cecedac46'
);
```

Backup safety notes:

| Item | Requirement |
| --- | --- |
| Backup table creation | Must happen in the same database before writes |
| Backup table scope | Exact IDs only; no case-code broad backup as substitute for update guards |
| Backup retention | Keep until UI and DB verification pass |
| Existing backup table collision | If backup table already exists, stop and choose a timestamped name |

## Rollback Design

Rollback must restore only whitelisted fields for approved IDs. It must not delete repair backup tables until verification passes.

```sql
UPDATE messages m
SET text = b.text
FROM repair_backup_p6b2_c2_messages b
WHERE m.id = b.id
  AND m.id IN (...approved message ids...);

UPDATE cases c
SET summary = b.summary
FROM repair_backup_p6b2_c2_cases b
WHERE c.id = b.id
  AND c.id IN (...approved case ids...);

UPDATE ai_extractions a
SET summary = b.summary
FROM repair_backup_p6b2_c2_ai_extractions b
WHERE a.id = b.id
  AND a.id IN (...approved extraction ids...);
```

Rollback verification:

| Check | Expected |
| --- | --- |
| Restored row count | Equals approved row count per table |
| Business fields | Unchanged from backup |
| Case/message/extraction counts | Unchanged |
| Gmail IDs and thread IDs | Unchanged |

## Execution Order

No execution is approved yet. If approved later, use this order.

1. Re-run read-only preview immediately before repair.
2. Confirm exact before values still match this manifest's target records.
3. Create scoped backup tables for approved IDs only.
4. Repair one approved case per transaction.
5. For each transaction, update only approved fields with before-value guards.
6. Verify row counts after each transaction.
7. Run read-only verification queries for HTML tags and unchanged business fields.
8. Perform UI review for Messages and Kanban displays.
9. Keep backup tables until human reviewer signs off.

## Post-Repair Verification

| Verification | Expected result |
| --- | --- |
| HTML fragments in approved `messages.text` | Removed where repair was approved |
| HTML fragments in approved `ai_extractions.summary` | Removed where repair was approved, except unrecoverable truncated text may remain as plain text if explicitly approved |
| HTML fragments in approved `cases.summary` | Removed where repair was approved, except unrecoverable truncated text may remain as plain text if explicitly approved |
| `cases.project_item` | No change |
| `cases.quote_amount` | No change |
| Typed deadlines | No change |
| `cases.status` | No change unless separate exclusion/archive approval exists |
| `messages.raw_payload` | No change in HTML display cleanup step |
| `ai_extractions` row count | No change |
| Gmail skipped records | No change |
| OAuth connection row | No change |

## Explicit Non-Approvals

This manifest does not approve:

| Item | Reason |
| --- | --- |
| Excluding `#CB-907527` or `#CB-909255` | Requires separate human decision |
| Repairing `#CB-006962` automatically | High risk and missing original readable content |
| Deleting duplicate/historical `ai_extractions` | Historical versions must be preserved |
| Re-running extraction/classification over historical Gmail | Out of scope and could change business state |
| Updating Gmail OAuth tokens | Out of scope for historical content repair |
| Running Gmail poll/sync | Out of scope for repair approval |
| Sender exclusion rule changes | Out of scope and could affect future Gmail imports |
