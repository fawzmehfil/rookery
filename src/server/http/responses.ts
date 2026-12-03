import "server-only";

import type { HostedError, HostedFailure, HostedResult } from "@/features/hosted-variants/contracts";
import { failureResponse } from "@/server/auth/session";

/**
 * Shared response helpers for hosted JSON route handlers (drafts, publishing).
 *
 * Every response is private and uncached. Failures keep the contract envelope
 * and status mapping owned by `failureResponse` in src/server/auth/session.ts.
 */
export const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store" } as const;

export { failureResponse };

export function failure(
  code: HostedError["code"], message: string, issues?: HostedError["issues"],
): HostedFailure {
  return { ok: false, error: issues ? { code, message, issues } : { code, message } };
}

/** Generic storage failure. Never includes driver, SQL or connection details. */
export function unavailable(message = "Drafts are unavailable right now. Try again later."): HostedFailure {
  return failure("UNAVAILABLE", message);
}

export function successResponse<T>(data: T, status = 200): Response {
  return Response.json({ ok: true, data }, { status, headers: PRIVATE_NO_STORE });
}

/** Sends a repository or parsing result with the given success status. */
export function resultResponse<T>(result: HostedResult<T>, successStatus = 200): Response {
  return result.ok ? successResponse(result.data, successStatus) : failureResponse(result);
}
