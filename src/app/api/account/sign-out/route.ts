import { configuredAuthOrigin, getAuth } from "@/server/auth/provider";
import { safeReturnPath } from "@/server/auth/return-path";
import { failureResponse } from "@/server/auth/session";

function unavailable() {
  return failureResponse({
    ok: false,
    error: { code: "UNAVAILABLE", message: "Sign-out could not be confirmed. Please try again." },
  });
}

/** Signs out. POST only, from a same-origin form, so other sites can't trigger it. */
export async function POST(request: Request) {
  const authOrigin = configuredAuthOrigin();
  if (!authOrigin) return unavailable();
  const origin = request.headers.get("origin");
  if (origin !== authOrigin) {
    return failureResponse({
      ok: false, error: { code: "INVALID_INPUT", message: "Sign-out must come from this site." },
    });
  }

  const form = await request.formData().catch(() => null);
  const returnTo = safeReturnPath(form?.get("returnTo")?.toString());
  const headers = new Headers({ Location: new URL(returnTo, authOrigin).href, "Cache-Control": "private, no-store" });
  const auth = getAuth();
  if (!auth) return unavailable();
  try {
    // The SDK's signOut clears the cookie even if deletion fails. Revoke a
    // verified active session first so a successful response confirms revocation.
    const session = await auth.api.getSession({ headers: request.headers });
    if (session) {
      const revoked = await auth.api.revokeSession({
        headers: request.headers, body: { token: session.session.token }, returnHeaders: true,
      });
      if (!revoked.response.status) return unavailable();
      for (const cookie of revoked.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
    } else {
      const cleared = await auth.api.signOut({ headers: request.headers, asResponse: true });
      if (!cleared.ok) return unavailable();
      for (const cookie of cleared.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
    }
  } catch {
    return unavailable();
  }
  return new Response(null, { status: 303, headers });
}
