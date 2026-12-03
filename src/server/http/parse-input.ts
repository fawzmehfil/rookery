import type { z } from "zod";
import type { HostedError, HostedResult } from "@/features/hosted-variants/contracts";
import { failure } from "./responses";

type IssuePath = NonNullable<HostedError["issues"]>[number]["path"];

export function toIssuePath(path: readonly PropertyKey[]): IssuePath {
  return path.map((segment) => typeof segment === "symbol" ? String(segment) : segment);
}

/**
 * Parses untrusted request input with a contract schema.
 *
 * Failures report every issue with a path rooted in the request (prefixed by
 * `rootPath`, such as `["id"]` for a route parameter). Failures that are all
 * inside `variant` are INVALID_VARIANT (422); anything else is INVALID_INPUT
 * (400), including unknown fields rejected by strict schemas.
 */
export function parseInput<T extends z.ZodType>(
  schema: T, value: unknown, rootPath: IssuePath = [],
): HostedResult<z.output<T>> {
  const result = schema.safeParse(value);
  if (result.success) return { ok: true, data: result.data };
  const { issues } = result.error;
  const invalidVariant = issues.length > 0 && issues.every(({ path }) => path[0] === "variant");
  return failure(
    invalidVariant ? "INVALID_VARIANT" : "INVALID_INPUT",
    invalidVariant ? "Fix the variant before continuing." : "Invalid request.",
    issues.map(({ path, message }) => ({ path: [...rootPath, ...toIssuePath(path)], message })),
  );
}
