# Sprint 3 private draft API

Task: S3-04 — Persist account-owned drafts and expose the documented CRUD
operations on `/api/drafts` and `/api/drafts/{id}`.
Branch: `ramish/sprint-3-draft-api`, based on `main` at `e46a42d` (S3-03, #42).


This document records everything S3-04 adds. The browser editor is unchanged:
it still autosaves to `localStorage` through
`src/features/draft-persistence/`. Connecting the editor to these routes,
publishing, public version pages and remixing belong to later tasks.

## Boundaries

- The HTTP shapes, status codes and error codes are exactly those in
  [hosted variant contracts](hosted-variant-contracts.md) and
  `src/features/hosted-variants/contracts.ts`. No contract schema changed.
- The database schema is unchanged. The existing `drafts`, `publications` and
  `published_versions` tables from #33 are sufficient, so there is no migration.
- Ownership always comes from the server session (`requirePrincipal` from #42),
  never from the request. Draft IDs, owner, revision and timestamps are set by the
  server.
- The browser-local draft repository and its `DraftRepository` interface in
  `src/features/draft-persistence/` are untouched. The server interface of the
  same name in `src/server/db/repositories.ts` is the one implemented here.
- No auth provider, editor UI, publish or remix code changed.

## Files

| File | Purpose |
| --- | --- |
| `src/server/http/json-body.ts` | `readJsonBody(request, maxBytes = 1 MiB)`: byte-limited JSON body reader. |
| `src/server/http/parse-input.ts` | `parseInput(schema, value, rootPath?)`: contract schema parsing with request-rooted issue paths. |
| `src/server/http/responses.ts` | `successResponse`, `resultResponse`, `failure`, `unavailable`, and a re-export of `failureResponse`. All responses are `private, no-store`. |
| `src/server/db/draft-repository.ts` | `createDraftRepository(db \| () => db)`: the PostgreSQL `DraftRepository`. |
| `src/server/drafts/handlers.ts` | `createDraftHandlers({ repository })`: authenticated request handlers. |
| `src/server/drafts/draft-routes.ts` | The single handler instance used by the route files, with a lazily resolved database. |
| `src/app/api/drafts/route.ts` | `GET` (list) and `POST` (create). |
| `src/app/api/drafts/[id]/route.ts` | `GET` (open), `PATCH` (save or rename) and `DELETE`. Uses `RouteContext<"/api/drafts/[id]">` and `await ctx.params`. |
| `vitest.database.config.mts` | Adds `resolve: { tsconfigPaths: true }` so database tests can import modules that use `@/` paths. |

Tests are listed under [Verification](#verification).

### Shared helper ownership

`src/server/http/` is owned by S3-04 and is intended for the publishing routes
too, so each concern has one implementation:

| Concern | Helper |
| --- | --- |
| Session to principal, 401/503 | `requirePrincipal` in `src/server/auth/session.ts` (S3-03, unchanged) |
| Error code to HTTP status | `failureResponse` in `src/server/auth/session.ts` (S3-03, unchanged), re-exported from `responses.ts` |
| Request body size and JSON | `readJsonBody` |
| Schema parsing and issue paths | `parseInput` |
| Success envelope and cache headers | `successResponse` / `resultResponse` |

`parseInput` uses the same classification as the private `parsed()` helper in
`src/features/hosted-variants/fake-client.ts`. The fake was left unchanged to
keep this task focused.

## HTTP surface

| Operation | Request | Body | Success |
| --- | --- | --- | --- |
| List private drafts | `GET /api/drafts?after={id}` | None | `200` `{ drafts: DraftSummary[], nextCursor }` |
| Create | `POST /api/drafts` | `{ title, variant }` | `201` `HostedDraft` |
| Open | `GET /api/drafts/{id}` | None | `200` `HostedDraft` |
| Save or rename | `PATCH /api/drafts/{id}` | `{ expectedRevision, title?, variant? }` (at least one of title or variant) | `200` `HostedDraft` |
| Delete | `DELETE /api/drafts/{id}` | `{ expectedRevision }` | `200` `{ id }` |

Success is `{ "ok": true, "data": ... }`. Failure is
`{ "ok": false, "error": { "code", "message", "issues"? } }`. The draft
handlers set `Cache-Control: private, no-store` on success and failure.

`HostedDraft` is `{ id, title, revision, updatedAt, variant, publicationId, remixParent }`.
`DraftSummary` omits `variant`, `publicationId` and `remixParent`, so list
pages never carry rule payloads. `updatedAt` is ISO 8601 UTC with milliseconds,
for example `2026-12-03T02:06:48.123Z`.

### Request order

Each handler processes a request in this order and stops at the first failure:

1. **Authenticate** with `requirePrincipal`. Signed out: `401 UNAUTHENTICATED`.
   Auth not configured or failing: `503 UNAVAILABLE`. Storage is not touched.
2. **Route ID** parsed as a UUID. Invalid: `400 INVALID_INPUT` at `["id"]`.
3. **Input**
   - List: query string parsed with `listDraftsSchema`. Unknown, repeated, empty
     or malformed parameters: `400`.
   - Create, update, delete: `readJsonBody` requires `Content-Type: application/json`,
     then the strict contract schema checks the request fields.
4. **Repository** call with the session principal.

### Errors

| Status | Code | When |
| --- | --- | --- |
| 400 | `INVALID_INPUT` | Wrong content type, malformed JSON, empty or missing body, invalid UTF-8, bad ID or cursor, unknown fields (including `ownerId`, `revision`, `id`, `publicationId`), update without title or variant, mixed variant and non-variant issues, or a title with a null character or unmatched Unicode surrogate |
| 401 | `UNAUTHENTICATED` | No valid session |
| 404 | `NOT_FOUND` | Draft does not exist or belongs to another account. Both return the identical body. |
| 409 | `REVISION_CONFLICT` | Owned draft whose revision differs from `expectedRevision` |
| 413 | `PAYLOAD_TOO_LARGE` | Body over 1,048,576 bytes |
| 422 | `INVALID_VARIANT` | Structural issues all inside `variant`, semantic issues from the shared rules validator, or a variant name, player name or piece name containing a null character or unmatched Unicode surrogate |
| 503 | `UNAVAILABLE` | Auth unavailable, database not configured or unreachable, unexpected error, or the revision limit reached |

Issue paths are rooted in the request, for example `["variant", "board", "files"]`
or `["id"]`. Warnings from the rules validator (such as `UNUSED_PIECE_TYPE`) do
not block writes.

## Body limit

`readJsonBody` enforces the 1 MiB limit on the bytes actually read:

- A declared `Content-Length` above the limit is rejected before the body is read.
- Otherwise an `application/json` body is read chunk by chunk. If the total
  passes the limit, the handler cancels the stream and returns `413` without
  retaining the chunk that crossed the limit or waiting for cancellation.
- The limit counts UTF-8 bytes, not characters.
- An empty body, invalid UTF-8 or malformed JSON is `400`.

## Repository behavior

`createDraftRepository` accepts the database or a function returning it. The
routes pass `getDatabase` itself, so a missing `DATABASE_URL` becomes
`503 UNAVAILABLE` on request instead of failing the build or the module import.

| Operation | Behavior |
| --- | --- |
| `list` | `WHERE owner_id = $owner AND id > $after ORDER BY id LIMIT 51`. Returns the first 50 rows; `nextCursor` is the 50th ID when a 51st row exists, otherwise `null`. Served by the existing `(owner_id, id)` index. |
| `read` | Scoped by ID and owner. Joins `publications` (by source draft and owner) for `publicationId`, and `published_versions` (by `remix_parent_version_id`) for the exact `remixParent` `{ publicationId, versionId }`. |
| `create` | Validates, then inserts title and variant with the principal as owner. The database assigns the ID, `revision = 1` and `updated_at`. |
| `update` | Validates any new variant first. Then one statement: `UPDATE … SET title, variant, revision = revision + 1, updated_at = now() WHERE id AND owner_id AND revision = $expected AND revision < 2147483647`. |
| `delete` | One statement: `DELETE … WHERE id AND owner_id AND revision = $expected`. Publications and published versions are untouched, because `publications.source_draft_id` has no foreign key to drafts. |

When an update or delete matches no row, a follow-up owned lookup decides the
answer: no row is `404`, a matching revision at the integer limit is `503`
("Revision limit reached"), and anything else is `409`.

Guarantees:

- **Owner scoping.** Every query filters by owner and ID, so another account's
  draft is indistinguishable from a missing one.
- **Atomic revision check.** Because the expected revision is a condition of
  the same `UPDATE` or `DELETE`, PostgreSQL row locking makes two writers with
  the same revision serialize. The second sees the new revision, matches no row
  and gets `409`. Each accepted save advances the revision exactly once.
- **Last good revision.** Structural and semantic validation run before any
  write, so invalid input never replaces the stored draft. A stale edit or
  delete leaves the latest data in place.
- **Variant stored as authored.** The variant is stored exactly as the shared
  schema parses it. Schema version 1 stays 1 and version 2 stays 2; nothing is
  upgraded. JSONB preserves array order, such as setup order.
- **Defense in depth.** The repository re-parses its inputs with the same strict
  schemas, so it is safe to call without the HTTP layer.
- **No leaks.** Any thrown database or driver error returns a generic
  `UNAVAILABLE` message. The server log records only the operation and the
  PostgreSQL error code, for example `[drafts] read failed (ECONNREFUSED)`, never
  messages, SQL or connection strings.
- **Projection check.** Results are parsed with `hostedDraftSchema` or
  `draftPageSchema` before they are returned.

## Local setup

Database (see [database foundation](database-foundation.md)):

```sh
npm ci
docker compose up --wait postgres
export DATABASE_URL=postgres://rookery:rookery_local@127.0.0.1:54329/rookery
npm run db:migrate
ROOKERY_DB_TEST_URL="$DATABASE_URL" npm run db:smoke
```

In PowerShell use `$env:DATABASE_URL = "…"`, and in Command Prompt use
`set DATABASE_URL=…` with no quotes.

To call the routes as a signed-in user, follow the local setup in
[accounts](accounts.md): create a GitHub OAuth app with callback
`http://localhost:3000/api/auth/callback/github`, then add `DATABASE_URL`,
`BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `GITHUB_CLIENT_ID`,
`GITHUB_CLIENT_SECRET` and `ROOKERY_SIGNUP_ALLOWLIST` to `.env.local`. On Windows,
generate the secret with
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

Without auth configuration, the draft routes answer `503 UNAVAILABLE` and the
guest editor keeps working.

### Request examples

From a signed-in page on `http://localhost:3000`, `fetch` sends the session
cookie automatically:

```js
const send = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

await fetch("/api/drafts", send("POST", { title: "Live check", variant }));                  // 201
await fetch("/api/drafts");                                                                    // 200, first page
await fetch(`/api/drafts?after=${nextCursor}`);                                                // 200, next page
await fetch(`/api/drafts/${id}`);                                                              // 200
await fetch(`/api/drafts/${id}`, send("PATCH", { expectedRevision: 1, title: "Renamed" }));   // 200, revision 2
await fetch(`/api/drafts/${id}`, send("PATCH", { expectedRevision: 1, title: "Stale" }));     // 409
await fetch(`/api/drafts/${id}`, send("DELETE", { expectedRevision: 2 }));                    // 200
await fetch(`/api/drafts/${id}`);                                                              // 404
```

Example responses:

```json
{ "ok": true, "data": { "id": "…", "title": "Live check", "revision": 1, "updatedAt": "2026-12-03T03:10:00.000Z", "variant": { "schemaVersion": 2, "…": "…" }, "publicationId": null, "remixParent": null } }
{ "ok": false, "error": { "code": "REVISION_CONFLICT", "message": "The draft has been updated. Reload it and try again." } }
{ "ok": false, "error": { "code": "UNAUTHENTICATED", "message": "Sign in to continue." } }
```

## Verification

Environment: Node v22.13.0, npm 11.0.0, Windows 11, PostgreSQL 18.3 (Compose),
Next.js 16.4.6.

### Gates

Recorded on `ramish/sprint-3-draft-api` at `4a4cd9d`.

| Gate | Result |
| --- | --- |
| `npm run verify` | Pass |
| Repository hygiene | Passed for 223 tracked files |
| Lint and both typechecks (including `next typegen`) | Pass |
| Application tests | 30 files, 353 tests passed |
| Rules tests | 148 passed, 2 skipped (opt-in timing tests), unchanged |
| Production build | Pass; `/api/drafts` and `/api/drafts/[id]` are dynamic routes |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Production smoke | Passed: `/api/health`, `/`, `/editor` |
| `npm run db:migrate` twice | Second run applies nothing |
| `npm run db:smoke` | 3 files, 14 tests passed (4 existing, 10 new) |
| `npm run test:e2e` | 96 passed (Chromium, narrow Chromium, Firefox) |

No dependencies, lockfile entries, migrations or rules-package files changed.

### Automated coverage

| File | Kind | Covers |
| --- | --- | --- |
| `src/server/http/json-body.test.ts` | Unit | Exact 1 MiB accepted and one byte more rejected; bytes not characters; chunked body without `Content-Length` cancelled once over the limit; oversized `Content-Length` rejected before reading; no body, empty, whitespace, malformed JSON and invalid UTF-8 rejected |
| `src/server/http/parse-input.test.ts` | Unit | Both rules schema versions; 422 versus 400 classification; unknown `ownerId`, `revision` and `id`; update requires title or variant; invalid revisions; route parameter paths |
| `src/server/http/responses.test.ts` | Unit | Success envelope and status; every error code's status; cache header; generic unavailable message |
| `src/server/db/draft-repository.test.ts` | Unit | Missing database configuration and driver failures return `UNAVAILABLE` without leaking details; log contains only the operation and code; invalid input is rejected before any query |
| `src/server/drafts/handlers.test.ts` | Unit (43 tests) | 401 and 503 on all five operations without touching storage; principal always from the session; statuses 200 and 201; both rules schema versions; malformed IDs and cursors; unknown and server-managed fields; structural 422 with paths; semantic 422 pass-through; empty, malformed and array bodies; delete requires a body; 413; 404, 409 and 503 pass-through; identical 404 for foreign and missing drafts; unexpected errors hidden |
| `src/server/drafts/route-bindings.test.ts` | Unit | Each route method calls its handler, the awaited route ID is passed, and only documented methods are exported |
| `tests/database/drafts.test.ts` | Disposable PostgreSQL (10 tests) | See below |

Database tests use two or more principals (Alice, Bob, Carol, Dave) with random
UUIDs and clean up their rows afterwards:

| Scenario | Checks |
| --- | --- |
| Lifecycle, schema versions 1 and 2 | Create, reopen through a separate connection (a new session), rename, save a reordered setup, delete, then 404. Revision goes 1, 2, 3. Schema version and array order preserved. Server-set ID, owner, revision and timestamp. |
| Owner scoping | Another account's read, update and delete return the same 404 body as a random ID; the draft is unchanged afterwards |
| Input checks | Malformed ID and a client-supplied `ownerId` rejected |
| Pagination | 120 drafts page as 50, 50 and 21 with rows inserted before and after the cursor between requests; sorted, no duplicates, no gaps; owner-scoped; summaries contain only `id`, `revision`, `title`, `updatedAt` |
| Full final page | Exactly 50 drafts return `nextCursor: null`; unknown query fields rejected |
| Concurrent writers | Two updates with the same revision: exactly one succeeds, the other gets 409, and the stored draft matches the winner at revision 2 |
| Stale and invalid writes | Stale edit and stale delete return 409; structurally and semantically invalid saves return 422; the latest draft is unchanged |
| Revision limit | An update at revision 2,147,483,647 returns 503 and leaves the draft unchanged |
| Publication and remix | `publicationId` returned for a published draft; a remix returns the exact `remixParent`; deleting the source draft keeps the publication, the version and the remix link |

The revision tests were confirmed to fail when the
`revision = $expected` condition is removed from the update.

### Acceptance criteria

| Criterion | Evidence |
| --- | --- |
| An authenticated user can create a draft, load it in a new session, rename/save it, and delete it | Database lifecycle test; manual check below |
| List pagination is deterministic, owner-scoped, with no duplicate or skipped rows at a page boundary | Database pagination tests |
| Signed-out callers get 401; another account gets the same 404 as a nonexistent record; unknown owner fields and malformed input are rejected | Handler tests; database owner-scoping and input tests |
| Two writes with the same revision cannot both succeed; a stale delete or edit keeps the stored draft; invalid input never replaces the last good revision | Database revision tests |
| JSON size, status codes, error paths, cache headers, and deletion with retained publication have reproducible coverage | `json-body`, `parse-input`, `responses` and handler tests; database publication test |

### Manual check

With local GitHub sign-in configured, `npm run dev` running and a test account
signed in at `http://localhost:3000`:

1. In the browser console, run the request examples above. Results in order:
   201, 200, 200, 200, 409, 200, 404, each with `private, no-store`.
2. Create a draft and copy its ID (using console).
3. Sign out. `GET /api/drafts/{id}` returns 401.
4. Sign in again, which creates a new session. `GET /api/drafts/{id}` returns 200
   with the same title, revision and variant.
5. In a private window while signed out, `GET /api/drafts` returns 401.

Result: **passed**.

### Evidence

Captured on the development server with the Long Walk fixture variant. Draft
IDs in the screenshots are disposable local records.

- [CRUD run](evidence/sprint-3/draft-api-crud.png). The browser console table
  for step 1: create `201`, list `200` (one draft, `nextCursor=null`), open
  `200`, rename `200` (revision 2), stale edit `409 REVISION_CONFLICT`, delete
  `200`, and opening the deleted draft `404 NOT_FOUND`. Every row shows
  `private, no-store`. The browser logs the 409 and 404 in red as failed
  requests; those are the expected results. The delete row's result column is
  blank because a delete returns only `{ id }`.
- [Draft reopened in a new session](evidence/sprint-3/draft-api-new-session.png).
  After signing out and in again, `GET /api/drafts/{id}` returns the
  "Survives a new session" draft at revision 1 with its schema version 2
  variant, `publicationId: null` and `remixParent: null`.
- [Signed-out request](evidence/sprint-3/draft-api-signed-out.png). In a
  signed-out window, `GET /api/drafts` returns `401 Unauthorized` with
  `{"ok":false,"error":{"code":"UNAUTHENTICATED",…}}` and
  `Cache-Control: private, no-store` in the Network panel.

## Limitations and follow-ups

- The editor does not yet use these routes; drafts are created through the API.
- Publishing, public version pages and remix routes are separate tasks and should
  reuse `src/server/http/`.
- `parseInput` duplicates the fake client's private `parsed()` helper; the fake
  could reuse it later.
