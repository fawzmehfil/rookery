import { getAuth } from "@/server/auth/provider";
import { failureResponse } from "@/server/auth/session";

export async function GET(request: Request) {
  const auth = getAuth();
  if (!auth) {
    return failureResponse({ ok: false, error: { code: "UNAVAILABLE", message: "Accounts are unavailable right now." } });
  }
  return auth.handler(request);
}
