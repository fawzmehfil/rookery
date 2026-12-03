import "server-only";

import { MAX_HOSTED_BODY_BYTES, type HostedResult } from "@/features/hosted-variants/contracts";
import { failure } from "./responses";

const tooLarge = (maxBytes: number) =>
  failure("PAYLOAD_TOO_LARGE", `The request body must be at most ${maxBytes} bytes.`);
const invalid = (message: string) => failure("INVALID_INPUT", message);

/**
 * Reads an application/json body while enforcing the byte limit as bytes arrive.
 *
 * A declared Content-Length over the limit is rejected before reading. The
 * limit is still enforced on the bytes actually read, so chunked or
 * mis-declared bodies stop (and the stream is cancelled) as soon as they pass
 * it. The body must be non-empty, valid UTF-8 and valid JSON.
 */
export async function readJsonBody(
  request: Request, maxBytes: number = MAX_HOSTED_BODY_BYTES,
): Promise<HostedResult<unknown>> {
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) {
    return tooLarge(maxBytes);
  }
  if (!request.body) return invalid("Send a JSON request body.");
  // Requiring a JSON media type keeps cookie-authenticated writes out of
  // browser form submissions and cross-origin requests that skip preflight.
  const mediaType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") return invalid("Use Content-Type: application/json.");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => undefined);
        return tooLarge(maxBytes);
      }
      chunks.push(value);
    }
  } catch {
    return invalid("The request body could not be read.");
  } finally {
    reader.releaseLock();
  }
  if (total === 0) return invalid("Send a JSON request body.");

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return invalid("The request body must be UTF-8 encoded JSON.");
  }
  try {
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return invalid("The request body must be valid JSON.");
  }
}
