// @vitest-environment node

import { firstFlightVariant, longWalkVariant } from "@rookery/rules/fixtures";
import { describe, expect, it, vi } from "vitest";
import {
  createDraftSchema, expectedRevisionSchema, recordIdSchema, updateDraftSchema,
} from "@/features/hosted-variants/contracts";
import { parseInput } from "./parse-input";

vi.mock("server-only", () => ({}));

describe("parseInput", () => {
  it("returns parsed data for both rules schema versions", () => {
    for (const variant of [firstFlightVariant, longWalkVariant]) {
      const result = parseInput(createDraftSchema, { title: "Draft", variant });
      expect(result).toMatchObject({ ok: true, data: { title: "Draft", variant: { schemaVersion: variant.schemaVersion } } });
    }
  });

  it("reports structural variant failures as INVALID_VARIANT with request-rooted paths", () => {
    const variant = { ...firstFlightVariant, board: { ...firstFlightVariant.board, files: 0 } };
    const result = parseInput(createDraftSchema, { title: "Draft", variant });
    expect(result).toMatchObject({ ok: false, error: { code: "INVALID_VARIANT" } });
    if (result.ok) return;
    expect(result.error.issues?.map(({ path }) => path)).toContainEqual(["variant", "board", "files"]);
  });

  it("rejects unknown owner and server-managed fields as INVALID_INPUT", () => {
    for (const extra of [{ ownerId: "10000000-0000-4000-8000-000000000002" }, { revision: 7 }, { id: "x" }]) {
      const result = parseInput(createDraftSchema, { title: "Draft", variant: firstFlightVariant, ...extra });
      expect(result).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    }
  });

  it("treats a mix of variant and other failures as INVALID_INPUT", () => {
    const result = parseInput(createDraftSchema, { title: "", variant: { schemaVersion: 9 } });
    expect(result).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    if (result.ok) return;
    const paths = result.error.issues?.map(({ path }) => path[0]);
    expect(paths).toEqual(expect.arrayContaining(["title", "variant"]));
  });

  it("requires a title or variant alongside the expected revision", () => {
    expect(parseInput(updateDraftSchema, { expectedRevision: 1 }))
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(parseInput(updateDraftSchema, { expectedRevision: 1, title: "Renamed" }))
      .toEqual({ ok: true, data: { expectedRevision: 1, title: "Renamed" } });
  });

  it.each([0, -1, 1.5, "1", 2 ** 31])("rejects expected revision %s", (expectedRevision) => {
    expect(parseInput(expectedRevisionSchema, { expectedRevision }))
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT", issues: [{ path: ["expectedRevision"] }] } });
  });

  it("prefixes route parameter issues with the root path", () => {
    expect(parseInput(recordIdSchema, "not-a-uuid", ["id"]))
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT", issues: [{ path: ["id"] }] } });
  });
});
