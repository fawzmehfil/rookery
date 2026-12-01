import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, expect, it } from "vitest";
import { appUserForAuthUser, provisionAppUser } from "../../src/server/auth/accounts";
import * as schema from "../../src/server/db/schema";

const { appUserIdentities, appUsers, authAccounts, authUsers } = schema;

const url = process.env.ROOKERY_DB_TEST_URL;
if (!url) throw new Error("Set ROOKERY_DB_TEST_URL to a migrated disposable PostgreSQL database.");

const connection = postgres(url, { max: 10 });
const database = drizzle(connection, { schema });
const createdUsers: string[] = [];
const createdAuthUsers: string[] = [];

afterAll(async () => {
  if (createdAuthUsers.length) await database.delete(authUsers).where(inArray(authUsers.id, createdAuthUsers));
  if (createdUsers.length) {
    await database.delete(appUserIdentities).where(inArray(appUserIdentities.appUserId, createdUsers));
    await database.delete(appUsers).where(inArray(appUsers.id, createdUsers));
  }
  await connection.end();
});

it("reuses one app user for retried and concurrent first sign-ins", async () => {
  const identity = { issuer: "test", subject: randomUUID(), profileName: "Ada" };
  const ids = await Promise.all(Array.from({ length: 8 }, () => provisionAppUser(database, identity)));
  createdUsers.push(...new Set(ids));
  expect(new Set(ids).size).toBe(1);
  expect(await provisionAppUser(database, identity)).toBe(ids[0]);

  const leftovers = await database.select({ id: appUsers.id }).from(appUsers)
    .leftJoin(appUserIdentities, eq(appUserIdentities.appUserId, appUsers.id))
    .where(eq(appUsers.displayName, "Ada"));
  // Losing attempts roll back their unused app users.
  expect(leftovers.filter(({ id }) => id !== ids[0]).length).toBe(0);
});

it("gives separate identities distinct app users", async () => {
  const a = await provisionAppUser(database, { issuer: "test", subject: randomUUID() });
  const b = await provisionAppUser(database, { issuer: "test", subject: randomUUID() });
  createdUsers.push(a, b);
  expect(a).not.toBe(b);
  const [row] = await database.select().from(appUsers).where(eq(appUsers.id, a));
  expect(row.displayName).toBe("Rookery creator");
});

it("maps a Better Auth user through its linked provider account", async () => {
  const authUserId = randomUUID();
  createdAuthUsers.push(authUserId);
  await database.insert(authUsers).values({ id: authUserId, name: "Grace", email: `${authUserId}@example.test` });
  expect(await appUserForAuthUser(database, { id: authUserId, name: "Grace" })).toBeNull();

  await database.insert(authAccounts).values({ id: randomUUID(), userId: authUserId, providerId: "github", accountId: randomUUID() });
  const first = await appUserForAuthUser(database, { id: authUserId, name: "Grace" });
  const again = await appUserForAuthUser(database, { id: authUserId, name: "Grace" });
  createdUsers.push(first!);
  expect(first).toBeTruthy();
  expect(again).toBe(first);
});
