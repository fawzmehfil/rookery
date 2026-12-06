# Sprint 3 remix entry, sign-in return and draft handoff

Task: S3-08 (#39) — Let a visitor turn a specific public version into their own
private editable draft with clear source attribution.
Branch: `ibrahim/sprint-3-remix-flow`, based on `main` at `2d78658` (S3-06, #45).

The flow connects three finished pieces: the exact-version page (S3-07), the
remix endpoint (S3-05) and the account editor (S3-06). No contract schema, API
route, database table, migration or dependency changed.

## Flow

1. Every exact-version page shows **Remix this version** next to Play this
   version. It opens a panel that says the title and rules are copied into a
   new draft, that the draft is private until published, and that the
   published remix credits this exact version.
2. A signed-out visitor gets **Sign in to remix**, which links to
   `/api/account/sign-in?returnTo=` this page's own path. After sign-in they
   land on the same exact-version page. Nothing is created on arrival: there is
   no auto-submit and no query flag, so they open the panel and confirm.
3. A signed-in visitor gets **Cancel** (focused) and **Create private remix**.
   Confirming sends one `POST …/remix`.
4. On success the page navigates to `/editor/drafts/{id}` with the returned
   draft ID. The panel keeps an **Open your remix draft** link to that same
   draft in case navigation fails.
5. The account editor shows "Remixed from {title}, version {n} by {creator}",
   linked to the exact source version. Saving and publishing stay with the
   editor. After the remixer publishes, the S3-07 page shows the lineage.

## Files

| File | Purpose |
| --- | --- |
| `src/features/public-variant/remix-action.tsx` | `RemixAction`: the button, panel, account check, single request, handoff and failure states. |
| `src/app/variants/[publicationId]/versions/[versionId]/page.tsx` | Passes `<RemixAction version={…} />` into the page's `actions` slot. |
| `src/features/hosted-variants/remix-source.tsx` | `RemixSource`: the editor's attribution line. Reads the public version to name it, and keeps a neutral link if that read fails. |
| `src/features/hosted-variants/account-editor.tsx` | Uses `RemixSource` in place of the fixed "the original public version" link. |
| `src/features/public-variant/public-variant.module.css` | Panel styles. |
| `e2e/remix-flow.spec.ts`, `e2e/test-accounts.ts` | Live browser flow and its signed-in test sessions. |
| `e2e/published-versions.ts` | Exposes the seeded accounts and removes versions published during a test. |

## Design decisions

1. **One request per confirmation.** The endpoint creates a new draft on every
   call, so a duplicate request means a duplicate draft. A ref lock blocks
   repeat activation while pending, and stays locked after success. Pending
   controls use `aria-disabled` so keyboard focus is not lost.
2. **Every unconfirmed result is treated as uncertain.** The HTTP client
   reports a `503`, a dropped connection and an unreadable response as the same
   `UNAVAILABLE`, and only the first is certain to have created nothing. The
   panel says the draft may already exist and puts **Check Account drafts**
   (new tab, so the source page stays) ahead of **Try again**. Try again
   returns to the confirmation step and never sends a request itself.
3. **Definite failures say so.** Signed out or expired: no draft was created,
   with a sign-in link back to this page. Source no longer available: no
   retry. Any other rejection shows the server's own message, which covers the
   endpoint's same-origin check on a deployment whose origin differs from
   `BETTER_AUTH_URL`.
4. **The source page is never replaced.** All states render inside the panel.
   The title, board, Play this version and the link stay in place.
5. **Its own confirmation panel.** The shared `ConfirmChange` is worded for
   replacing editor content, so the panel has its own controls. Focus moves to
   the first safe control of each state and back to Remix this version on
   close.
6. **Account state comes from `/api/account/me`**, as in the header. If
   accounts can't be reached, the panel says so, offers Check again, and never
   sends a remix request.
7. **Attribution uses the returned parent.** The success message names the
   source only when the returned `remixParent` matches this page. The editor
   names the source from the public read of that same reference.

## Verification

```sh
npm ci
npm run verify
npm run test:e2e
```

The live browser flow needs a migrated disposable database and account
configuration (see [database foundation](database-foundation.md) and
[accounts](accounts.md)). It signs in the seeded test accounts by writing the
session rows a sign-in leaves behind and setting a cookie signed with the same
`BETTER_AUTH_SECRET` the server uses. No GitHub account or real credential is
involved: the GitHub values only need to be present.

```sh
docker compose --profile database up --wait postgres
export DATABASE_URL=postgres://rookery:rookery_local@127.0.0.1:54329/rookery
export ROOKERY_DB_TEST_URL="$DATABASE_URL"
export BETTER_AUTH_URL=http://127.0.0.1:3200
export BETTER_AUTH_SECRET="$(openssl rand -hex 32)"
export GITHUB_CLIENT_ID=e2e-not-a-real-client GITHUB_CLIENT_SECRET=e2e-not-a-real-secret
npm run db:migrate
npm run build
npm run test:e2e -- e2e/remix-flow.spec.ts
```

Stop any server already on port 3200 first, so Playwright starts one with
these values. Without all of `ROOKERY_DB_TEST_URL`, `BETTER_AUTH_URL` and
`BETTER_AUTH_SECRET`, as in CI, the live flow is skipped. The suite removes
every row it creates.

### Automated coverage

| File | Kind | Covers |
| --- | --- | --- |
| `src/features/public-variant/remix-action.test.tsx` | Component, one fake with a guest, Alice and Bob | Visible action and what it explains; guest sign-in link with this page as the return path and nothing created; nothing created on arrival when signed in; focus on Cancel and back on close; keyboard-only confirmation; Bob's private draft with Alice's exact source, invisible to Alice and guests, original unchanged; editor handoff by ID; pending state and one request on repeated activation; the created-draft link when navigation fails, with no second request possible; expired session; missing source without retry; uncertain outcome for a server failure and a network error, with retry only after a new confirmation; a rejected request's server message; unavailable accounts and Check again |
| `src/features/hosted-variants/hosted-editor.test.tsx` | Component | A remixed draft names its source title, version and creator with the exact link; the link survives a failed public read |
| `src/app/variants/[publicationId]/versions/[versionId]/page.test.tsx` | Unit | The page gives the remix action the loaded version and nothing else |
| `e2e/remix-flow.spec.ts` | Browser, live accounts, desktop and narrow | A guest's sign-in link starts provider sign-in with the return path, and after returning signed in nothing exists until a keyboard confirmation; Bob remixes Alice's version 1, edits, saves and publishes, a signed-out browser sees Bob's page credit and link Alice's exact version 1, Alice's versions 1 and 2 are unchanged, and Alice's own signed-in browser cannot list or open Bob's draft; repeated activation sends one request and creates one draft; a dropped request keeps the source page and creates one draft after a new confirmation; an ended session creates nothing; a missing version offers no retry |

Each behavior was checked by breaking it and confirming a test fails: removing
the request lock, resubmitting from Try again, returning to `/` after sign-in,
creating on arrival, unlocking after success, linking the wrong source, and
dropping the focus return.

### Evidence

Production build with seeded test accounts:

- [Confirmation, desktop](evidence/sprint-3/remix-confirmation-desktop.png)
- [Guest sign-in prompt, narrow](evidence/sprint-3/remix-guest-sign-in-narrow.png)
- [Uncertain outcome, narrow](evidence/sprint-3/remix-uncertain-outcome-narrow.png)
- [Created draft link, desktop](evidence/sprint-3/remix-created-desktop.png)
- [Source attribution in the account editor](evidence/sprint-3/remix-editor-attribution.png)

## Limitations

- The provider's own sign-in screens are not automated. The live test checks
  that the link starts provider sign-in with this page as the return path,
  then signs the test account in directly. Return-path handling itself is
  covered by the S3-03 tests.
- The live flow does not run in CI, which has no database or account
  configuration for browser tests. CI runs the component tests.
- Starting a playtest while a remix request is pending leaves the page view,
  so the result is not shown. The draft, if created, is in Account drafts.
- A deployment whose origin differs from `BETTER_AUTH_URL` rejects remix
  requests. The panel shows the server's message for it.
