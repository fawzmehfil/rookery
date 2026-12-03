// @vitest-environment node

import { firstFlightVariant } from "@rookery/rules/fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDraftRepository } from "./draft-repository";

vi.mock("server-only", () => ({}));

const principal = { userId: "10000000-0000-4000-8000-000000000001" };
// Rules fixtures are deeply readonly; request inputs are plain JSON shapes.
const variant = structuredClone(firstFlightVariant) as never;
const id = "40000000-0000-4000-8000-000000000001";
const unavailable = {
  ok: false,
  error: { code: "UNAVAILABLE", message: "Drafts are unavailable right now. Try again later." },
};

afterEach(() => vi.restoreAllMocks());

describe("draft repository storage failures", () => {
  it("reports missing configuration as UNAVAILABLE without leaking the cause", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const repository = createDraftRepository(() => {
      throw new Error("DATABASE_URL is required for hosted variant persistence.");
    });
    const results = await Promise.all([
      repository.list(principal, {}),
      repository.read(principal, id),
      repository.create(principal, { title: "Draft", variant }),
      repository.update(principal, id, { expectedRevision: 1, title: "Renamed" }),
      repository.delete(principal, id, { expectedRevision: 1 }),
    ]);
    for (const result of results) expect(result).toEqual(unavailable);
    expect(log.mock.calls.flat().join(" ")).not.toContain("DATABASE_URL");
  });

  it("logs only the operation and database error code for query failures", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const driverError = Object.assign(new Error("connect ECONNREFUSED postgres://user:secret@db:5432"), {
      cause: { code: "ECONNREFUSED" },
    });
    const database = { select: () => { throw driverError; } };
    const repository = createDraftRepository(database as never);
    expect(await repository.read(principal, id)).toEqual(unavailable);
    expect(log).toHaveBeenCalledWith("[drafts] read failed (ECONNREFUSED)");
  });

  it("validates input before touching storage", async () => {
    const select = vi.fn();
    const repository = createDraftRepository({ select } as never);
    expect(await repository.read(principal, "nope")).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(await repository.create(principal, { title: "", variant }))
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(select).not.toHaveBeenCalled();
  });
});
