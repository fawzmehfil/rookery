# Sprint 3 publishing, public reads and remixes

Task: S3-05 (#36) — Turn a saved private revision into a durable exact-version
link and let another signed-in creator remix that link into a new private draft.
Branch: `chris/sprint-3-publication-api`, based on `main` at `3d5c492` (S3-04, #43).

The HTTP shapes, status codes and error codes are exactly those in
[hosted variant contracts](hosted-variant-contracts.md) and
`src/features/hosted-variants/contracts.ts`. No contract schema, database table,
migration or dependency changed. Publishing controls, the public page UI,
gallery, moderation, engine mechanics and multiplayer are out of scope.

## Files

The structure mirrors the S3-04 draft API.

| File | Purpose |
| --- | --- |
| `src/server/db/version-repository.ts` | `createVersionRepository(db \| () => db)`: the PostgreSQL `VersionRepository` (publish, public read, remix). |
| `src/server/publishing/handlers.ts` | `createPublishingHandlers({ repository })`: request handlers. |
| `src/server/publishing/publishing-routes.ts` | The single handler instance used by the route files, with a lazily resolved database. |
| `src/app/api/drafts/[id]/publish/route.ts` | `POST` publish. |
| `src/app/api/variants/[publicationId]/versions/[versionId]/route.ts` | `GET` exact public version. |
| `src/app/api/variants/[publicationId]/versions/[versionId]/remix/route.ts` | `POST` remix. |

The handlers reuse the S3-04 helpers in `src/server/http/` (`readJsonBody`,
`parseInput`, `successResponse`, `resultResponse`, `failure`, `unavailable`) and
`requirePrincipal` from S3-03 unchanged.

## HTTP surface

| Operation | Request | Session | Success |
| --- | --- | --- | --- |
| Publish | `POST /api/drafts/{id}/publish` with `{ expectedRevision }` | Owner | `201` new version, `200` retry; `PublishedVersion` |
| View | `GET /api/variants/{publicationId}/versions/{versionId}` | None | `200` `PublishedVersion` |
| Remix | `POST /api/variants/{publicationId}/versions/{versionId}/remix` | Any signed-in creator | `201` `HostedDraft` |

Publish and remix process a request in the draft API's order: authenticate
(`401`/`503`), validate route IDs (`400` at `["id"]`, `["publicationId"]` or
`["versionId"]`), read and parse any body (`400`/`413`), then call the
repository with the session principal. A guest gets `401` from remix before
the IDs are checked. The public read never consults the session, so it keeps
working while accounts are unavailable.

| Status | Code | When |
| --- | --- | --- |
| 400 | `INVALID_INPUT` | Malformed route ID, body or `expectedRevision`, wrong content type, unknown fields, or a browser remix request from another origin |
| 401 | `UNAUTHENTICATED` | Publish or remix without a session |
| 404 | `NOT_FOUND` | Draft missing or owned by another account; version missing; publication and version IDs that do not belong together. All return the identical body. |
| 409 | `REVISION_CONFLICT` | `expectedRevision` was never published and is not the draft's current revision |
| 413 | `PAYLOAD_TOO_LARGE` | Publish body over 1 MiB |
| 422 | `INVALID_VARIANT` | The saved rules fail structural or semantic validation at publication time |
| 503 | `UNAVAILABLE` | Auth or database unavailable, or an unexpected error |

## Behavior

### Publish

One transaction:

1. Select the draft by ID **and owner** with `FOR UPDATE`. None: `404`.
2. If the draft already has a publication with a version for `expectedRevision`,
   return that snapshot with `200`. This holds even after newer edits, so a
   retry is always safe.
3. Otherwise, if `expectedRevision` is not the current revision: `409`.
4. Revalidate the saved title and rules with the same schema and shared rules
   validator as a draft write. Errors: `422`. Warnings do not block.
5. Create the publication on first publish (one per source draft), allocate
   `max(version_number) + 1` and insert the snapshot. Return it with `201`.

The snapshot stores the rules as authored (schema version 1 stays 1), the
title, `rookery-rules-1`, the creator's display name read from `app_users` at
that moment, the source revision and the draft's exact remix parent version.
Nothing updates or deletes a published version.

Because the draft row is locked, racing publishes of the same draft serialize:
the first inserts, the rest see its snapshot and return it as a retry. A publish
racing a save also serializes; whichever commits first wins and the other
reports its normal result. The unique `(publication, version number)` and
`(publication, source revision)` keys backstop both invariants.

### Public read

Selects the version by **both** IDs, joins its exact stored parent version, and
parses the result with `publishedVersionSchema` before returning it. Creator
labels come from the stored snapshots, so renaming an account does not change
an existing version. Only contract fields leave the database: no owner, account
ID, email, source draft or source revision.

### Remix

Requires a session. Browser requests come from the configured application origin
and need no JSON body. Looks the version up by both IDs (`404` otherwise) and
inserts a new private draft owned by the session principal, at revision 1, with
the source title and rules unchanged and `remixParentVersionId` set to that
exact version. No publication is created until the remixer publishes. The rules
are copied as published. The insert and draft response validation share a
transaction, so an unreadable snapshot cannot leave a draft behind. The
remixer's own publish runs semantic validation again.
A creator can remix their own version.

## Design decisions

Agreed with the task owner before implementation:

1. **Retry before staleness.** A previously published revision returns its
   snapshot (`200`) even after newer edits; only an unpublished stale revision
   is `409`, as the contract requires.
2. **Creator label frozen at publication.** Read from `app_users.display_name`
   when publishing and stored on the version. Later account renames affect only
   later versions.
3. **Remix keeps the source title.** Matches the fake client and stays within
   the 120-character limit.
4. **Public read stays `private, no-store`.** It reuses the shared response
   helper. Versions are immutable, but a takedown policy may come later, so
   public caching is left to a later task.
5. **Malformed IDs are `400`, mismatched pairs are `404`.** Per the contract's
   status table.
6. **Owners may remix their own versions.**
7. **Remix copies rules without revalidating.** The ticket asks to preserve the
   source rules; the remixer's publish revalidates them.

## Request examples

From a signed-in page on `http://localhost:3000`:

```js
const post = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const v1 = await (await fetch(`/api/drafts/${draftId}/publish`, post({ expectedRevision: 1 }))).json(); // 201
await fetch(`/api/drafts/${draftId}/publish`, post({ expectedRevision: 1 }));                           // 200, same snapshot
const { id: versionId, publication: { id: publicationId } } = v1.data;
await fetch(`/api/variants/${publicationId}/versions/${versionId}`);                                   // 200, also when signed out
await fetch(`/api/variants/${publicationId}/versions/${versionId}/remix`, { method: "POST" });         // 201 signed in, 401 signed out
```

Example public response (IDs shortened):

```json
{ "ok": true, "data": { "id": "…", "publication": { "id": "…", "creator": { "displayName": "Alice" } }, "versionNumber": 1, "title": "The Long Walk", "variant": { "schemaVersion": 2, "…": "…" }, "schemaVersion": 2, "engineVersion": "rookery-rules-1", "publishedAt": "2026-12-03T10:00:00.000Z", "remixParent": null } }
```

## Verification

Local setup is in [database foundation](database-foundation.md). Then:

```sh
npm ci
npm run verify
ROOKERY_DB_TEST_URL="$DATABASE_URL" npm run db:smoke
```

### Automated coverage

| File | Kind | Covers |
| --- | --- | --- |
| `src/server/publishing/handlers.test.ts` | Unit | 401 and 503 for publish and remix without touching storage; guest remix answers 401 before ID checks; public read never consults the session; principal always from the session; 201 versus 200; malformed IDs at their paths; missing, empty, malformed, non-JSON and oversized bodies; invalid and unknown fields; 404, 409, 422 and 503 pass-through; unexpected errors hidden |
| `src/server/publishing/route-bindings.test.ts` | Unit | Each route passes the awaited IDs to its handler; only documented methods are exported |
| `src/server/db/version-repository.test.ts` | Unit | Missing configuration and driver failures return `UNAVAILABLE` without leaking details; input is validated before any query |
| `tests/database/publishing.test.ts` | Disposable PostgreSQL | See below |

| Scenario | Checks |
| --- | --- |
| Publish, schema versions 1 and 2 | Version 1 with the stored rules, schema version, engine version and creator label; the draft reports its `publicationId`; a retry returns the identical snapshot |
| Retry after edits | A published revision still returns its snapshot after a rename; the next revision becomes version 2 of the same publication |
| Stale revisions | An unpublished older or future revision returns `409` and creates nothing |
| Racing publishes | Six concurrent publishes of one revision all succeed with one snapshot ID; exactly one reports `created`; one row exists |
| Publish racing a save | No lost save and no snapshot of the wrong revision |
| Ownership | Another account gets the same `404` as a random ID and nothing is created |
| Revalidation | A stored draft with overlapping pieces returns `422` with `variant` paths and nothing is published |
| Creator labels | A version keeps the label from its publication time after the account is renamed |
| Durable links | Version 1 is identical after a later publication, a rename, a rules change and deletion of the draft |
| Exact pairs | A mismatched pair, unknown publication and unknown version all return the same `404` |
| Guest HTTP read | `200` with only contract fields while signed out and while accounts are unavailable |
| Remix | A private draft for the remixer at revision 1 with the source title, rules and exact parent; invisible to the original owner; no publication; the original version unchanged |
| Lineage | After the original publishes version 2, the remix still points at version 1; the remix's own publication names Alice's exact version and label; a remix of that remix points at Bob's version |
| Missing remix source | `404` for mismatched and unknown pairs, with no draft created |
| Unreadable remix source | `503` for an incompatible stored snapshot, with the draft insert rolled back |
| HTTP mutations | Publish `201` then `200` with identical bodies, non-owner `404`, guest remix `401` with nothing created, signed-in remix `201` |

Each publishing behavior was checked by temporarily breaking it and confirming
the database suite fails: removing the row lock, checking staleness before
retries, ignoring the publication ID on reads, skipping revalidation, dropping
the remix parent on remix or on publish, and not scoping the draft to its owner.

## Notes for other owners

These are outside this task's files and are left unchanged:

- `src/server/http/responses.ts`: `unavailable()` defaults to "Drafts are
  unavailable…". Publishing passes its own message for public reads.
- `src/server/db/draft-repository.ts`: its `Database` type, error-code helper
  and ISO timestamp SQL are private, so `version-repository.ts` repeats them.
  Exporting them from a shared module would remove the duplication.

## Limitations

- No public caching (decision 4).
- A stored snapshot that no longer parses under a future schema would answer
  `503` rather than be served; versioned migration of snapshots is future work.
