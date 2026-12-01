import { describe, expect, it } from "vitest";
import { safeReturnPath } from "./return-path";

describe("safeReturnPath", () => {
  it("keeps internal paths with query and hash", () => {
    expect(safeReturnPath("/variants/a/versions/b?tab=play#top")).toBe("/variants/a/versions/b?tab=play#top");
    expect(safeReturnPath("/editor")).toBe("/editor");
  });

  it.each([
    null, undefined, "", "https://evil.example", "//evil.example", "/\\evil.example",
    "\\\\evil.example", "javascript:alert(1)", "/\t/evil.example", "editor",
  ])("falls back for %s", (raw) => {
    expect(safeReturnPath(raw)).toBe("/");
  });
});
