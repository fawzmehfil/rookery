import "server-only";

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { getDatabase } from "@/server/db/client";
import { authAccounts, authSessions, authUsers, authVerifications } from "@/server/db/schema";
import { appUserForAuthUser } from "./accounts";

export function configuredAuthOrigin(): string | null {
  const value = process.env.BETTER_AUTH_URL;
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return url.protocol === "https:" || (url.protocol === "http:" && loopback) ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Better Auth with GitHub sign-in. Everything here stays on the server: route
 * handlers and pages reach it only through src/server/auth/session.ts.
 */
function readConfig() {
  const env = process.env;
  const required = {
    secret: env.BETTER_AUTH_SECRET,
    baseURL: configuredAuthOrigin(),
    clientId: env.GITHUB_CLIENT_ID,
    clientSecret: env.GITHUB_CLIENT_SECRET,
    databaseUrl: env.DATABASE_URL,
  };
  if (!required.baseURL || !required.secret || required.secret.length < 32 ||
      !required.clientId || !required.clientSecret || !required.databaseUrl) return null;
  const allowlist = (env.ROOKERY_SIGNUP_ALLOWLIST ?? "")
    .split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
  return { secret: required.secret, baseURL: required.baseURL, clientId: required.clientId, clientSecret: required.clientSecret, allowlist };
}

function createAuth(config: NonNullable<ReturnType<typeof readConfig>>) {
  return betterAuth({
    appName: "Rookery",
    secret: config.secret,
    baseURL: config.baseURL,
    basePath: "/api/auth",
    database: drizzleAdapter(getDatabase(), {
      provider: "pg",
      schema: { user: authUsers, session: authSessions, account: authAccounts, verification: authVerifications },
    }),
    socialProviders: {
      github: {
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        requireEmailVerification: true,
      },
    },
    account: { accountLinking: { enabled: false } },
    onAPIError: { errorURL: new URL("/?account=sign-in-failed", config.baseURL).href },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      disableSessionRefresh: true, // Server-side lookups do not propagate refreshed cookies.
    },
    databaseHooks: {
      user: {
        create: {
          // Only a verified, invited email can create an account.
          before: async (user) => {
            if (!user.emailVerified || !config.allowlist.includes(user.email.toLowerCase())) return false;
          },
        },
      },
    },
  });
}

type Auth = ReturnType<typeof createAuth>;
let cached: Auth | null | undefined;

/** The Better Auth instance, or null when configuration is absent or invalid. */
export function getAuth(): Auth | null {
  if (cached !== undefined) return cached;
  const config = readConfig();
  try {
    cached = config ? createAuth(config) : null;
  } catch {
    cached = null;
  }
  return cached;
}

export class AuthUnavailableError extends Error {
  constructor() {
    super("Authentication is not configured.");
  }
}

/** Session resolver used by session.ts. Throws when auth is unavailable. */
export async function resolveBetterAuthSession(headers: Headers): Promise<{ userId: string } | null> {
  const auth = getAuth();
  if (!auth) throw new AuthUnavailableError();
  const session = await auth.api.getSession({ headers });
  if (!session) return null;
  const userId = await appUserForAuthUser(getDatabase(), session.user);
  return userId ? { userId } : null;
}
