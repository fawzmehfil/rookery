// @vitest-environment node

import { firstFlightVariant, longWalkVariant } from "@rookery/rules/fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_HOSTED_BODY_BYTES, type HostedDraft } from "@/features/hosted-variants/contracts";
import { exampleGuestCreator, exampleOwnedDraft, exampleOwner } from "@/features/hosted-variants/fixtures";
import { setSessionResolver } from "@/server/auth/session";
import type { DraftRepository } from "@/server/db/repositories";
import { createDraftHandlers } from "./handlers";

vi.mock("server-only", () => ({}));

const origin = "https://rookery.example";
const id = exampleOwnedDraft.id;
const draft: HostedDraft = exampleOwnedDraft;
const notFound = { ok: false as const, error: { code: "NOT_FOUND" as const, message: "Record not found." } };

const repository = {
  list: vi.fn<DraftRepository["list"]>(),
  read: vi.fn<DraftRepository["read"]>(),
  create: vi.fn<DraftRepository["create"]>(),
  update: vi.fn<DraftRepository["update"]>(),
  delete: vi.fn<DraftRepository["delete"]>(),
};
const factory = vi.fn(() => repository as DraftRepository);
const handlers = createDraftHandlers({ repository: factory });

function request(path: string, method = "GET", body?: unknown, contentType = "application/json") {
  return new Request(`${origin}${path}`, {
    method,
    ...(body !== undefined && {
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": contentType },
    }),
  });
}

/** One call per operation, for checks that apply to every route. */
const operations = {
  list: () => handlers.list(request("/api/drafts")),
  create: () => handlers.create(request("/api/drafts", "POST", { title: "Draft", variant: firstFlightVariant })),
  read: () => handlers.read(request(`/api/drafts/${id}`), id),
  update: () => handlers.update(request(`/api/drafts/${id}`, "PATCH", { expectedRevision: 1, title: "Renamed" }), id),
  remove: () => handlers.remove(request(`/api/drafts/${id}`, "DELETE", { expectedRevision: 1 }), id),
};

async function expectFailure(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const body = await response.json();
  expect(body).toMatchObject({ ok: false, error: { code } });
  return body as { error: { issues?: { path: (string | number)[] }[]; message: string } };
}

function repositoryUntouched() {
  for (const method of Object.values(repository)) expect(method).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  setSessionResolver(async () => exampleOwner);
  repository.list.mockResolvedValue({ ok: true, data: { drafts: [], nextCursor: null } });
  repository.read.mockResolvedValue({ ok: true, data: draft });
  repository.create.mockResolvedValue({ ok: true, data: draft });
  repository.update.mockResolvedValue({ ok: true, data: { ...draft, revision: 2 } });
  repository.delete.mockResolvedValue({ ok: true, data: { id } });
});

afterEach(() => setSessionResolver(undefined));

describe("authentication", () => {
  it.each(Object.entries(operations))("answers a signed-out %s with 401 before touching storage", async (_name, call) => {
    setSessionResolver(async () => null);
    await expectFailure(await call(), 401, "UNAUTHENTICATED");
    expect(factory).not.toHaveBeenCalled();
  });

  it.each(Object.entries(operations))("answers %s with 503 when accounts are unavailable", async (_name, call) => {
    setSessionResolver(async () => { throw new Error("auth database down"); });
    const body = await expectFailure(await call(), 503, "UNAVAILABLE");
    expect(JSON.stringify(body)).not.toContain("auth database down");
    expect(factory).not.toHaveBeenCalled();
  });

  it("passes the session principal to the repository, never a request-supplied owner", async () => {
    setSessionResolver(async () => exampleGuestCreator);
    await operations.create();
    await operations.read();
    expect(repository.create).toHaveBeenCalledWith(exampleGuestCreator, expect.anything());
    expect(repository.read).toHaveBeenCalledWith(exampleGuestCreator, id);
  });
});

describe("successful responses", () => {
  it("lists with the parsed cursor", async () => {
    const after = "40000000-0000-4000-8000-000000000009";
    const response = await handlers.list(request(`/api/drafts?after=${after}`));
    expect(response.status).toBe(200);
    expect(repository.list).toHaveBeenCalledWith(exampleOwner, { after });
    expect(await response.json()).toEqual({ ok: true, data: { drafts: [], nextCursor: null } });
  });

  it.each([
    ["schema version 1", firstFlightVariant],
    ["schema version 2", longWalkVariant],
  ])("creates a %s draft with 201", async (_label, variant) => {
    const response = await handlers.create(request("/api/drafts", "POST", { title: " Mine ", variant }));
    expect(response.status).toBe(201);
    expect(repository.create).toHaveBeenCalledWith(exampleOwner, {
      title: "Mine", variant: expect.objectContaining({ schemaVersion: variant.schemaVersion }),
    });
    expect(await response.json()).toEqual({ ok: true, data: draft });
  });

  it.each([
    ["read", operations.read, { ok: true, data: draft }],
    ["update", operations.update, { ok: true, data: { ...draft, revision: 2 } }],
    ["remove", operations.remove, { ok: true, data: { id } }],
  ])("returns 200 for %s", async (_name, call, expected) => {
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(expected);
  });
});

describe("input validation", () => {
  it.each([
    ["read", () => handlers.read(request("/api/drafts/nope"), "nope")],
    ["update", () => handlers.update(request("/api/drafts/nope", "PATCH", { expectedRevision: 1, title: "x" }), "nope")],
    ["remove", () => handlers.remove(request("/api/drafts/nope", "DELETE", { expectedRevision: 1 }), "nope")],
  ])("rejects a malformed ID for %s", async (_name, call) => {
    const body = await expectFailure(await call(), 400, "INVALID_INPUT");
    expect(body.error.issues?.[0].path).toEqual(["id"]);
    repositoryUntouched();
  });

  it.each([
    ["an unknown query parameter", "?owner=someone"],
    ["an unknown special query key", "?__proto__=unexpected"],
    ["a repeated cursor", "?after=40000000-0000-4000-8000-000000000001&after=40000000-0000-4000-8000-000000000002"],
    ["a malformed cursor", "?after=nope"],
    ["an empty cursor", "?after="],
  ])("rejects %s when listing", async (_label, search) => {
    await expectFailure(await handlers.list(request(`/api/drafts${search}`)), 400, "INVALID_INPUT");
    repositoryUntouched();
  });

  it.each([
    ["ownerId", { ownerId: exampleGuestCreator.userId }],
    ["revision", { revision: 5 }],
    ["id", { id }],
    ["publicationId", { publicationId: null }],
  ])("rejects a client-supplied %s on create", async (_field, extra) => {
    const body = { title: "Draft", variant: firstFlightVariant, ...extra };
    await expectFailure(await handlers.create(request("/api/drafts", "POST", body)), 400, "INVALID_INPUT");
    repositoryUntouched();
  });

  it("rejects unknown fields on update and delete", async () => {
    await expectFailure(await handlers.update(request(`/api/drafts/${id}`, "PATCH", {
      expectedRevision: 1, title: "x", ownerId: exampleGuestCreator.userId,
    }), id), 400, "INVALID_INPUT");
    await expectFailure(await handlers.remove(request(`/api/drafts/${id}`, "DELETE", {
      expectedRevision: 1, force: true,
    }), id), 400, "INVALID_INPUT");
    repositoryUntouched();
  });

  it("reports structurally invalid variants as 422 with request-rooted paths", async () => {
    const variant = { ...firstFlightVariant, board: { ...firstFlightVariant.board, ranks: 27 } };
    const body = await expectFailure(
      await handlers.create(request("/api/drafts", "POST", { title: "Draft", variant })), 422, "INVALID_VARIANT",
    );
    expect(body.error.issues?.map(({ path }) => path)).toContainEqual(["variant", "board", "ranks"]);
    repositoryUntouched();
  });

  it("passes semantic variant failures from the repository through as 422", async () => {
    repository.update.mockResolvedValue({
      ok: false,
      error: { code: "INVALID_VARIANT", message: "Fix the variant before continuing.", issues: [{ path: ["variant", "setup", 1, "at"], message: "Overlaps." }] },
    });
    const call = handlers.update(request(`/api/drafts/${id}`, "PATCH", { expectedRevision: 1, variant: firstFlightVariant }), id);
    const body = await expectFailure(await call, 422, "INVALID_VARIANT");
    expect(body.error.issues).toEqual([{ path: ["variant", "setup", 1, "at"], message: "Overlaps." }]);
  });

  it.each([
    ["an empty body", ""],
    ["malformed JSON", "{\"title\":"],
    ["a JSON array", "[]"],
  ])("rejects %s with 400", async (_label, body) => {
    await expectFailure(await handlers.create(request("/api/drafts", "POST", body)), 400, "INVALID_INPUT");
    repositoryUntouched();
  });

  it("requires a JSON body to delete", async () => {
    await expectFailure(await handlers.remove(request(`/api/drafts/${id}`, "DELETE"), id), 400, "INVALID_INPUT");
    repositoryUntouched();
  });

  it("rejects form media types before calling the authenticated create operation", async () => {
    const create = request("/api/drafts", "POST", { title: "Draft", variant: firstFlightVariant }, "text/plain");
    await expectFailure(await handlers.create(create), 400, "INVALID_INPUT");
    repositoryUntouched();
  });

  it("requires a title or variant to update", async () => {
    await expectFailure(
      await handlers.update(request(`/api/drafts/${id}`, "PATCH", { expectedRevision: 1 }), id), 400, "INVALID_INPUT",
    );
  });

  it("rejects bodies over 1 MiB with 413", async () => {
    const title = "a".repeat(MAX_HOSTED_BODY_BYTES);
    await expectFailure(await handlers.create(request("/api/drafts", "POST", { title, variant: firstFlightVariant })), 413, "PAYLOAD_TOO_LARGE");
    repositoryUntouched();
  });
});

describe("repository outcomes", () => {
  it.each([
    ["NOT_FOUND", 404], ["REVISION_CONFLICT", 409], ["UNAVAILABLE", 503],
  ] as const)("forwards %s as %i", async (code, status) => {
    repository.update.mockResolvedValue({ ok: false, error: { code, message: "Repository message" } });
    await expectFailure(await operations.update(), status, code);
  });

  it("answers another owner's draft exactly like a missing one", async () => {
    repository.read.mockResolvedValue(notFound);
    const foreign = await (await operations.read()).json();
    const missing = await (await handlers.read(request("/api/drafts/40000000-0000-4000-8000-0000000000ff"), "40000000-0000-4000-8000-0000000000ff")).json();
    expect(foreign).toEqual(missing);
  });

  it("hides unexpected repository errors behind a generic 503", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    repository.read.mockRejectedValue(new Error("password authentication failed for user rookery"));
    const body = await expectFailure(await operations.read(), 503, "UNAVAILABLE");
    expect(JSON.stringify(body)).not.toContain("password");
    expect(log.mock.calls.flat().join(" ")).not.toContain("password");
    log.mockRestore();
  });

  it("reports a repository that cannot be created as 503", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    factory.mockImplementationOnce(() => { throw new Error("DATABASE_URL is required"); });
    await expectFailure(await operations.list(), 503, "UNAVAILABLE");
    log.mockRestore();
  });
});
