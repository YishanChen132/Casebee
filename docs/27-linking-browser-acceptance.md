# Linking Browser Acceptance

Run timestamp: 2026-11-27T15:57:13.007Z

## Execution

Actual Playwright Chromium, real API and Vite frontend on random loopback ports. Synthetic fixtures only. New isolated database: `casebee_link_test_browser_65f0721301aa431a9d634d5fa28b138a`. Before writes: local Unix Docker daemon, postgres:16-alpine host port 5432 matched SQL container address; current_database asserted. Existing maintenance configuration extracted in memory, never imported, printed or persisted. No real .env read.

Migrations 001-007 plus existing 008 only for the current UI's automatic verification GET schema. No business verification requested. No backend suites, typecheck, build, installs or live integrations run.

Explicit child environments, dotenv disabled, rule AI, unconfigured registry, blank credentials, Gmail/LINE schedulers disabled, forced loopback listeners, nonlocal sockets/fetch blocked. Vite configFile:false/envFile:false. Browser HTTP/WebSocket traffic permits only the two owned origins. No traces/video/HTML/HAR/network archives. Password inputs masked; child logs redacted before error output.

Supplemental deterministic pending reviews for quote/scalar edits are SQL fixtures tied to the browser-created link and real proposal extraction. Source Message contents are never rewritten to obtain another suggestion. Stale edit tests stage concurrent baseline/version changes only in this owned DB; all tested decisions, including recovery, submit through the actual UI. The original stale apply test still exercises real UI proposal/rebase.

## Results

| User Flow | Result |
|---|---|
| 1 Customer identity create and undo across LINE/Gmail | **PASS** |
| 2 Message attach preserves original case and customer | **PASS** |
| 3 Linked Review apply, keep, and real edited decisions on desktop/mobile | **PASS** |
| 4 Stale linked Review real 409, visible reason, reload and recover | **PASS** |
| 5 Fast Customer and Case switching rejects controlled delayed old responses | **PASS** |
| 6 Messages Customers Case Detail Kanban navigation and operations, desktop/mobile | **PASS** |

All six actual user flows passed, including real linked-review edited decisions, not a manual Case Detail proxy.

## Edited Decisions

Desktop quote and mobile structured deliverables edits were verified through the linked-review editor with persisted status=edited, exactly one action=edit operator audit each, and correct previous/suggested/final values. Invalid input/cancel made no resolve request or DB mutation; double-submit produced one request and one history row. Other confirmed fields and canonical Customer/Message/platform/ownership records were preserved.

## Observed Evidence

- Identity created LINE -> Gmail, then revoked; SQL confirmed original/target IDs, active=false and linked/unlinked audit history.
- Message attached to target BROWSER-2 while messages.case_id remained BROWSER-1 and both cases.customer_id values remained original.
- Actual linked Review UI: quote apply 10000 -> 30000, projectItem keep retained Target project, desktop quote edit saved 32000, mobile JSON deliverables edit saved the exact typed two-item array with deliverables_source=user_confirmed. Both edited reviews have status=edited and exactly one action=edit audit with actor/previous/suggested/final verified. Invalid negative/fractional/unsafe quotes and malformed/invalid deliverables caused no resolve request or DB mutation; cancel caused none; physical double-submit produced exactly one request/history. Other confirmed fields, the source case, complete Customer/Message/connection records and canonical ownership remained unchanged.
- Stale deadline click returned real HTTP 409 and visible reason: Case field changed since review was created; reload before deciding. Concurrent value 2027-03-01 survived rejection. Reload disabled stale apply; explicit re-proposal rebased it, then apply saved extracted suggestion 1/10.
- Edited scalar stale guards: after opening each real editor, synthetic second-actor SQL changed (a) the case baseline and (b) the link version. Both actual UI submissions returned real HTTP409 with the specific visible reason; complete Case/Review/history snapshots stayed unchanged on rejection, with zero edit audit rows for each rejected review. Reload plus explicit synthetic baseline/version rebase (baseline scenario), or reload alone (version scenario), enabled real UI recovery; each final edited decision has exactly one correct operator audit. The preceding apply-stale scenario still uses the real UI propose/rebase path.
- Editing reset on token change, explicit context reload and Case selection change without resolve requests/writes. A successful edit response was held while switching to the source Case; releasing it did not render target notice/context/form/data into the source, while the authorized target edit had one correct audit. Existing delayed Customer/Case details and linking-context tests also passed: stale responses did not replace the active header/body/quote or restore a token/context/status.
- Navigated Kanban -> Case Detail -> Customer -> Messages; browser actions persisted target status=進行中 and reply_status=replied. Mobile Customer -> Case Detail navigation succeeded.

## Layout Regression

Main owns the scoped linking-panel/editor app changes; this runner does not edit production files. Historical pre-fix mobile modal body measured clientWidth=368, scrollWidth=1407. Actual current measurements follow as clientWidth/scrollWidth in CSS pixels.

| State | Viewport Width | Modal Body | Link Panel | Controls Checked | Review/History JSON Blocks |
|---|---|---|---|---|---|
| Desktop Customer source selected, long options | 1440 | 918/918 | 437/437 | 5 | 0/0 |
| Desktop Customer identity active and history | 1440 | 918/918 | 437/437 | 6 | 0/0 |
| Mobile Customer source selected, identity active and history | 390 | 368/368 | 338/338 | 6 | 0/0 |
| Desktop Customer identity revoked and history | 1440 | 918/918 | 437/437 | 6 | 0/0 |
| Desktop Case source selected, linked reviews and history | 1440 | 918/918 | 437/437 | 19 | 4/1 |
| Mobile Case source selected, linked reviews and history | 390 | 368/368 | 338/338 | 19 | 4/1 |
| Desktop linked quote edit form | 1440 | 918/918 | 437/437 | 19 | 5/1 |
| Desktop linked quote edited state | 1440 | 918/918 | 437/437 | 13 | 5/1 |
| Mobile structured deliverables edit form | 390 | 368/368 | 338/338 | 16 | 5/1 |
| Mobile structured deliverables edited state | 390 | 368/368 | 338/338 | 10 | 5/1 |
| Desktop Case rebase history JSON and remaining linked review | 1440 | 918/918 | 437/437 | 7 | 5/2 |
| Mobile Case rebase history JSON and remaining linked review | 390 | 368/368 | 338/338 | 7 | 5/2 |
| Mobile Customer long source selected, revoked identity and history | 390 | 368/368 | 338/338 | 6 | 0/0 |
| Mobile Case long source selected, reviews and history after navigation | 390 | 368/368 | 338/338 | 7 | 8/2 |

Assertions allow at most 1px rounding. Modal body, panel, cards, history articles and JSON pre scroll widths are checked. Each input/textarea/select/button, including disabled controls, is scrolled into view and must fit the panel/modal/browser viewport intersection in both axes. Native select popup rendering is not asserted.

All exercised layout and control-boundary assertions passed.

Existing Windows fonts are exposed through an owned temporary Fontconfig configuration deleted during cleanup. No font/system package installed. Screenshots preserve actual viewport and nested-scroll clipping.

## Screenshots

- [01-identity-created.png](acceptance/linking-browser/01-identity-created.png)
- [01-identity-created-mobile.png](acceptance/linking-browser/01-identity-created-mobile.png)
- [02-identity-undone.png](acceptance/linking-browser/02-identity-undone.png)
- [03-message-attached.png](acceptance/linking-browser/03-message-attached.png)
- [04-linked-reviews-desktop.png](acceptance/linking-browser/04-linked-reviews-desktop.png)
- [04-linked-reviews-mobile.png](acceptance/linking-browser/04-linked-reviews-mobile.png)
- [04-linked-review-apply-keep.png](acceptance/linking-browser/04-linked-review-apply-keep.png)
- [05-edit-quote-desktop-form.png](acceptance/linking-browser/05-edit-quote-desktop-form.png)
- [05-edit-quote-desktop-saved.png](acceptance/linking-browser/05-edit-quote-desktop-saved.png)
- [05-edit-deliverables-mobile-form.png](acceptance/linking-browser/05-edit-deliverables-mobile-form.png)
- [05-edit-deliverables-mobile-saved.png](acceptance/linking-browser/05-edit-deliverables-mobile-saved.png)
- [06-stale-409-visible.png](acceptance/linking-browser/06-stale-409-visible.png)
- [07-stale-recovered.png](acceptance/linking-browser/07-stale-recovered.png)
- [07-history-desktop.png](acceptance/linking-browser/07-history-desktop.png)
- [07-history-mobile.png](acceptance/linking-browser/07-history-mobile.png)
- [06-edit-baseline-409.png](acceptance/linking-browser/06-edit-baseline-409.png)
- [07-edit-baseline-recovered.png](acceptance/linking-browser/07-edit-baseline-recovered.png)
- [06-edit-link-version-409.png](acceptance/linking-browser/06-edit-link-version-409.png)
- [07-edit-link-version-recovered.png](acceptance/linking-browser/07-edit-link-version-recovered.png)
- [08-edit-response-after-selection-switch.png](acceptance/linking-browser/08-edit-response-after-selection-switch.png)
- [08-fast-customers-switch.png](acceptance/linking-browser/08-fast-customers-switch.png)
- [08-pending-link-context-customers.png](acceptance/linking-browser/08-pending-link-context-customers.png)
- [08-fast-cases-switch.png](acceptance/linking-browser/08-fast-cases-switch.png)
- [08-pending-link-context-cases.png](acceptance/linking-browser/08-pending-link-context-cases.png)
- [09-messages-desktop.png](acceptance/linking-browser/09-messages-desktop.png)
- [10-customer-mobile.png](acceptance/linking-browser/10-customer-mobile.png)
- [11-case-detail-mobile.png](acceptance/linking-browser/11-case-detail-mobile.png)

## Cleanup

Browser closed; owned API/Vite exited; owned database dropped and absence verified.

Pre-existing worktree content unchanged (status and SHA-256 compared). No commit/push/deploy/broad process kill or application DB access.

## Rerun

`node --import ./tests/browser/linking-guard.mjs tests/browser/linking-acceptance.mjs`

Equivalent root alias: `npm run test:browser:links`. This run used the direct Node command. Requires existing installed Chromium, local Docker PostgreSQL and existing maintenance configuration. The runner does not edit package files.
