import { getAuth } from "@/server/auth/provider";
import { safeReturnPath } from "@/server/auth/return-path";

/** Signs out. POST only, from a same-origin form, so other sites can't trigger it. */
export async function POST(request: Request) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const allowed = new Set([url.origin, process.env.BETTER_AUTH_URL && new URL(process.env.BETTER_AUTH_URL).origin]);
  if (!origin || !allowed.has(origin)) {
    return Response.json(
      { ok: false, error: { code: "INVALID_INPUT", message: "Sign-out must come from this site." } },
      { status: 400, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const form = await request.formData().catch(() => null);
  const returnTo = safeReturnPath(form?.get("returnTo")?.toString());
  const headers = new Headers({ Location: new URL(returnTo, url).toString(), "Cache-Control": "private, no-store" });
  const auth = getAuth();
  if (auth) {
    try {
      const signedOut = await auth.api.signOut({ headers: request.headers, asResponse: true });
      for (const cookie of signedOut.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
    } catch {
      // Already signed out or session store unavailable: still leave the page.
    }
  }
  return new Response(null, { status: 303, headers });
}
