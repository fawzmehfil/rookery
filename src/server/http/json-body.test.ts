// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { MAX_HOSTED_BODY_BYTES } from "@/features/hosted-variants/contracts";
import { readJsonBody } from "./json-body";

vi.mock("server-only", () => ({}));

const url = "https://rookery.example/api/drafts";

function jsonRequest(body: BodyInit | null) {
  return new Request(url, { method: "POST", body });
}

/** A chunked body with no Content-Length that records how much was pulled and whether it was cancelled. */
function endlessStream(chunkBytes: number) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.pulled += chunkBytes;
      controller.enqueue(new Uint8Array(chunkBytes).fill(0x20));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  const request = new Request(url, { method: "POST", body: stream, duplex: "half" } as RequestInit);
  return { request, state };
}

describe("readJsonBody", () => {
  it("parses a JSON body", async () => {
    expect(await readJsonBody(jsonRequest(JSON.stringify({ expectedRevision: 1 }))))
      .toEqual({ ok: true, data: { expectedRevision: 1 } });
  });

  it("accepts a body of exactly 1 MiB and rejects one byte more", async () => {
    const exact = JSON.stringify("a".repeat(MAX_HOSTED_BODY_BYTES - 2));
    expect(new TextEncoder().encode(exact).byteLength).toBe(MAX_HOSTED_BODY_BYTES);
    expect(await readJsonBody(jsonRequest(exact))).toMatchObject({ ok: true });

    const over = JSON.stringify("a".repeat(MAX_HOSTED_BODY_BYTES - 1));
    expect(await readJsonBody(jsonRequest(over)))
      .toMatchObject({ ok: false, error: { code: "PAYLOAD_TOO_LARGE" } });
  });

  it("counts bytes, not characters", async () => {
    // Each "é" is two UTF-8 bytes: 6 characters but 10 bytes with quotes.
    const body = JSON.stringify("éééé");
    expect(await readJsonBody(jsonRequest(body), 9)).toMatchObject({ ok: false, error: { code: "PAYLOAD_TOO_LARGE" } });
    expect(await readJsonBody(jsonRequest(body), 10)).toEqual({ ok: true, data: "éééé" });
  });

  it("stops reading and cancels a chunked body as soon as it passes the limit", async () => {
    const { request, state } = endlessStream(64);
    expect(await readJsonBody(request, 1_000)).toMatchObject({ ok: false, error: { code: "PAYLOAD_TOO_LARGE" } });
    expect(state.cancelled).toBe(true);
    // Only a few chunks past the limit were ever pulled (stream high-water mark).
    expect(state.pulled).toBeLessThan(1_000 + 64 * 4);
  });

  it("rejects an oversized declared Content-Length before reading the body", async () => {
    const getReader = vi.fn();
    const request = {
      headers: new Headers({ "content-length": String(MAX_HOSTED_BODY_BYTES + 1) }),
      body: { getReader },
    } as unknown as Request;
    expect(await readJsonBody(request)).toMatchObject({ ok: false, error: { code: "PAYLOAD_TOO_LARGE" } });
    expect(getReader).not.toHaveBeenCalled();
  });

  it.each([
    ["no body", null],
    ["an empty body", ""],
    ["whitespace", "   "],
    ["malformed JSON", "{\"expectedRevision\":"],
    ["invalid UTF-8", new Uint8Array([0x22, 0xff, 0x22])],
  ])("rejects %s as invalid input", async (_label, body) => {
    const result = await readJsonBody(jsonRequest(body));
    expect(result).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  });
});
