# Real LINE Acceptance Preparation

## 1. Scope and Approval Gates

This is a preparation runbook, not an execution record or permission to execute. The final-review task authorizes isolated automated regression and commit, not the real-service actions described here. No live channel, token, service, acceptance database, migration, tunnel, webhook setting, message, or cleanup operation is authorized by this document's creation. Preserve existing features; no application code or real `.env` changes are proposed.

Read [22-line-mvp-integration.md](22-line-mvp-integration.md) for the implemented MVP, automated results, limitations, and pending live gates. Supporting references are [06-integration-line.md](06-integration-line.md), [20-p6d3-review-lifecycle.md](20-p6d3-review-lifecycle.md), and [21-p6d3-integration-baseline.md](21-p6d3-integration-baseline.md). Earlier automated PASS results are not real-channel or browser acceptance.

Record a named human approver, operator, scope, time window, stop condition, and evidence destination for each gate. Approval for one gate does not imply approval for another.

| Gate | Explicit approval required before action |
| --- | --- |
| A: Channel and participants | Creating or mutating a real dedicated Official Account/channel, assigning roles, adding friends, inviting the bot/users to test groups, or changing automatic replies |
| B: Credentials | Retrieving/provisioning the channel secret or issuing an optional access token; define secure delivery, lifetime, and revocation authority |
| C: Test database | Creating the named isolated database and applying migrations 001..006, including 005/006; verify it is not production before any write |
| D: Exposure | Starting a public tunnel, after bind/firewall/API-host isolation and the webhook-only proxy have been verified locally |
| E: Live intake | Setting the live webhook URL, pressing Verify, enabling Use webhook/redelivery, and sending each agreed test-message batch |
| F: Processing | Restarting the API with `LINE_WORKER_ENABLED=true` and performing scoped browser Review/manual-confirmation actions |
| G: Shutdown/cleanup | Authorized test-channel webhook disablement, agreed owned-process shutdown, any token revocation, and separately approved test-database cleanup |

If a gate is missing, stop at preparation and mark the corresponding result pending. Never substitute production, a shared Official Account, or a formal database to bypass a blocker.

## 2. Dedicated Channel and Roles

Use a dedicated **LINE Official Account with a Messaging API channel**. In the currently available LINE Official Account Manager flow, an authorized administrator creates/selects the dedicated account, enables Messaging API, selects the approved provider, and verifies the resulting channel in LINE Developers. Do not create a LINE Login channel for this purpose. This is inbound bot text acceptance, not access to a personal account's private chats or chat history. A consenting test user's one-to-one conversation with the Official Account is in scope; arbitrary person-to-person chats are not.

| Role | Responsibility |
| --- | --- |
| Official Account/provider administrator | Approve ownership and channel settings; manage roles, secret access, optional tokens, webhook controls, and final disablement |
| Developer/operator | Prepare isolated processes/database, verify proxy/network boundaries, record process ownership, and collect scoped technical evidence |
| Acceptance reviewer | Approve test expectations, inspect actual browser results and Review behavior, and sign off or record defects |
| Consenting test LINE users | Add only the dedicated account as a friend and send only agreed synthetic business/nonbusiness text |
| Test group owner | Create/approve isolated test groups, obtain participant consent, and invite the dedicated bot and test users |

Grant only the platform roles needed for each action; a test user does not need developer or administrator privileges. Prepare at least two consenting LINE test users: user A for business/group cases, and user B with an initially fresh one-to-one conversation for unknown-greeting/no-Case checks and same-group/different-sender checks. Confirm that bot group invitations/join settings permit the approved test groups before inviting it. Use two distinct test groups for the same-user isolation check. Do not invite the bot into unrelated groups or solicit unrelated participants.

Record availability of `user`, `group`, and `room` sources. Test `room` only if the current LINE client/platform can legitimately produce it. If unavailable, mark live room coverage unavailable with reason and retain signed automated room coverage; do not fabricate platform events and call them live evidence.

Automatic Official Account greeting/auto-reply behavior may confuse results. Only with administrator approval, disable the relevant automatic greeting/reply settings on this dedicated account/channel, recording their prior values. Do not change other accounts. CaseBee MVP does not send replies; a next-action suggestion is not an outbound LINE reply.

## 3. Credentials and Process Environment

Use session-scoped environment injection from a secret manager or an approved secure, non-echoing input mechanism. Do not place credential values inline in commands, shell history, repository files, this document, screenshots, chat, CaseBee UI, browser storage, application/database stores, or logs. Do not dump process environments. Restrict secret access to the operator session; prevent terminal recording/debug tracing from capturing values. A secret manager is the approved credential store, not an application setting or inbox field.

| Variable | Required preparation |
| --- | --- |
| `LINE_CHANNEL_ID` | Required stable Messaging API Channel ID; use the dedicated channel, not a user/group/room ID |
| `LINE_CHANNEL_SECRET` | Required channel secret, securely injected; missing configuration must not bypass signature validation |
| `LINE_CHANNEL_ACCESS_TOKEN` | Optional; leave explicitly empty unless approved for profile/display-name lookup; sender-ID fallback is acceptable |
| `DATABASE_URL` | Required secret connection string targeting only the approved named isolated database |
| `API_PORT` | `4400` |
| `FRONTEND_URL` | `http://localhost:5174` |
| `VITE_API_BASE_URL` | `http://localhost:4400`, a non-secret frontend setting; never put LINE/DB secrets in `VITE_*` |
| `GMAIL_AUTO_POLL_ENABLED` | `false` at every phase, including every restart |
| `LINE_WORKER_ENABLED` | Explicitly `false` initially; explicitly `true` only on an approved API restart |
| `BUSINESS_REGISTRY_PROVIDER` | `mock` throughout |
| `AI_PROVIDER` | `rule` throughout |

The existing `apps/api/src/config/env.ts` loads local/root `.env` with `override: false`. Main Gmail may already be configured there. Do not edit or source that real file, assume it is safe, or print its contents. Inject every test override before startup, including an explicitly empty optional token to prevent inheritance. In the isolated API session also override `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` to empty values so the real `.env` cannot supply them. Do not copy OAuth tokens/connections or any production data into the test database.

Never visit Gmail authorization/callback flows, click Gmail Connect/Poll, call Gmail polling endpoints, or run Gmail/demo import or seed operations. Disabling the scheduler does not disable manual polling routes. Isolation and operator discipline are both required. Record only non-secret flags and redacted configuration checks.

## 4. Database Guard and Migration Plan

Choose one explicit database name for this run, for example `casebee_line_test_real_20261019_r01`; all real-acceptance database names must begin with `casebee_line_test_real_`. Record the exact approved name in the restricted run record. Use a dedicated least-privilege test role with no access to formal/production databases. Use a fresh database without Gmail OAuth data, historical Cases, customer data, or a production dump.

Before creation, migration, API startup, or subsequent writes, the operator must verify the approved server/port, role, and exact database identity. For a preexisting target, and again after a newly approved database is created, perform this guard using the same effective `DATABASE_URL` intended for the application:

1. Parse the URL securely without displaying it. Require the decoded database component to equal the exact approved name and have the required prefix; a prefix alone is insufficient.
2. Establish a read-only verification connection and run `SELECT current_database(), current_user, inet_server_addr(), inet_server_port();` against that target. Require `current_database()` to exactly match both the approved name and the decoded URL name. Check the role/server against the approved isolated target.
3. Abort on mismatch, ambiguity, unexpected OAuth/formal data, or any inability to verify. Do not fall back to a default database or production URL. Record the safe identity result, not the connection string.
4. Obtain Gate C approval for that exact database before migration. The existing root `npm run db:migrate` delegates to `apps/api/src/scripts/migrate.ts`; it applies pending SQL files in order, currently **001..006**, rather than only 005/006. It has no built-in real-acceptance name/current-database guard. The checks here must precede invoking it in the same controlled environment.
5. After the approved migration, check `schema_migrations` for 001..006 and the expected 005 Review/006 LINE schema before starting this runtime. Record results. Do not seed, replay repairs, or run migrations against any production/formal database.

Migration 006 supports a single LINE channel binding. Keep the same dedicated `LINE_CHANNEL_ID` for this database throughout the run. Do not silently change channel ID and reuse the database, overwrite `external_account_id`, or bypass a binding mismatch. Stop and obtain a separate approved operational plan, normally a fresh isolated database, if the channel must change.

## 5. Local Services and Webhook-Only Exposure

**Never expose the whole API.** `apps/api/src/server.ts` uses `app.listen(port)` without an explicit loopback host and lacks application authentication/authorization. The startup log saying localhost is not proof of loopback binding. CORS is not access control. The unauthenticated API includes read, mutation, import, and Gmail routes.

After approvals, prepare only owned test processes: API on `4400`, frontend on `5174`, and a local allowlist reverse proxy on **`127.0.0.1:4410`**. Keep the frontend local; it talks directly to the isolated local API, not the public tunnel. An approved future frontend command is `npm run dev --workspace @casebee/web -- --host 127.0.0.1 --port 5174 --strictPort`, with the non-secret frontend variable above supplied to that process. An approved future API command is `npm run dev:api` with the guarded session environment. These commands are instructions only; none are executed by this document.

Configure the reverse proxy outside this repository through approved operational configuration. Its mandatory contract is:

| Request | Proxy behavior |
| --- | --- |
| `POST /api/webhooks/line` only | Forward to `http://127.0.0.1:4400/api/webhooks/line` |
| Any other method on that path | Reject locally with `405`; do not forward |
| Any other path, suffix, alternate/normalized path, or unapproved query variant | Reject locally with `404`; do not forward |

Preserve original raw request body bytes and original signature/content headers, including `x-line-signature` and `Content-Type`, unchanged. No JSON parse/reserialize, body transformation, signature replacement, authentication fabrication, path rewrite, generic API fallback, or browser/admin routing is allowed. Disable request-body/header capture and sensitive access/debug logging in both proxy and tunnel. Ensure any unavoidable transport-level proxy handling cannot alter signature verification inputs. Respect the API's 1 MB body limit.

Before Gate D approval, verify actual listeners and firewall/network isolation on both WSL and the Windows host, including LAN reachability and WSL forwarding. Since the current API is not loopback-restricted, use an approved isolated host/network namespace or enforce verified host/firewall restrictions that block all non-approved access to 4400. Do not assume a new environment variable can change its bind host. Verify that 4410 is loopback-only, 5174 is local-only, and no existing port forwarding exposes 4400 or 5174. If isolation cannot be demonstrated without feature/code changes, stop and request a separate plan.

Locally verify the proxy rejection matrix before requesting exposure approval: GET on the webhook is 405; health, messages, cases, status, Gmail auth/poll, and mutation/import paths are 404 and never reach the upstream API. A local unsigned POST to the exact webhook path must remain rejected by the API signature guard. Use synthetic test data only for these local checks; do not submit real credentials in probes. Record redacted results.

Only after Gate D approval, an operator may start an approved HTTPS tunnel targeting the proxy, **not port 4400**. Illustrative future command, not executed here:

```sh
cloudflared tunnel --url http://127.0.0.1:4410
```

Use only a tunnel/provider and resulting hostname accepted by the approver; an arbitrary generated hostname is not automatically approved. The live webhook URL must be **`https://<approved-test-host>/api/webhooks/line`**. Verify the same deny matrix through the public hostname before enabling LINE intake. Never tunnel the frontend, API root, or a broad `/api` prefix.

## 6. Controlled Live Activation

1. Complete Gates A-D and record the dedicated account/channel, guarded DB identity, proxy boundary, owners/PIDs, and test-marker plan without secrets. Start the API with `LINE_WORKER_ENABLED=false` and Gmail polling disabled. Confirm the isolated DB has no Gmail OAuth connection.
2. Obtain Gate E approval before changing the dedicated channel's webhook URL, pressing LINE Developers **Verify**, enabling **Use webhook**, or changing webhook redelivery settings. Record prior settings and approved new values. Verify may send an empty event list; success proves reachability/signature intake, not Case extraction or UI acceptance.
3. With approved live intake and worker still false, have a consenting tester send one marked test message. Confirm durable inbox receipt before processing: `received`, no linked internal Message yet. HTTP success acknowledges durable receipt, not completed Case creation. Worker false does not disable webhook persistence.
4. Review the pending receipt and obtain Gate F approval before processing. Stop only the owned API and explicitly restart it with `LINE_WORKER_ENABLED=true`, keeping `GMAIL_AUTO_POLL_ENABLED=false`, the same guarded database/channel, mock registry, and rule AI. An environment change in a parent shell alone does not reconfigure the running process.
5. Confirm receipt progress and linked Message, then execute only the approved matrix below at low volume. Stop if unrelated traffic, unexpected data, repeated failures, channel mismatch, or exposure outside the allowlist appears. Preserve failed/pending receipts for investigation; do not repeatedly resend to force success.

Use local Settings/status only for non-secret diagnostics. Configured status is not proof of live delivery; record actual receipt processing. There is no credential editor or separate worker control/stop endpoint in this MVP.

## 7. Acceptance Matrix

Use a unique non-personal marker such as `CB-LINE-REAL-<run>-<scenario>` in every agreed message. Before live testing, approve the exact R02 fixture text and date interpretation/year with the reviewer; reuse the known R02 wording from the existing acceptance fixtures rather than assuming English paraphrases produce identical rule extraction. Keep the semantic expectations below unchanged.

Concrete R02-style synthetic fixture for approval (replace only the marker and an explicitly approved year/date):

```text
CB-LINE-REAL-<run>-R01
您好，這次是短影音製作合作邀約，我們想邀請您製作 3 支品牌短影音。
預算：NT$ 30,000。
初稿請於 2026 年 11 月 15 日前提交，預計 2026 年 11 月 25 日發布。
請於 2026 年 10 月 20 日前回覆合作意願。
```

Follow-up fixture in the same business conversation: `CB-LINE-REAL-<run>-R02 品牌短影音改成 5 支品牌短影音。` Approve a manual edit to quantity 4 through the resulting Review, then a new marked quantity-5 follow-up to demonstrate protection and a new pending Review.

| Scenario | Live action and required result |
| --- | --- |
| R02 business, `user` | Send an approved cooperation request for **3 short videos**, quote **30000**, submission deadline **11/15**, publication deadline **11/25**, next action **reply with cooperation intent** (`回覆合作意願`). Expect one business Message, linked Case and Extraction; distinguish submission and publication dates, preserve deliverable quantity, and check the actual next-action field |
| R02 business, `group` | Send the marked fixture in approved group A with the bot present. Expect LINE/group metadata and the correct group conversation ID; Case/Extraction follow the existing pipeline, not a separate LINE Case model |
| R02 business, `room` where available | Repeat only in a legitimate available room. Expect room identity separate from user/group; otherwise mark live unavailable and link automated room coverage |
| Nonbusiness | In user B's fresh one-to-one conversation, send `CB-LINE-REAL-<run>-N01 你好，今天好嗎？`; expect a stored Message without Case/Extraction/new business Customer. In an existing business conversation use an explicit notice, e.g. `CB-LINE-REAL-<run>-N02 newsletter unsubscribe`; expect no Case/Extraction on that notice and no mutation of the business Case. An unknown greeting in an already linked business conversation may be analyzed as contextual follow-up; do not confuse it with the fresh-conversation test |
| Follow-up conflict | In the original business conversation send an approved conflicting quantity/amount/date follow-up. Expect the same conversation Case and a **pending Review** for conflicting protected fields, not silent authoritative overwrite; capture original and proposed values |
| Manually confirmed protection | Through the existing Review UI, manually confirm the agreed test field, then send another approved conflicting follow-up or perform approved scoped reanalysis. Confirm the human-confirmed value survives and the existing Review lifecycle/history remains visible; do not alter formal Cases |
| Same user, different groups | The same consenting user sends separately marked business fixtures to groups A and B. Cases/threads/conversation IDs must be distinct. A follow-up in A must not alter B. The same scoped Customer may represent the sender; do not demand separate Customers merely because groups differ |
| Same group, different senders | User B sends the approved conflicting follow-up in group A after user A created its business Case. It must share group A's conversation/Case, not user B's one-to-one or another group's Case; sender identity remains distinct |
| Duplicate/redelivery | Use an explicitly approved bounded platform redelivery procedure if available, or use the signed automated test for duplicate coverage. Verify a repeated external event/message does not create a second Message, Case, or Extraction for that original event. Distinguish a genuinely new user message from a duplicate |

Never forge a real LINE signature, manufacture platform authentication, replay copied production webhook credentials/payloads, induce platform failure merely to force retries, or flood unrelated users/groups. Do not count two manually resent messages with new external IDs as a successful duplicate test. If safe live redelivery is unavailable, mark that live item pending/unavailable and reference the automated result honestly.

Signed automated tests in docs/22 use synthetic secrets/events and isolated test databases for HMAC exact-body validation, rejection cases, durability, duplicates/redelivery, user/group/room isolation, binding, extraction, Review protection, and recovery. Any later rerun requires its own approved test environment, never the real channel secret or this live acceptance database unless explicitly reviewed. Automated service/HTTP tests cannot demonstrate real LINE delivery or human browser behavior. Build/type-check/smoke PASS is not a substitute for either.

## 8. Browser and Evidence Checklist

Actual browser acceptance remains required after live processing. Open the local frontend at `http://localhost:5174` and collect real browser captures, with capture time and scenario marker. No build output, synthetic screenshot, API-only result, or old screenshot substitutes for this inspection.

- [ ] Messages: LINE source/filter/badge, correct `user`/`group`/`room` conversation type and conversation ID, original marked text, and Case link or deliberate no-Case state.
- [ ] Message/Case detail: actual Extraction fields, quantity 3, amount 30000, distinct 11/15 and 11/25 deadlines, next action, and linked original text.
- [ ] Review: pending conflict, before/proposed values, manual-confirmation action/history, and preserved human-confirmed field after the next conflict.
- [ ] Kanban: actual test Case visible in the expected current column; open it and reconcile identity with Messages and Case Detail.
- [ ] Case Detail: deliverables, Extraction/Review presentation, original source linkage, and no cross-group contamination. Record existing UI limitations as limitations rather than adding features.
- [ ] Nonbusiness: actual original message visible without an invented Case/Extraction; same-user group A/B captures demonstrate separate Cases.

Keep a restricted evidence record with these columns; publish only a redacted copy:

| Field | Content |
| --- | --- |
| Run/scenario | Marker, approved actor alias, timestamps/timezone, approvals, expected outcome |
| External identity | Dedicated channel reference, external webhook event ID/message ID, source type and user/group/room reference; use consistent aliases in shared evidence |
| Internal identity | Connection ID, inbox receipt ID/status/attempts, internal Message ID, Case ID or null, Extraction ID or none, Review IDs/status/history |
| Observations | Receipt-before-processing result, extracted values, duplicate counts if tested, browser capture references, pass/fail/pending/unavailable and reason |
| Safety | Exact approved test DB name, redacted guard result, non-secret flags, proxy rejection results, owned processes, shutdown disposition |

For evidence queries, recheck database identity and use read-only, parameterized lookups anchored to the exact test marker/known inbox event and then the linked test Message/Case IDs. Include connection/conversation scope when following relationships. Query only owned marked test records, never broad customer/message dumps or unrelated/formal Cases. Collect only necessary columns; do not export full webhook bodies, reply tokens, OAuth data, or environment variables.

Redact personal user/group/room IDs, names, account details, tokens, secrets, signatures, and DB credentials from captures, logs, and shared reports. Preserve correlation with stable aliases in a controlled mapping rather than exposing identifiers. Internal IDs needed for traceability belong in the access-controlled run record. Do not log or persist credentials to improve evidence.

## 9. Owned-Process Shutdown and Data Disposition

Use the approved shutdown plan and recorded process ownership; never use `killall`, broad `pkill`, port-wide killing, or stop shared services.

1. Have an authorized administrator disable **Use webhook on the dedicated test channel only**, under Gate G approval. Record time and final setting. Do not disable another account's integration. Account for any in-flight delivery without deliberately forcing retries.
2. Stop only the owned test tunnel, then the owned allowlist proxy. Confirm the public endpoint is no longer connected to the API. Remove only run-owned temporary forwarding/configuration under the approved plan; preserve necessary host protections.
3. Stop the owned API using Ctrl+C or SIGTERM and confirm its watcher/child process has also exited. The LINE worker runs **inside the API**; stopping the API stops it. There is no separate worker-stop route/process to invent. Do not restart with a default-enabled worker while deciding data disposition.
4. Stop only the owned frontend process. Confirm owned listeners are gone; do not terminate unrelated processes using other ports/sessions.
5. Unset session secrets and close the controlled secret-bearing session. Revoke an ephemeral test access token only if explicitly authorized by the channel administrator; do not rotate/revoke shared credentials or the channel secret as an assumed cleanup step.
6. Record inbox `received`/`failed`/pending work and preserve it safely with the stopped worker for investigation. Alternatively, after a separate cleanup approval and repeated exact-name/server/current-database guards, clean up only the owned isolated test database. Do not remove individual pending receipts merely to make status look healthy. Do not clean up or modify any formal database, Gmail OAuth data, historical Case, or other run's records.

Document any approved restoration of dedicated-account greeting/reply/redelivery settings separately. If authorized webhook disablement is blocked, report the blocker, stop the owned tunnel/proxy/API to contain exposure, retain pending records, and have the administrator complete channel-side shutdown. Do not claim successful platform disablement without confirmation.

## 10. Handoff and Completion Criteria

The preparation handoff must identify the dedicated channel owner, role assignments, exact isolated DB name, secret-delivery method without values, approved hostname/proxy plan, dates/fixture year, test participants/groups, gate status, evidence custodian, and shutdown owner. Unknowns remain explicit blockers.

A later live report must distinguish **signed automated PASS**, **live LINE receipt/processing PASS**, and **actual browser acceptance PASS** for each applicable scenario. Record failed, pending, and unavailable items explicitly, including unavailable room/redelivery coverage. Completion requires the relevant human approvals, verified network/database isolation, scoped evidence, and recorded shutdown/data disposition. This document alone claims none of those executions or results and introduces no feature changes.
