# LINE Integration

## Current Scope

The endpoint now verifies signatures, commits a durable inbox before ACK and processes official-account text messages through the existing CaseBee pipeline. Local signed HTTP/isolated DB tests are separate from live LINE and browser acceptance.

## MVP Implementation

Single official account, user/group/room conversation isolation, stable sender identity, non-case admission, retries, Extraction/Deliverables and existing AI Reviews. See [22-line-mvp-integration.md](22-line-mvp-integration.md) for port attribution, Migration 006, transaction boundaries, tests and limits.

## Required Settings

- LINE Developers provider.
- Messaging API channel.
- Stable `LINE_CHANNEL_ID`.
- Channel secret.
- Channel access token (optional for profile lookup).
- Public HTTPS webhook URL.

## Webhook URL

`https://<domain>/api/webhooks/line`

## Safety and Deferred Work

- Missing Channel ID/Secret rejects intake; no signature bypass. Keep the exact raw request body.
- Migration 005/006 must be applied to an approved target DB before enabling LINE; no production migrations were run for this implementation.
- No LINE Login, arbitrary private-chat access, non-text content extraction or outbound send workflow.
- No automatic cross-platform Customer/Case merge or full multi-account management.
- Existing API access control is not production-ready. Do not expose administrative APIs merely to publish a webhook.
- Live Channel validation and actual browser click-through/screenshots remain pending.
