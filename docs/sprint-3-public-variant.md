# Sprint 3 public variant page and guest playtest

Task: S3-07 (#38) — Give every published version a stable public page with a
board preview, exact-version attribution and an immediately playable local game.
Branch: `ibrahim/sprint-3-public-variant`, based on `main` at `380ced5` (S3-05, #44).

The page reads the exact public projection through the S3-05 version
repository. No contract schema, API route, database table, migration or
dependency changed. Remix mutation UI, the draft dashboard, discovery,
profiles, version browsing and online play are out of scope.

## Route

`/variants/{publicationId}/versions/{versionId}`, the path built by
`publicVersionPath`. It is rendered on the server for every request and never
consults the session, so it works for signed-out visitors and while accounts
are unavailable.

| Link | Result |
| --- | --- |
| Published pair | `200`, the version page |
| Malformed IDs, unknown pair, or IDs from two different versions | `404` with the version-not-found page and `noindex`. Malformed IDs never reach storage. The API answers the same `404` for unknown and mismatched pairs on purpose, so the page does not tell them apart either. |
| Storage unavailable, or a stored record that fails the public schema | `200` with a retryable "can't be loaded right now" state and `noindex` |
| Unexpected render error | The segment's `error.tsx`, with the same retryable state |

There is no `loading.tsx` in this segment, so the `404` status is decided
before streaming starts.

## Files

| File | Purpose |
| --- | --- |
| `src/app/variants/[publicationId]/versions/[versionId]/page.tsx` | Server page and `generateMetadata` (title, description, canonical path, Open Graph). Calls `notFound()` for missing links. |
| `src/app/variants/[publicationId]/versions/[versionId]/not-found.tsx` | The 404 page. |
| `src/app/variants/[publicationId]/versions/[versionId]/error.tsx` | Error boundary with a retry. |
| `src/server/publishing/public-version-page.ts` | `loadPublicVersion(read, params)`, the pure data loader, and `loadPublicVersionPage`, the cached per-request loader that uses the PostgreSQL repository. |
| `src/features/public-variant/public-variant.tsx` | The client view: summary, lineage, board preview, objective, copy link, action slot and guest playtest. |
| `src/features/public-variant/public-shell.tsx` | Shared header and the not-found and unavailable states. |
| `src/features/public-variant/public-variant.module.css` | Styles, matching the playtest screen. |
| `src/features/local-playtest/local-playtest.tsx` | Adds optional `returnLabel` and `badge` props. The editor keeps its defaults. |
| `e2e/public-variant.spec.ts`, `e2e/published-versions.ts` | Browser tests and their database seed. |

## Design decisions

1. **Loader separate from the view.** `loadPublicVersion` takes a reader
   function, so tests run it with fixtures and failures. The view takes only a
   `PublishedVersion`, so component tests render it from
   `src/features/hosted-variants/fixtures.ts` without credentials or a database.
2. **Fail closed on private data.** The loader re-parses the record with the
   strict `publishedVersionSchema` and checks that both IDs match the link.
   An extra field, or a different record, becomes "unavailable" instead of
   being rendered. Page props hold only that parsed projection.
3. **Real 404s.** Missing links call `notFound()`, so crawlers and link
   checkers see a `404`. Storage outages are not `404`s: the link is still
   valid, so the page says so and offers a retry.
4. **Guest playtest in place.** Play this version builds a fresh session with
   `createLocalSession(structuredClone(version.variant))`, the same parse and
   validation boundary as the editor, and renders the existing `LocalPlaytest`.
   The page never uses the browser draft persistence hook, so the visitor's
   workshop draft in `localStorage` is never read or written. Back to variant
   page discards the session and returns focus to Play this version. Each play
   starts from the published position. If the current engine cannot start a
   stored version, the page explains why and stays put.
5. **Copy link from the visitor's own origin.** The copied URL uses
   `window.location.origin`, so a preview deployment copies its own link
   instead of the production origin. Metadata uses the canonical path with the
   layout's `metadataBase`. Without the Clipboard API the link field is
   selected for manual copying.
6. **Header account menu.** The header includes the existing `AccountMenu`, so
   a guest can sign in and return to the same exact-version page.

## Remix seam for S3-08

`PublicVariant` accepts an `actions` prop, rendered next to Play this version:

```tsx
// src/app/variants/[publicationId]/versions/[versionId]/page.tsx
return <PublicVariant version={loaded.version} actions={<RemixAction source={referenceOf(loaded.version)} />} />;
```

The page stays complete without it. The remix action owns its own
confirmation, pending, sign-in return and error states. The sign-in return
path is this page's own path, which `safeReturnPath` already accepts.
Attribution after the remixer publishes uses this page unchanged: the remix
page links `remixParent` with `publicVersionPath` and shows its stored creator
label.

## Verification

```sh
npm ci
npm run verify
npm run test:e2e
```

The published-version browser flow needs a migrated database (see
[database foundation](database-foundation.md)). Set `DATABASE_URL` and
`ROOKERY_DB_TEST_URL` to the same disposable database. The suite seeds two
test accounts, Alice's versions 1 and 2, and Bob's published
remix of version 1, then removes them afterwards:

```sh
docker compose --profile database up --wait postgres
export DATABASE_URL=postgres://rookery:rookery_local@127.0.0.1:54329/rookery
export ROOKERY_DB_TEST_URL="$DATABASE_URL"
npm run db:migrate
npm run build
npm run test:e2e -- e2e/public-variant.spec.ts
```

Without database configuration, as in CI, the seeded flow is skipped and the 404 and
unavailable states run instead. The seed inserts the rows a publish and remix
leave behind with the shared Drizzle schema, because the repository's
server-only modules cannot load in the Playwright process. Publishing and
remixing themselves are covered by the S3-05 database suite.

### Automated coverage

| File | Kind | Covers |
| --- | --- | --- |
| `src/features/public-variant/public-variant.test.tsx` | Component, fixtures | Title, creator, version, date, objective and starting board from a fake-client read; remix link to the exact parent and its creator; no lineage on originals; reach-target markers and legend; the action slot; a fresh playtest from the published rules, focus on return, a fresh position on replay, no change to the version or to `localStorage`; the displayed version's own rules; an engine start failure; keyboard play and return; copy link and its manual fallback; not-found and unavailable states |
| `src/server/publishing/public-version-page.test.ts` | Unit | Exact projection returned; malformed IDs never read storage; `NOT_FOUND` and `INVALID_INPUT` are not found; `UNAVAILABLE` and thrown reads are unavailable without leaking details; extra private fields and the wrong record are refused |
| `src/app/variants/[publicationId]/versions/[versionId]/page.test.tsx` | Unit | The page passes only the version to the view; not found throws the Next 404 from the page and metadata; unavailable renders a retry to the same path with `noindex`; metadata title, description and canonical path |
| `e2e/public-variant.spec.ts` | Browser, desktop and narrow | Always: malformed link `404` with `noindex`, then keyboard to the editor; unavailable state and retry when no database is configured. With a database: a clean signed-out browser sees the exact remix details, canonical link, no account or draft IDs in the HTML, and follows the parent link; a full First Flight win from the public page leaves the browser draft and the public API response unchanged after return and reload; keyboard play, return and copy; version 1 and its playtest are unchanged after version 2; unknown and mismatched pairs `404` |

Each component and loader behavior was checked by temporarily breaking it and
confirming a test fails: skipping the strict parse, linking the wrong parent
version, dropping focus return, rendering instead of `notFound()`, and reading
storage for malformed IDs.

### Evidence

Production build with the seeded test accounts:

- [Remix page, desktop](evidence/sprint-3/public-variant-remix-desktop.png)
- [Guest playtest, desktop](evidence/sprint-3/public-variant-guest-playtest-desktop.png)
- [Version 2 with targets, narrow](evidence/sprint-3/public-variant-version-2-narrow.png)
- [Mismatched link, 404](evidence/sprint-3/public-variant-not-found-desktop.png)

## Limitations

- The unavailable state answers `200` with `noindex`. An App Router page
  cannot set a `503` status after rendering.
- The playtest heading shows the rules' own name (`variant.name`), which can
  differ from a published title that was renamed in the draft.
- Responses are uncached, matching the public API (S3-05 decision 4).
