import { describe, expect, it } from "vitest";
import { displaySafeName, FALLBACK_DISPLAY_NAME } from "./accounts";

describe("displaySafeName", () => {
  it("keeps a normal name", () => expect(displaySafeName("Ada Lovelace")).toBe("Ada Lovelace"));
  it("collapses whitespace and strips control characters", () => {
    expect(displaySafeName("  Ada\n\t Lovelace‮ ")).toBe("Ada Lovelace");
  });
  it("bounds the length", () => expect(Array.from(displaySafeName("x".repeat(500)))).toHaveLength(60));
  it.each([null, undefined, "", "   ", "\u0000", "ada@example.com"])("falls back for %j", (raw) => {
    expect(displaySafeName(raw)).toBe(FALLBACK_DISPLAY_NAME);
  });
});
