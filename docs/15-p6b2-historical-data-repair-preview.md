# P6-B2 Historical Data Repair Preview

Date: 2026-10-13

Scope: read-only historical Gmail data audit and repair preview. No Gmail poll/sync was executed by this audit, no OAuth credential was changed, and no Case, Message, Extraction, skipped record, or exclusion state was modified.

## Summary

| Area | Impact |
| --- | ---: |
| Gmail messages in database | 23 |
| Gmail case-linked messages | 22 |
| Gmail cases | 21 |
| Gmail skipped records | 5 |
| HTML-polluted Gmail cases | 3 |
| HTML-polluted `messages.text` rows | 5 |
| HTML-polluted `ai_extractions.summary` rows | 4 |
| HTML-polluted `cases.summary` rows | 4 |
| Historical Gmail cases matching current non-case P4 rules | 13 |
| Already excluded among those cases | 11 |
| Still active among those cases | 2 |
| Gmail messages with multiple extraction versions | 10 |
| Duplicate Gmail message ids | 0 |
| Gmail threads linked to multiple cases | 0 |
| Gmail cases spanning multiple threads | 0 |

## Existing Dry-Run Script Review

Reviewed `apps/api/src/scripts/p6aHtmlContentRepairDryRun.ts`.

Current behavior:

| Item | Finding |
| --- | --- |
| Target coverage | Only `#CB-909255` and `#CB-907527`; missing `#CB-006962` |
| Output | Writes `p6a-html-content-repair-dry-run-<timestamp>.json` |
| Data writes | Does not update DB |
| Normalization source | Uses existing polluted `messages.text`, `cases.summary`, and `ai_extractions.summary` as plain text input |
| Risk handling | Flags some human-review cases but does not distinguish missing original MIME/readableContent |

Recommendation:

| Change | Reason |
| --- | --- |
| Add `#CB-006962` to target list | It is the third confirmed HTML-polluted Gmail case |
| Include `raw_payload.originalBody`, `normalizedText`, `readableContent` presence flags | Prevent false confidence when original Gmail MIME is not available |
| Include extraction version ordering | Avoid duplicate extraction rows inflating previews |
| Keep dry-run-only by default | Required before any historical repair |

## HTML Repair Preview

The following preview uses only existing DB values. It does not fabricate missing Gmail MIME, `originalBody`, or `readableContent`.

### Case `#CB-006962`

| Field | Value |
| --- | --- |
| Case ID | `case-3fa394e4-55cf-496c-b9b0-28fc3604d539` |
| Message ID | `msg-68f4efe7-5925-4c57-8d2f-02abdd5f0148` |
| Extraction ID | `extract-075a6d2c-f569-4b62-9aee-1a5cecedac46` |
| Current status | `潛在詢問` |
| Current exclusion state | Case and message already excluded |
| Original body available | No |
| Normalized text available | No |
| Readable content available | No |
| Repair risk | High |
| Human confirmation | Required |

Before preview:

```text
Subject: 【AI 轉型趨勢】為什麼 AI 投資看不到回報？勤業眾信頂尖 AI 顧問親自解答 <!doctype html> <html><head><meta charset="utf-8"><meta name="viewport" ...
```

Expected after HTML tag stripping preview:

```text
Subject: 【AI 轉型趨勢】為什麼 AI 投資看不到回報？勤業眾信頂尖 AI 顧問親自解答 【AI 轉型趨勢】為什麼 AI 投資看不到回報？勤業眾信頂尖 AI 顧問親自解答 .action{width: 700px; margin:0 auto;}...
```

Diff assessment:

| Aspect | Finding |
| --- | --- |
| Visible tags | Can remove obvious HTML tags |
| CSS/template content | Still remains after simple normalization |
| Paragraph/list structure | Not reliably recoverable from current DB row |
| Business fields | Must not update quote amount, deadlines, project item, or status |
| Manual edits | Case updated after message creation; no review history rows found, but human edits cannot be ruled out |
| Suggested operation | Do not auto-repair content. Keep excluded. If repaired, perform manual copy-edit from Gmail UI or original mailbox, then update only text/summary fields after approval |

### Case `#CB-907527`

| Field | First row | Second row |
| --- | --- | --- |
| Case ID | `case-44a8cb9a-0ce3-417a-99a4-d905299235e5` | `case-44a8cb9a-0ce3-417a-99a4-d905299235e5` |
| Message ID | `msg-0b68bb60-1714-40fd-b38e-ff73e6a27dc0` | `msg-ad3ebc6c-6029-43eb-b675-89d76479592d` |
| Extraction ID | `extract-6e547128-a4f5-4877-9beb-81253edd7466` | `extract-748649de-cfcd-43fb-bee9-393c8364d877` |
| Current status | `潛在詢問` | `潛在詢問` |
| Current exclusion state | Active | Active |
| Original body available | No | No |
| Normalized text available | No | No |
| Readable content available | No | No |
| Repair risk | Medium | Medium |
| Human confirmation | Required | Required |

Before preview:

```text
Subject: 國立清華大學「116學年度碩士班甄試」－推薦完成通知函 <pre> <br> 親愛的申請者： <br> <br> 您好 !! 您申請本校(國立清華大學)「<font color=red>116學年度碩士班甄試入學申請</font>」...
```

Expected after HTML tag stripping preview:

```text
Subject: 國立清華大學「116學年度碩士班甄試」－推薦完成通知函 親愛的申請者： 您好 !! 您申請本校(國立清華大學)「116學年度碩士班甄試入學申請」的推薦資料，推薦人 [masked teacher title] 已經填寫完畢並送出。 請您確認您指定的推薦人皆已完成線上推薦作業後，繼續後續的申請步驟 !! ... 國立清華大學 招生策略中心 敬上
```

Summary before preview:

```text
<b><br> 的訊息判斷為「一般訊息」；仍缺 專案項目、預算/報價金額、預期到期時間；主要內容：國立清華大學「116學年度碩士班甄試」－推薦完成通知函 <pre> <br> 親愛的申請者： ... Thread context: 已沿用同一 Gmail thread 的既有案件資料。
```

Summary after preview:

```text
的訊息判斷為「一般訊息」；仍缺 專案項目、預算/報價金額、預期到期時間；主要內容：國立清華大學「116學年度碩士班甄試」－推薦完成通知函 親愛的申請者： 您好 !! 您申請本校(國立清華大學)「<fo...。 Thread context: 已沿用同一 Gmail thread 的既有案件資料。
```

Diff assessment:

| Aspect | Finding |
| --- | --- |
| Visible tags | Message body can be cleaned reliably enough for display |
| Truncated summary | Existing `<fo...` fragment cannot be restored reliably |
| Thread context | Same Case has two messages in one thread; no cross-case thread anomaly |
| Business fields | Current P4 would classify as `announcement`; do not overwrite project fields automatically |
| Manual edits | Case updated after latest message creation; no review history rows found, but status is active and must be confirmed manually |
| Suggested operation | Human should approve either exclusion/archival first, then optionally repair display-only text and summaries |

### Case `#CB-909255`

| Field | Value |
| --- | --- |
| Case ID | `case-b15a3146-bae0-44dd-b85b-94fde9ec09d1` |
| Message ID | `msg-ff32c80b-4fe4-4eb6-9a6c-5234569e5217` |
| Extraction ID | `extract-d5cd3fdb-e4d9-4136-8743-3b9e625adacf` |
| Current status | `需求確認中` |
| Current exclusion state | Active |
| Original body available | No |
| Normalized text available | No |
| Readable content available | No |
| Repair risk | Medium |
| Human confirmation | Required |

Before preview:

```text
Subject: 國立清華大學「116學年度碩士班甄試」－推薦完成通知函 <pre> <br> 親愛的申請者： <br> <br> 您好 !! 您申請本校(國立清華大學)「<font color=red>116學年度碩士班甄試入學申請</font>」...
```

Expected after HTML tag stripping preview:

```text
Subject: 國立清華大學「116學年度碩士班甄試」－推薦完成通知函 親愛的申請者： 您好 !! 您申請本校(國立清華大學)「116學年度碩士班甄試入學申請」的推薦資料，推薦人 [masked teacher title] 已經填寫完畢並送出。 請您確認您指定的推薦人皆已完成線上推薦作業後，繼續後續的申請步驟 !! ... 國立清華大學 招生策略中心 敬上
```

Summary before preview:

```text
<b><br> 的訊息判斷為「一般訊息」；仍缺 專案項目、預算/報價金額、預期到期時間；主要內容：國立清華大學「116學年度碩士班甄試」－推薦完成通知函 <pre> <br> 親愛的申請者： ...
```

Summary after preview:

```text
的訊息判斷為「一般訊息」；仍缺 專案項目、預算/報價金額、預期到期時間；主要內容：國立清華大學「116學年度碩士班甄試」－推薦完成通知函 親愛的申請者： 您好 !! 您申請本校(國立清華大學)「<fo...。
```

Diff assessment:

| Aspect | Finding |
| --- | --- |
| Visible tags | Message body can be cleaned reliably enough for display |
| Truncated summary | Existing `<fo...` fragment cannot be restored reliably |
| Classification | Current P4 would classify this as `announcement` |
| Business fields | Do not update status/project/quote/deadlines automatically |
| Manual edits | Case updated after message creation; no review history rows found, but current status `需求確認中` requires explicit human confirmation |
| Suggested operation | Confirm non-case classification and desired exclusion/archival before any content cleanup |

## Historical Non-Case Review

Current P4/Gmail triage rules would exclude 13 historical Gmail cases. 11 are already excluded, while 2 remain active.

| Case | Current status | Excluded | Current P4 bucket | Evidence | Recommended action |
| --- | --- | --- | --- | --- | --- |
| `#CB-907527` | `潛在詢問` | No | announcement | School admission/recommendation completion notice | Human confirm then exclude/archive; optionally repair HTML display text after approval |
| `#CB-909255` | `需求確認中` | No | announcement | School admission/recommendation completion notice | Human confirm status ownership before exclusion/archive; optionally repair HTML display text after approval |
| `#CB-006149` | `潛在詢問` | Yes | newsletter | KOL/business opportunity newsletter style | No action unless user wants display cleanup |
| `#CB-006437` | `待修改` | Yes | newsletter | AI contest/newsletter, year parsed as amount | No action; keep excluded |
| `#CB-006735` | `潛在詢問` | Yes | newsletter | Product waitlist/invite newsletter | No action; keep excluded |
| `#CB-006962` | `潛在詢問` | Yes | newsletter | AI transformation newsletter with full HTML template pollution | Keep excluded; manual-only content repair if desired |
| `#CB-007244` | `潛在詢問` | Yes | newsletter | Contest/submission announcement | No action; keep excluded |
| `#CB-007593` | `待修改` | Yes | calendar_invite | Calendar/interview invitation | No action; keep excluded |
| `#CB-007826` | `潛在詢問` | Yes | calendar_invite | Calendar/interview invitation | No action; keep excluded |
| `#CB-008059` | `潛在詢問` | Yes | verification_code | Verification code email | No action; keep excluded |
| `#CB-008296` | `潛在詢問` | Yes | announcement | Contest/award announcement | No action; keep excluded |
| `#CB-008551` | `潛在詢問` | Yes | announcement | Competition finalist notification | No action; keep excluded |
| `#CB-773223` | `潛在詢問` | Yes | verification_code | 2FA/security notification | No action; keep excluded |

Notes:

| Finding | Interpretation |
| --- | --- |
| Exclusion source is `legacy/null` for excluded cases | These exclusions predate the `exclusion_source` migration or were applied before source attribution |
| `#CB-907527` and `#CB-909255` are active | They are the only current-rule non-case cases still visible as active cases |
| No active Gmail sender exclusion rules | No sender-level rule is currently causing these states |

## Extraction Audit Query Fix

10 Gmail messages have multiple `ai_extractions` rows. Their `created_at` values are distinct, so they look like historical reanalysis/version rows rather than accidental identical duplicates.

Use this stable latest-extraction query shape for audits:

```sql
WITH latest_extractions AS (
  SELECT DISTINCT ON (message_id) *
  FROM ai_extractions
  ORDER BY message_id, created_at DESC, id DESC
)
SELECT ...
FROM messages m
JOIN cases c ON c.id = m.case_id
JOIN latest_extractions e ON e.message_id = m.id
WHERE m.platform = 'Gmail';
```

Reasoning:

| Sort key | Purpose |
| --- | --- |
| `message_id` | Required by `DISTINCT ON` |
| `created_at DESC` | Selects newest extraction version |
| `id DESC` | Stable deterministic tie-breaker if timestamps match |

Latest-extraction mismatch statistics:

| Field | Mismatch count |
| --- | ---: |
| projectItem | 12/22 |
| quoteAmount | 0/22 |
| expectedDeadline | 0/22 |
| submissionDeadline | 0/22 |
| publishDeadline | 0/22 |
| nextAction | 0/22 |
| missingFields | 4/22 |

Mismatch categories:

| Category | Rows | Interpretation |
| --- | ---: | --- |
| 歷史版本差異/已排除資料 | 8 | Already excluded non-case/history rows; not model errors requiring repair |
| 證據不足 | 4 | Active or non-excluded rows where extraction has null/default business fields; require human review |
| 可能的擷取錯誤 | 1 | `#CB-798526` missingFields differs while business fields otherwise align |
| 合法 Thread Merge | 0 | No latest Gmail extraction row currently has inherited/changed/conflict metadata |
| 人工修改 | 0 confirmed | No `ai_review_history` evidence in target set; `cases.updated_at > messages.created_at` means manual edits cannot be ruled out |

Important caveat:

Do not treat every latest Extraction vs Case mismatch as a model error. Case fields may reflect historical UI edits, exclusion handling, older pipeline behavior, or thread-level decisions not represented in the latest extraction row.

## Thread Metadata Audit

Current mapping status:

| Check | Count |
| --- | ---: |
| Gmail messages | 23 |
| `messages.thread_id` present | 23 |
| `raw_payload.threadId` present | 6 |
| `raw_payload.threadId` missing | 17 |
| `raw_payload.threadId` matches `messages.thread_id` where present | 6 |
| Duplicate Gmail message ids | 0 |
| Gmail threads linked to multiple cases | 0 |
| Gmail cases spanning multiple threads | 0 |

Why only 6/23 rows have `raw_payload.threadId`:

| Evidence | Interpretation |
| --- | --- |
| 21/23 Gmail rows were created before the recent Gmail normalization work | Most are legacy imports from older raw payload shape |
| Only 2/23 rows have `bodySource` and body debug metadata | Newer import code stores richer Gmail metadata; older imports did not |
| `messages.thread_id` exists for all 23 rows | Thread relationship is preserved in normalized column even when raw payload lacks duplicate metadata |

Safe backfill assessment:

| Candidate | Safety |
| --- | --- |
| Copy `messages.thread_id` into `raw_payload.threadId` for rows missing it | Technically safe if done as metadata-only repair after backup, because `messages.thread_id` is already the authoritative value used for relationships |
| Backfill Gmail original MIME/bodySource/originalBody/readableContent | Not safe from current DB alone; data is missing and must not be fabricated |

## OAuth Metadata Audit

Observed connection metadata:

| Field | Value |
| --- | --- |
| Account | `t***@ntut.org.tw` |
| Access token present | Yes |
| Refresh token present | Yes |
| Token type | Bearer |
| Stored access token expiry | `2026-08-16 04:25:07.15+00` |
| Audit time | `2026-10-13 15:06:52.933767+00` |
| Token expiry is older than audit time | Yes |
| `last_synced_at` | `2026-10-13 15:06:02.685846+00` |
| `updated_at` | `2026-10-13 15:06:02.685846+00` |
| `updated_at = last_synced_at` | Yes |

Code path review:

| File | Finding |
| --- | --- |
| `apps/api/src/services/gmailService.ts` | OAuth callback persists `access_token`, `refresh_token`, `scope`, `token_type`, and `expiry_date` only when handling the auth code |
| `apps/api/src/services/gmailService.ts` | Gmail client sets stored credentials before API calls, allowing Google client library to refresh in memory |
| `apps/api/src/repositories/platformConnectionsRepository.ts` | `markPlatformSynced` updates `last_synced_at` and `updated_at`, but not token metadata |
| `apps/api/src/repositories/platformConnectionsRepository.ts` | No repository function currently persists refreshed token expiry after automatic refresh |

Interpretation:

The stored access token expiry can be stale while Gmail still works via refresh token. This is not necessarily a broken Gmail connection, but it makes connection diagnostics misleading. A future hardening task should persist refreshed token metadata when the Google auth client emits refreshed credentials.

Audit note:

During this audit, `last_synced_at` changed compared with the earlier P6-B2-A observation. This audit did not run poll/sync. The likely cause is an existing auto-polling process or another concurrent process.

## Repair Proposal

### Safe To Automate After Approval

| Item | Scope | Preconditions |
| --- | --- | --- |
| Latest-extraction audit query fix | Reporting/query code only | No DB mutation; use stable `created_at DESC, id DESC` ordering |
| `raw_payload.threadId` metadata backfill | 17 Gmail messages | Full backup first; update only rows where `raw_payload` lacks `threadId`; use `messages.thread_id`; no body/content changes |
| OAuth metadata hardening | Future code change | Persist refreshed token metadata from Google auth client; never log tokens |

### Must Be Human Confirmed

| Item | Reason |
| --- | --- |
| Excluding/archiving `#CB-907527` | Active case and current status must be confirmed by user |
| Excluding/archiving `#CB-909255` | Active case with `需求確認中` status must be confirmed by user |
| Repairing `#CB-006962` content | Original MIME/readableContent missing; normalized preview still contains CSS/template text |
| Repairing truncated summaries with `<fo...` | Lost text cannot be reliably reconstructed from current DB values |
| Changing quote/deadline/project fields in historical non-case cases | Could overwrite historical/manual state; out of scope for display repair |

## Recommended Repair Order

1. Confirm with user whether `#CB-907527` and `#CB-909255` should be excluded/archived as school admission announcements.
2. Update dry-run script to include `#CB-006962`, latest extraction selection, metadata presence flags, and risk labels.
3. Run dry-run report only and review generated before/after output manually.
4. If approved, apply display-only HTML cleanup for low/medium risk rows first: `#CB-907527` and `#CB-909255` message text plus summaries.
5. Treat `#CB-006962` as manual-only cleanup unless original Gmail content can be reviewed in mailbox.
6. Separately implement audit query hardening so future reports use latest extraction only.
7. Separately implement optional thread metadata backfill after backup.
8. Separately implement OAuth refresh metadata persistence in code.

## Backup, Rollback, And Verification Plan

Backup before any approved DB repair:

```sql
CREATE TABLE repair_backup_p6b2_messages AS
SELECT * FROM messages
WHERE id IN (...approved message ids...);

CREATE TABLE repair_backup_p6b2_cases AS
SELECT * FROM cases
WHERE id IN (...approved case ids...);

CREATE TABLE repair_backup_p6b2_ai_extractions AS
SELECT * FROM ai_extractions
WHERE id IN (...approved extraction ids...);
```

Rollback shape:

```sql
UPDATE messages m
SET text = b.text,
    raw_payload = b.raw_payload,
    excluded_at = b.excluded_at,
    excluded_reason = b.excluded_reason,
    exclusion_source = b.exclusion_source
FROM repair_backup_p6b2_messages b
WHERE m.id = b.id;

UPDATE cases c
SET summary = b.summary,
    status = b.status,
    project_item = b.project_item,
    quote_amount = b.quote_amount,
    expected_deadline = b.expected_deadline,
    submission_deadline = b.submission_deadline,
    publish_deadline = b.publish_deadline,
    next_action = b.next_action,
    missing_fields = b.missing_fields,
    excluded_at = b.excluded_at,
    excluded_reason = b.excluded_reason,
    exclusion_source = b.exclusion_source
FROM repair_backup_p6b2_cases b
WHERE c.id = b.id;

UPDATE ai_extractions a
SET summary = b.summary,
    project_item = b.project_item,
    quote_amount = b.quote_amount,
    expected_deadline = b.expected_deadline,
    submission_deadline = b.submission_deadline,
    publish_deadline = b.publish_deadline,
    next_action = b.next_action,
    missing_fields = b.missing_fields
FROM repair_backup_p6b2_ai_extractions b
WHERE a.id = b.id;
```

Verification after any approved repair:

| Check | Expected |
| --- | --- |
| HTML tag count on approved rows | 0 for visible tags intentionally removed |
| `raw_payload.gmailMessageId` | Unchanged |
| `messages.thread_id` | Unchanged |
| Case count and message count | Unchanged |
| `ai_extractions` row count | Unchanged unless explicitly approved otherwise |
| Quote/deadline/project/status fields | Unchanged for display-only cleanup |
| UI smoke check | Kanban and Messages render without visible HTML fragments |

## Open Questions

| Question | Owner |
| --- | --- |
| Should `#CB-907527` and `#CB-909255` be excluded/archived as non-case school announcements? | Human reviewer |
| Should `#CB-006962` be manually cleaned despite missing original MIME/readableContent? | Human reviewer |
| Should legacy excluded cases receive `exclusion_source = 'legacy_manual'` metadata? | Human reviewer |
| Should OAuth refresh metadata persistence be implemented before further Gmail acceptance testing? | Engineering decision |
