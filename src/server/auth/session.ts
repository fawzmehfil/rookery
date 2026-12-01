import type { HostedFailure, Principal } from "@/features/hosted-variants/contracts";
import { principalSchema } from "@/features/hosted-variants/contracts";

/**
 * Provider-independent session lookup for server route handlers.
 *
 * Route handlers only depend on this module. The auth provider plugs in a
 * `SessionResolver` that turns the incoming request headers into a verified
 * internal app user ID (or null when signed out). Until a resolver is
 * configured, every lookup reports "unavailable" so private routes answer 503
 * and guest features keep working.
 */
export type SessionLookup =
  | { status: "signed-in"; principal: Principal }
  | { status: "signed-out" }
  | { status: "unavailable" };

export type SessionResolver = (headers: Headers) => Promise<{ userId: string } | null>;

let resolver: SessionResolver | undefined;

/** Called once by the auth integration (or by a test) to plug in a provider. */
export function setSessionResolver(next: SessionResolver | undefined): void {
  resolver = next;
}

/** Use on pages and routes that work for guests but can show account state. */
export async function getOptionalPrincipal(headers: Headers): Promise<SessionLookup> {
  if (!resolver) return { status: "unavailable" };
  let resolved: { userId: string } | null;
  try {
    resolved = await resolver(headers);
  } catch {
    return { status: "unavailable" };
  }
  if (resolved === null) return { status: "signed-out" };
  const parsed = principalSchema.safeParse({ userId: resolved.userId });
  if (!parsed.success) return { status: "unavailable" };
  return { status: "signed-in", principal: Object.freeze(parsed.data) };
}

/** Use before any private operation. Fails with 401 or 503 in contract shape. */
export async function requirePrincipal(
  headers: Headers,
): Promise<{ ok: true; principal: Principal } | HostedFailure> {
  const lookup = await getOptionalPrincipal(headers);
  if (lookup.status === "signed-in") return { ok: true, principal: lookup.principal };
  if (lookup.status === "signed-out") {
    return { ok: false, error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } };
  }
  return { ok: false, error: { code: "UNAVAILABLE", message: "Accounts are unavailable right now." } };
}

const failureStatus: Record<HostedFailure["error"]["code"], number> = {
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  NOT_FOUND: 404,
  REVISION_CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  INVALID_VARIANT: 422,
  UNAVAILABLE: 503,
};

/** Turns a contract failure into a private, uncached JSON response. */
export function failureResponse(failure: HostedFailure): Response {
  return Response.json(failure, {
    status: failureStatus[failure.error.code],
    headers: { "Cache-Control": "private, no-store" },
  });
}
