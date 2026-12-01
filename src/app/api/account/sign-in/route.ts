import { getAuth } from "@/server/auth/provider";
import { safeReturnPath } from "@/server/auth/return-path";

function returnHome(status: "unavailable" | "sign-in-failed") {
  return new Response(null, {
    status: 303,
    headers: { Location: `/?account=${status}`, "Cache-Control": "private, no-store" },
  });
}

/**
 * Starts GitHub sign-in. Link here with ?returnTo=/some/internal/path to come
 * back to that page afterwards. Unsafe return paths fall back to "/".
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const returnTo = safeReturnPath(url.searchParams.get("returnTo"));
  const auth = getAuth();
  if (!auth) return returnHome("unavailable");

  try {
    const started = await auth.api.signInSocial({
      body: {
        provider: "github",
        callbackURL: returnTo,
        errorCallbackURL: "/?account=sign-in-failed",
      },
      headers: request.headers,
      asResponse: true,
    });
    const { url: providerUrl } = (await started.clone().json()) as { url?: string };
    if (!started.ok || !providerUrl) throw new Error("Sign-in could not start.");
    const headers = new Headers({ Location: providerUrl, "Cache-Control": "private, no-store" });
    for (const cookie of started.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
    return new Response(null, { status: 303, headers });
  } catch {
    return returnHome("sign-in-failed");
  }
}
