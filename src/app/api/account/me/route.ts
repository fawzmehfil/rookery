import { eq } from "drizzle-orm";
import { getOptionalPrincipal } from "@/server/auth/session";
import { getDatabase } from "@/server/db/client";
import { appUsers } from "@/server/db/schema";

const privateHeaders = { "Cache-Control": "private, no-store" };

/** Minimal account state for the app shell. Never returns emails or provider IDs. */
export async function GET(request: Request) {
  const lookup = await getOptionalPrincipal(request.headers);
  if (lookup.status !== "signed-in") return Response.json({ status: lookup.status }, { headers: privateHeaders });
  try {
    const [user] = await getDatabase().select({ displayName: appUsers.displayName })
      .from(appUsers).where(eq(appUsers.id, lookup.principal.userId)).limit(1);
    return Response.json(
      { status: "signed-in", userId: lookup.principal.userId, displayName: user?.displayName ?? "Rookery creator" },
      { headers: privateHeaders },
    );
  } catch {
    return Response.json({ status: "unavailable" }, { headers: privateHeaders });
  }
}
