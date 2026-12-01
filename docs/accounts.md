# Accounts and sessions

Creators sign in with GitHub through [Better Auth](https://www.better-auth.com).
Accounts are optional: with no auth configuration the guest editor, local
autosave and local playtest work exactly as before, and private routes answer
503.

## Choice and cost

Better Auth is open source and free. GitHub OAuth apps are free. Sessions,
accounts and identities live in our own PostgreSQL database, so there is no
hosted identity service or per-user cost.

## Session helper contract

Import from `src/server/auth/session.ts` in route handlers and server code.

| Helper | Returns |
| --- | --- |
| `getOptionalPrincipal(request.headers)` | `{ status: "signed-in", principal }`, `{ status: "signed-out" }` or `{ status: "unavailable" }` |
| `requirePrincipal(request.headers)` | `{ ok: true, principal }`, or a contract failure with code `UNAUTHENTICATED` or `UNAVAILABLE` |
| `failureResponse(failure)` | A JSON `Response` with the contract status (401, 503, …) and `Cache-Control: private, no-store` |

```ts
import { failureResponse, requirePrincipal } from "@/server/auth/session";

export async function GET(request: Request) {
  const auth = await requirePrincipal(request.headers);
  if (!auth.ok) return failureResponse(auth);
  // auth.principal.userId is the internal app_users UUID. Filter by it.
}
```

- **Signed out** (no cookie, expired, revoked or forged session): 401 `UNAUTHENTICATED`.
- **Unavailable** (auth not configured, provider or database failure): 503 `UNAVAILABLE`.
- **Signed in**: a frozen `Principal` with only `userId`. Emails, tokens and
  GitHub IDs never leave the server.

Tests can swap the provider with `setSessionResolver(async () => ({ userId }))`
or `async () => null`, and restore it with `setSessionResolver(undefined)`.
The server rejects resolver overrides outside the test environment.

## Account mapping

`app_user_identities` maps a provider namespace and subject (for GitHub,
`github` plus the numeric account ID) to one `app_users` UUID. Its primary key
on (issuer, subject) makes retried and concurrent first sign-ins reuse one app
user. A losing attempt rolls back its unused app user. The public display name
comes from the GitHub profile name, limited to 60 characters on one line,
or the neutral fallback "Rookery creator". It is never an email address.

Better Auth's own tables (`auth_users`, `auth_sessions`, `auth_accounts`,
`auth_verifications`) are private to the integration. Feature code uses the
`Principal`. The migration is `drizzle/0001_accounts_and_sessions.sql` and only
adds tables.

## Routes

| Route | Purpose |
| --- | --- |
| `GET /api/account/sign-in?returnTo=/path` | Starts GitHub sign-in, then returns to `returnTo`. Anything other than a same-site path falls back to `/`. |
| `POST /api/account/sign-out` | Form post with optional `returnTo`. Checks against `BETTER_AUTH_URL` and confirms server-side revocation before redirecting. An unavailable session store returns 503. |
| `GET /api/account/me` | `{ status }` plus `displayName` when signed in. Used by the header. |
| `GET /api/auth/callback/github` | The GitHub OAuth callback. Other SDK endpoints are internal. |

If sign-in cannot start, or GitHub returns an error, the user lands on
`/?account=sign-in-failed` (or `/?account=unavailable` when auth is not
configured). Sessions expire seven days after sign-in. Cookies are HttpOnly
and SameSite=Lax, and use the Secure flag on HTTPS.

## Local setup

1. Create a GitHub OAuth app (GitHub → Settings → Developer settings → OAuth
   Apps). Homepage `http://localhost:3000`. Callback
   `http://localhost:3000/api/auth/callback/github`.
2. Start the database and migrate it as in [database foundation](database-foundation.md).
3. Create `.env.local` (git-ignored) with `DATABASE_URL`,
   `BETTER_AUTH_URL=http://localhost:3000`, a random `BETTER_AUTH_SECRET`
   (`openssl rand -hex 32`), `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and
   `ROOKERY_SIGNUP_ALLOWLIST` with your verified GitHub email address.
4. `npm run dev`, then use **Sign in** in the home page header.

## Preview and test environments

- Each environment gets its own GitHub OAuth app, `BETTER_AUTH_SECRET` and
  database. A preview's callback is `https://<preview-host>/api/auth/callback/github`,
  and `BETTER_AUTH_URL` must equal that origin.
- Set `ROOKERY_SIGNUP_ALLOWLIST` to invite verified GitHub emails. Empty
  or unset lists close new registrations. Existing linked users with a
  verified GitHub email can still sign in. Provider account linking is disabled.
- Store all values in the deployment secret store. None use the
  `NEXT_PUBLIC_` prefix, so they never reach the browser.
- Automated tests use `setSessionResolver` and fixture IDs, not real GitHub accounts.

## Verification

- `npx vitest run src/server/auth src/features/account`: session helper, return
  path checks, display names and the header menu.
- `ROOKERY_DB_TEST_URL=… npm run db:smoke`: concurrent first sign-in reuses one
  app user, separate identities get separate users, and a Better Auth user maps
  through its linked GitHub account.
- Manual run with test credentials and seeded sessions: a valid session
  resolves to the same internal app user on refresh. Expired and invalid sessions are signed
  out. Sign-out clears cookies and the next lookup is signed out. A cross-site
  sign-out post returns 400. `returnTo=//evil.com` falls back to `/`. With no
  auth configured, `/api/account/me` reports unavailable, the callback
  returns 503, and `/` and `/editor` still load.
