import { getAuth } from "@/server/auth/provider";

// Better Auth's own endpoints, including the GitHub callback at
// /api/auth/callback/github. Answers 503 when auth is not configured.
async function handle(request: Request) {
  const auth = getAuth();
  if (!auth) {
    return Response.json(
      { ok: false, error: { code: "UNAVAILABLE", message: "Accounts are unavailable right now." } },
      { status: 503, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return auth.handler(request);
}

export { handle as GET, handle as POST };
