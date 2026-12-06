import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
import { and, count, eq, inArray, isNotNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/server/db/schema";
import type { SeededAccount } from "./published-versions";

const { appUserIdentities, authAccounts, authSessions, authUsers, drafts } = schema;

export type TestAccounts = Awaited<ReturnType<typeof openTestAccounts>>;

/**
 * Signs seeded test accounts into a browser context without the identity
 * provider. It writes the rows a GitHub sign-in leaves behind for a made-up
 * identity, then sets the session cookie signed with the server's own
 * BETTER_AUTH_SECRET, so the app resolves the session exactly as it does for
 * a real one. Only for a disposable test database. `close` removes every row
 * it created.
 */
export async function openTestAccounts({ databaseUrl, secret, origin }: {
  databaseUrl: string;
  secret: string;
  origin: string;
}) {
  const connection = postgres(databaseUrl, { max: 2 });
  const db = drizzle(connection, { schema });
  const authUserIds: string[] = [];
  const subjects: string[] = [];

  return {
    /** Signs the account in for this context. The returned function ends that session on the server. */
    async signIn(context: BrowserContext, account: SeededAccount) {
      const authUserId = `e2e-${randomUUID()}`;
      const subject = `e2e-${randomUUID()}`;
      const token = randomBytes(24).toString("base64url");
      authUserIds.push(authUserId);
      subjects.push(subject);

      await db.insert(authUsers).values({
        id: authUserId, name: account.displayName, email: `${authUserId}@rookery.invalid`, emailVerified: true,
      });
      await db.insert(authAccounts).values({ id: randomUUID(), accountId: subject, providerId: "github", userId: authUserId });
      await db.insert(appUserIdentities).values({ issuer: "github", subject, appUserId: account.id });
      await db.insert(authSessions).values({
        id: randomUUID(), token, userId: authUserId, expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      });

      const signature = createHmac("sha256", secret).update(token).digest("base64");
      await context.addCookies([{
        name: "better-auth.session_token",
        value: encodeURIComponent(`${token}.${signature}`),
        url: origin,
        httpOnly: true,
        sameSite: "Lax",
      }]);
      return async function endSession() {
        await db.delete(authSessions).where(eq(authSessions.token, token));
      };
    },

    /** How many private remix drafts the account owns. */
    async remixDraftCount(account: SeededAccount) {
      const [row] = await db.select({ total: count() }).from(drafts)
        .where(and(eq(drafts.ownerId, account.id), isNotNull(drafts.remixParentVersionId)));
      return row.total;
    },

    async close() {
      if (subjects.length) await db.delete(appUserIdentities).where(inArray(appUserIdentities.subject, subjects));
      // Sessions and provider accounts cascade from the auth user.
      if (authUserIds.length) await db.delete(authUsers).where(inArray(authUsers.id, authUserIds));
      await connection.end();
    },
  };
}
