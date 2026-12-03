// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { failure, resultResponse, successResponse, unavailable } from "./responses";

vi.mock("server-only", () => ({}));

describe("hosted responses", () => {
  it("sends success envelopes privately with the requested status", async () => {
    const response = successResponse({ id: "a" }, 201);
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: true, data: { id: "a" } });
  });

  it.each([
    ["INVALID_INPUT", 400], ["UNAUTHENTICATED", 401], ["NOT_FOUND", 404], ["REVISION_CONFLICT", 409],
    ["PAYLOAD_TOO_LARGE", 413], ["INVALID_VARIANT", 422], ["UNAVAILABLE", 503],
  ] as const)("maps %s to %i with private caching", async (code, status) => {
    const response = resultResponse(failure(code, "Message"));
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: false, error: { code, message: "Message" } });
  });

  it("includes issues only when provided", () => {
    expect(failure("INVALID_INPUT", "Bad", [{ path: ["title"], message: "Too short" }]))
      .toEqual({ ok: false, error: { code: "INVALID_INPUT", message: "Bad", issues: [{ path: ["title"], message: "Too short" }] } });
  });

  it("describes unavailable storage generically", () => {
    expect(unavailable()).toEqual({
      ok: false, error: { code: "UNAVAILABLE", message: "Drafts are unavailable right now. Try again later." },
    });
  });
});
