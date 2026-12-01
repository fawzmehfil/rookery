import "server-only";

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { getDatabase } from "@/server/db/client";
import { authAccounts, authSessions, authUsers, authVerifications } from "@/server/db/schema";
import { appUserForAuthUser } from "./accounts";

/**
 * Better Auth with GitHub sign-in. Everything here stays on the server: route
 * handlers and pages reach it only through src/server/auth/session.ts.
 */
function readConfig() {
  const env = process.env;
  const required = {
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    clientId: env.GITHUB_CLIENT_ID,
    clientSecret: env.GITHUB_CLIENT_SECRET,
    databaseUrl: env.DATABASE_URL,
  };
  if (Object.values(required).some((value) => !value)) return null;
  const allowlist = (env.ROOKERY_SIGNUP_ALLOWLIST ?? "")
    .split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
  return { ...(required as Record<keyof typeof required, string>), allowlist };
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
      github: { clientId: config.clientId, clientSecret: config.clientSecret },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh the expiry at most once a day
    },
    databaseHooks: {
      user: {
        create: {
          // Invite-only previews: when an allowlist is set, only listed
          // emails can create an account. Local development leaves it empty.
          before: async (user) => {
            if (config.allowlist.length === 0) return;
            if (!config.allowlist.includes(user.email.toLowerCase())) return false;
          },
        },
      },
    },
  });
}

type Auth = ReturnType<typeof createAuth>;
let cached: Auth | null | undefined;

/** The Better Auth instance, or null when auth is not configured. */
export function getAuth(): Auth | null {
  if (cached !== undefined) return cached;
  const config = readConfig();
  cached = config ? createAuth(config) : null;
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
