// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HostedResult, PublishedVersion } from "@/features/hosted-variants/contracts";
import { examplePublishedRemix, exampleVersions, referenceOf } from "@/features/hosted-variants/fixtures";
import { loadPublicVersion, type PublicVersionReader } from "./public-version-page";

vi.mock("server-only", () => ({}));

const version = examplePublishedRemix;
const ref = referenceOf(version);
const failure = (code: "NOT_FOUND" | "INVALID_INPUT" | "UNAVAILABLE"): HostedResult<PublishedVersion> =>
  ({ ok: false, error: { code, message: "Failed." } });

let read: ReturnType<typeof vi.fn<PublicVersionReader>>;

beforeEach(() => {
  read = vi.fn<PublicVersionReader>(async () => ({ ok: true, data: structuredClone(version) }));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("loadPublicVersion", () => {
  it("returns the exact public projection for a matching pair", async () => {
    expect(await loadPublicVersion(read, ref)).toEqual({ status: "found", version });
    expect(read).toHaveBeenCalledWith(ref);
  });

  it.each([
    ["a malformed publication ID", { ...ref, publicationId: "not-a-uuid" }],
    ["a malformed version ID", { ...ref, versionId: "not-a-uuid" }],
    ["empty IDs", { publicationId: "", versionId: "" }],
  ])("treats %s as not found without reading storage", async (_name, params) => {
    expect(await loadPublicVersion(read, params)).toEqual({ status: "not-found" });
    expect(read).not.toHaveBeenCalled();
  });

  it.each(["NOT_FOUND", "INVALID_INPUT"] as const)("treats %s as not found", async (code) => {
    read.mockResolvedValueOnce(failure(code));
    expect(await loadPublicVersion(read, ref)).toEqual({ status: "not-found" });
  });

  it("reports unavailable storage as unavailable", async () => {
    read.mockResolvedValueOnce(failure("UNAVAILABLE"));
    expect(await loadPublicVersion(read, ref)).toEqual({ status: "unavailable" });
  });

  it("reports a thrown read as unavailable without exposing it", async () => {
    read.mockRejectedValueOnce(new Error("connect ECONNREFUSED 127.0.0.1:5432"));
    expect(await loadPublicVersion(read, ref)).toEqual({ status: "unavailable" });
    expect(console.error).toHaveBeenCalledWith("[public-variant] read failed unexpectedly");
  });

  it("never passes fields outside the public projection to the page", async () => {
    read.mockResolvedValueOnce({
      ok: true,
      data: { ...structuredClone(version), ownerId: "10000000-0000-4000-8000-000000000001" } as PublishedVersion,
    });
    expect(await loadPublicVersion(read, ref)).toEqual({ status: "unavailable" });
  });

  it("refuses a record that is not the requested version", async () => {
    read.mockResolvedValueOnce({ ok: true, data: structuredClone(exampleVersions[0]) });
    expect(await loadPublicVersion(read, ref)).toEqual({ status: "unavailable" });
  });
});
