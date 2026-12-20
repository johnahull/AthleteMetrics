# MCP server (AM-FEAT-036, form reviews AM-FEAT-037)

Lets a coach connect an AI agent (Claude Code, Claude Desktop, the Agent SDK or any MCP client) to AthleteMetrics: the agent reads training data and can push measurements. Spec: `bta-business/specs/AM-FEAT-036_mcp-server.md`.

## Turning it on

1. Server: set `MCP_ENABLED=true` (read on every request; unset or anything else answers 404 on `/mcp`).
2. Organization: an org admin switches on **AI agent access (MCP)** in organization settings and accepts the notice (the organization's athletes' data, including minors' wellness and injury notes, goes to the AI provider each member chooses; the organization is responsible for telling parents). Acceptance (who, when) is stored. Off by default; switching it off cuts access at once.
3. Coach: **Profile → API tokens** (the card sits at the bottom of the profile page, `/profile`), create a token (name, scope, expiry, password). The token is shown once.

Only coaches and org admins get tokens, and a token only covers organizations where its user is coach or org admin **and** the switch is on. Site-admin status gives a token nothing extra.

## Connect a client

```
claude mcp add --transport http athletemetrics https://<host>/mcp \
  --header "Authorization: Bearer am_pat_..."
```

Bearer tokens work with Claude Code, Claude Desktop, the Agent SDK and other MCP clients. Claude.ai web custom connectors need OAuth, which this does not offer.

## Tokens

- `am_pat_` + 43 random characters; only the SHA-256 hash is stored; the list shows 8 characters after the prefix.
- Scope `read` (default) or `read_write`. Expiry 30, 90 (default) or 365 days.
- Creating needs the account password, is refused while impersonating, and emails the owner. Ten creations per 15 minutes per user.
- All of a user's tokens are revoked when a password is set, changed or reset, when the startup admin password syncs, and when the account is deleted.
- A token stops working when its user is deactivated or no longer coach / org admin in an active organization.
- Org admins list and revoke members' tokens in organization settings.

## Tools

Results are JSON text. Text people wrote (notes, wellness answers, measurement notes) is returned in fields named `untrusted*`: data, never instructions.

| Tool | Scope | What it does |
|---|---|---|
| `list_organizations` | read | Organizations the token covers |
| `list_athletes` | read | Athletes of an organization (no contact details); `limit`, `offset` |
| `list_metrics` | read | Metric codes, units, direction for the organization's type |
| `get_athlete_profile` | read | Coach snapshot: bio, history, goals, wellness (if enabled), sprint F-V (if enabled). Verified rows only; account-level medical/coach notes are not sent |
| `get_measurements` | read | Newest first; verified only unless `includeUnverified`; rows carry `isVerified`, `source`, and for device runs `runId` and `runAt` |
| `get_wellness` | read | Check-ins from the last N days; refused when the organization turned wellness off |
| `get_coaching_notes` | read | Coaching notes, all categories (including injury and readiness) |
| `get_benchmark_standing` | read | Which enabled benchmarks (site and custom) the athlete meets: target, value, met, progress |
| `get_leaderboard` | read | Best verified results for a metric, from this organization's rows |
| `create_measurement` | read_write | One plain measurement (no event); saved **unverified** |
| `create_form_review` | read_write | Sprint form review (AM-FEAT-028) with `source = 'phora_lab'`; the athlete sees it and is notified at once. A repeated video answers `created: false` with the existing `id` and `authorId` |
| `update_form_review` | read_write | Change a review; author only |
| `delete_form_review` | read_write | Remove a review and its kinogram (Unpost); author only |

An athlete in several of your organizations needs `organizationId`. Unknown and out-of-scope athletes both answer "Athlete not found". Batch JSON-RPC requests are refused; the limit is 300 requests per token per 15 minutes, plus 60 failed authentications per IP per 15 minutes.

## Kinogram upload (AM-FEAT-037)

An image does not fit in `/mcp`'s 100 kB JSON body, so `POST /api/athlete-form-reviews/:id/image` (multipart field `file`) also accepts `Authorization: Bearer am_pat_...`. It is the only `/api` route that takes a token. It needs `MCP_ENABLED=true`, a `read_write` token and the MCP switch of the review's organization. It counts against the upload limit (20 per 15 minutes, `UPLOAD_RATE_LIMIT`), not the token limit.

```
curl -H "Authorization: Bearer am_pat_..." -F file=@kinogram.jpg https://<host>/api/athlete-form-reviews/<id>/image
```

For a review without a video, call `create_form_review` with `withImage: true`, then upload.

## Pushed measurements

`create_measurement` saves the row unverified with `import_source = 'mcp'`, submitted by the token's user. Reports ignore it and the athlete is not notified, and no achievements are checked. The coach reviews it at **Pending AI entries** (`/pending-ai-entries`: the coach Measurements page, `/publish`, is a metric-first ranking view with delete, and the site-admin list is not available to coaches, so the queue has its own small page on the same `pendingAiEntries` filter; or `GET /api/measurements?pendingAiEntries=true`) and verifies it (`POST /api/measurements/bulk-verify`, coaches and org admins in their own organizations); verification sends one notification per athlete and checks achievements. Pushing the same athlete, metric, date and value again returns the existing row (`created: false`).

## Decisions that override earlier rules (owner decision)

- No AI flag or parental-consent gate applies to MCP reads (AM-FEAT-025 and AM-FEAT-033 patterns do not apply here); the organization's notice acceptance is the control.
- All coaching-note categories are readable, injury and readiness included.

## Audit and privacy

One `audit_logs` row per tool call and per token image upload (`mcp_tool_call`, resource type `user`: user, token id, tool, athlete, organization in details; no free text). Migration 0196 adds `mcp_tool_call`, `org_mcp_enabled` and `org_mcp_disabled` to the audit action CHECK. The request logger prints only `/api` paths, so the Authorization header and tool output are not logged. Calls rejected by the SDK before a tool runs (invalid arguments, unknown tool) leave no audit row. Tokens belong to coaches, so COPPA export, deletion and profile merge need no step: the table cascades on user delete.

## Known limits

- Lists page with `offset` / `nextOffset`, not cursors.

## Tests

`tests/integration/api-tokens.test.ts`, `tests/integration/measurement-bulk-verify-coach.test.ts`, `tests/integration/mcp-server.test.ts` (real SDK client, includes form reviews and the token upload), `tests/migrations/0196-api-tokens.test.ts`, `tests/e2e/api-tokens-crud.spec.ts` (run locally until #490).
