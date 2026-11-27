# T22 Core Browser Acceptance

Run timestamp: 2026-11-27T16:50:48.045Z

## Results

| Flow | Result |
|---|---|
| 1 Case Detail deliverables validation, save, reload | **PASS** |
| 2 Browser reanalysis protects confirmed deliverables | **PASS** |
| 3 Business and nonbusiness message switching | **PASS** |
| 4 Kanban status persists through reload | **PASS** |

Existing docs/27 linking browser acceptance was inspected and not rerun; T22 does not claim its linking flows.

## Evidence

- Deliverables: malformed JSON and invalid normalized entries showed the existing validation message and left the database row unchanged. A valid two-item JSON array was saved with `deliverables_source=user_confirmed`; the saved value remained after closing and reopening Case Detail.
- Case Detail AI protection: the browser clicked `用新版 AI 流程重新分析`; the confirmed deliverables array and `user_confirmed` provenance were unchanged after reanalysis.
- Messages: switching between the synthetic business message and the synthetic nonbusiness message showed `已建案` versus `待處理`; the nonbusiness selection had no Case analysis summary and did not display the business Customer context. Switching back restored the business message.
- Kanban: the browser changed the Case status to `進行中`; the database row and reopened Case Detail displayed the same status.
- Existing Review evidence was cross-checked in `docs/27-linking-browser-acceptance.md`; apply, keep, edited, stale 409 and audit flows were not rerun in this T22 pass.

The screenshots use the browser's available default font; CJK glyph rendering may vary in this WSL environment. The functional assertions, not text rasterization, are the acceptance gate.

Screenshots: docs/acceptance/t22-core/01-case-detail-deliverables.png, docs/acceptance/t22-core/02-reanalysis-protection.png, docs/acceptance/t22-core/03-message-switching.png, docs/acceptance/t22-core/04-kanban-status.png

Cleanup: Browser, API and Vite stopped; owned database dropped and absence verified.

Pre-existing worktree content unchanged.

Rerun: node --import ./tests/browser/linking-guard.mjs tests/browser/t22-core-acceptance.mjs
