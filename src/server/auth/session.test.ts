import { afterEach, describe, expect, it, vi } from "vitest";
import { failureResponse, getOptionalPrincipal, requirePrincipal, setSessionResolver } from "./session";

vi.mock("server-only", () => ({}));

const userId = "8f6d3f4e-2f5a-4d7b-9c1e-0a1b2c3d4e5f";
const headers = new Headers();

afterEach(() => setSessionResolver(undefined));

describe("session lookup", () => {
  it("reports unavailable when the provider cannot answer", async () => {
    setSessionResolver(async () => { throw new Error("not configured"); });
    expect(await getOptionalPrincipal(headers)).toEqual({ status: "unavailable" });
    const result = await requirePrincipal(headers);
    expect(result).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
  });

  it("reports signed out as 401", async () => {
    setSessionResolver(async () => null);
    const result = await requirePrincipal(headers);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const response = failureResponse(result);
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
  });

  it("returns a frozen principal for a signed-in user", async () => {
    setSessionResolver(async () => ({ userId }));
    const result = await requirePrincipal(headers);
    expect(result).toEqual({ ok: true, principal: { userId } });
    if (result.ok) expect(Object.isFrozen(result.principal)).toBe(true);
  });

  it("treats a failing provider or malformed ID as unavailable (503)", async () => {
    setSessionResolver(async () => { throw new Error("provider down"); });
    expect(await getOptionalPrincipal(headers)).toEqual({ status: "unavailable" });
    setSessionResolver(async () => ({ userId: "not-a-uuid" }));
    const result = await requirePrincipal(headers);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(failureResponse(result).status).toBe(503);
  });
});
