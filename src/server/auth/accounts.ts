import { and, eq } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { appUserIdentities, appUsers, authAccounts } from "../db/schema";

// Accepts the app connection or a test connection built over the same schema.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Database = PgDatabase<PgQueryResultHKT, any>;

export type ProviderIdentity = {
  /** Provider namespace, such as "github". */
  issuer: string;
  /** Stable provider account ID. Never shown publicly. */
  subject: string;
  /** Untrusted provider profile name or login. */
  profileName?: string | null;
};

export const FALLBACK_DISPLAY_NAME = "Rookery creator";

/** Bounded, single-line public name. Falls back to a neutral label. */
export function displaySafeName(raw: string | null | undefined): string {
  const cleaned = (raw ?? "")
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.includes("@")) return FALLBACK_DISPLAY_NAME;
  return Array.from(cleaned).slice(0, 60).join("");
}

class IdentityTaken extends Error {}

/**
 * Returns the one app user ID for a provider identity, creating it on first
 * sign-in. Safe to call repeatedly and concurrently: the identity primary key
 * decides the winner, and a losing attempt rolls back its unused app user.
 */
export async function provisionAppUser(db: Database, identity: ProviderIdentity): Promise<string> {
  const key = and(eq(appUserIdentities.issuer, identity.issuer), eq(appUserIdentities.subject, identity.subject));
  const existing = await db.select({ id: appUserIdentities.appUserId }).from(appUserIdentities).where(key).limit(1);
  if (existing[0]) return existing[0].id;

  try {
    return await db.transaction(async (tx) => {
      const [user] = await tx.insert(appUsers)
        .values({ displayName: displaySafeName(identity.profileName) })
        .returning({ id: appUsers.id });
      const linked = await tx.insert(appUserIdentities)
        .values({ issuer: identity.issuer, subject: identity.subject, appUserId: user.id })
        .onConflictDoNothing()
        .returning({ id: appUserIdentities.appUserId });
      if (!linked[0]) throw new IdentityTaken();
      return user.id;
    });
  } catch (error) {
    if (!(error instanceof IdentityTaken)) throw error;
  }
  const winner = await db.select({ id: appUserIdentities.appUserId }).from(appUserIdentities).where(key).limit(1);
  if (!winner[0]) throw new Error("Identity mapping disappeared during provisioning.");
  return winner[0].id;
}

/**
 * Maps a Better Auth user to its app user through the linked provider account.
 * Returns null when the auth user has no linked account (treated as signed out).
 */
export async function appUserForAuthUser(
  db: Database,
  authUser: { id: string; name?: string | null },
): Promise<string | null> {
  const [account] = await db.select({ issuer: authAccounts.providerId, subject: authAccounts.accountId })
    .from(authAccounts)
    .where(eq(authAccounts.userId, authUser.id))
    .orderBy(authAccounts.createdAt)
    .limit(1);
  if (!account) return null;
  return provisionAppUser(db, { ...account, profileName: authUser.name });
}
