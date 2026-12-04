// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import { createVersionRepository } from "./version-repository";

vi.mock("server-only", () => ({}));

const principal = { userId: "10000000-0000-4000-8000-000000000001" };
const draftId = "40000000-0000-4000-8000-000000000001";
const ref = {
  publicationId: "30000000-0000-4000-8000-000000000001",
  versionId: "20000000-0000-4000-8000-000000000001",
};

afterEach(() => vi.restoreAllMocks());

describe("version repository storage failures", () => {
  it("reports missing configuration as UNAVAILABLE without leaking the cause", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const repository = createVersionRepository(() => {
      throw new Error("DATABASE_URL is required for hosted variant persistence.");
    });
    const results = await Promise.all([
      repository.publish(principal, draftId, { expectedRevision: 1 }),
      repository.readPublic(ref),
      repository.remix(principal, ref),
    ]);
    for (const result of results) expect(result).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    expect(JSON.stringify(results)).not.toContain("DATABASE_URL");
    expect(log.mock.calls.flat().join(" ")).not.toContain("DATABASE_URL");
  });

  it("logs only the operation and database error code for query failures", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const driverError = Object.assign(new Error("connect ECONNREFUSED postgres://user:secret@db:5432"), {
      cause: { code: "ECONNREFUSED" },
    });
    const database = { select: () => { throw driverError; }, transaction: () => { throw driverError; } };
    const repository = createVersionRepository(database as never);

    expect(await repository.readPublic(ref)).toEqual({
      ok: false,
      error: { code: "UNAVAILABLE", message: "Published variants are unavailable right now. Try again later." },
    });
    expect(await repository.publish(principal, draftId, { expectedRevision: 1 }))
      .toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    expect(log).toHaveBeenCalledWith("[publishing] read failed (ECONNREFUSED)");
    expect(log).toHaveBeenCalledWith("[publishing] publish failed (ECONNREFUSED)");
  });

  it("validates input before touching storage", async () => {
    const select = vi.fn();
    const transaction = vi.fn();
    const repository = createVersionRepository({ select, transaction } as never);

    expect(await repository.publish(principal, "nope", { expectedRevision: 1 }))
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT", issues: [{ path: ["id"] }] } });
    expect(await repository.publish(principal, draftId, { expectedRevision: 0 }))
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(await repository.readPublic({ ...ref, versionId: "nope" }))
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT", issues: [{ path: ["versionId"] }] } });
    expect(await repository.remix(principal, { ...ref, extra: true } as never))
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(select).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });
});
