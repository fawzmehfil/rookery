// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedResponses } from "@/features/hosted-variants/contracts";
import {
  exampleGuestCreator, exampleOwnedDraft, exampleOwner, examplePublishedRemix, referenceOf,
} from "@/features/hosted-variants/fixtures";
import { setSessionResolver } from "@/server/auth/session";
import type { VersionRepository } from "@/server/db/repositories";
import { createPublishingHandlers } from "./handlers";

vi.mock("server-only", () => ({}));

const origin = "https://rookery.example";
const draftId = exampleOwnedDraft.id;
const version = examplePublishedRemix;
const { publicationId, versionId } = referenceOf(version);
const remixDraft = { ...exampleOwnedDraft, id: "40000000-0000-4000-8000-000000000002", remixParent: { publicationId, versionId } };
const notFound = { ok: false as const, error: { code: "NOT_FOUND" as const, message: "Record not found." } };

const repository = {
  publish: vi.fn<VersionRepository["publish"]>(),
  readPublic: vi.fn<VersionRepository["readPublic"]>(),
  remix: vi.fn<VersionRepository["remix"]>(),
};
const factory = vi.fn(() => repository as VersionRepository);
const handlers = createPublishingHandlers({ repository: factory, trustedOrigin: () => origin });

function request(path: string, method = "GET", body?: unknown, contentType = "application/json") {
  return new Request(`${origin}${path}`, {
    method,
    ...(body !== undefined && {
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": contentType },
    }),
  });
}

const publishPath = `/api/drafts/${draftId}/publish`;
const versionPath = `/api/variants/${publicationId}/versions/${versionId}`;

/** The two routes that require a session. */
const privateOperations = {
  publish: () => handlers.publish(request(publishPath, "POST", { expectedRevision: 1 }), draftId),
  remix: () => handlers.remix(request(`${versionPath}/remix`, "POST"), publicationId, versionId),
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
  repository.publish.mockResolvedValue({ ok: true, data: { version, created: true } });
  repository.readPublic.mockResolvedValue({ ok: true, data: version });
  repository.remix.mockResolvedValue({ ok: true, data: remixDraft });
});

afterEach(() => setSessionResolver(undefined));

describe("authentication", () => {
  it.each(Object.entries(privateOperations))("answers a signed-out %s with 401 before touching storage", async (_name, call) => {
    setSessionResolver(async () => null);
    await expectFailure(await call(), 401, "UNAUTHENTICATED");
    expect(factory).not.toHaveBeenCalled();
  });

  it.each(Object.entries(privateOperations))("answers %s with 503 when accounts are unavailable", async (_name, call) => {
    setSessionResolver(async () => { throw new Error("auth database down"); });
    const body = await expectFailure(await call(), 503, "UNAVAILABLE");
    expect(JSON.stringify(body)).not.toContain("auth database down");
    repositoryUntouched();
  });

  it("asks a guest to sign in before checking the remix IDs", async () => {
    setSessionResolver(async () => null);
    await expectFailure(await handlers.remix(request("/x", "POST"), "nope", "nope"), 401, "UNAUTHENTICATED");
  });

  it("serves the public version without consulting the session", async () => {
    const resolver = vi.fn(async () => { throw new Error("auth database down"); });
    setSessionResolver(resolver);
    const response = await handlers.read(request(versionPath), publicationId, versionId);
    expect(response.status).toBe(200);
    expect(resolver).not.toHaveBeenCalled();
    expect(repository.readPublic).toHaveBeenCalledWith({ publicationId, versionId });
  });

  it("takes the principal from the session, never from the request", async () => {
    setSessionResolver(async () => exampleGuestCreator);
    await handlers.publish(request(publishPath, "POST", { expectedRevision: 1 }), draftId);
    await handlers.remix(request(`${versionPath}/remix`, "POST"), publicationId, versionId);
    expect(repository.publish).toHaveBeenCalledWith(exampleGuestCreator, draftId, { expectedRevision: 1 });
    expect(repository.remix).toHaveBeenCalledWith(exampleGuestCreator, { publicationId, versionId });
  });
});

describe("publish", () => {
  it("answers a new version with 201 and a retry with 200, both in the public shape", async () => {
    const created = await privateOperations.publish();
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("private, no-store");
    expect(hostedResponses.publishedVersion.parse(await created.json())).toEqual({ ok: true, data: version });

    repository.publish.mockResolvedValue({ ok: true, data: { version, created: false } });
    const retried = await privateOperations.publish();
    expect(retried.status).toBe(200);
    expect(await retried.json()).toEqual({ ok: true, data: version });
  });

  it("rejects a malformed draft ID at its route path", async () => {
    const body = await expectFailure(
      await handlers.publish(request("/api/drafts/nope/publish", "POST", { expectedRevision: 1 }), "nope"),
      400, "INVALID_INPUT",
    );
    expect(body.error.issues?.[0].path).toEqual(["id"]);
    repositoryUntouched();
  });

  it.each([
    ["no body", undefined, "application/json"],
    ["an empty body", "", "application/json"],
    ["malformed JSON", "{", "application/json"],
    ["a non-JSON content type", JSON.stringify({ expectedRevision: 1 }), "text/plain"],
    ["a missing revision", {}, "application/json"],
    ["a zero revision", { expectedRevision: 0 }, "application/json"],
    ["a fractional revision", { expectedRevision: 1.5 }, "application/json"],
    ["an unknown field", { expectedRevision: 1, versionNumber: 3 }, "application/json"],
  ])("rejects %s with 400", async (_label, body, contentType) => {
    await expectFailure(await handlers.publish(request(publishPath, "POST", body, contentType), draftId), 400, "INVALID_INPUT");
    repositoryUntouched();
  });

  it("rejects a body over 1 MiB with 413", async () => {
    const big = JSON.stringify({ expectedRevision: 1, pad: "x".repeat(1_048_576) });
    await expectFailure(await handlers.publish(request(publishPath, "POST", big), draftId), 413, "PAYLOAD_TOO_LARGE");
    repositoryUntouched();
  });

  it.each([
    ["NOT_FOUND", 404],
    ["REVISION_CONFLICT", 409],
    ["INVALID_VARIANT", 422],
    ["UNAVAILABLE", 503],
  ] as const)("passes a repository %s through as %i", async (code, status) => {
    repository.publish.mockResolvedValue({ ok: false, error: { code, message: "From storage." } });
    await expectFailure(await privateOperations.publish(), status, code);
  });
});

describe("public read", () => {
  it("returns the public version with 200", async () => {
    const response = await handlers.read(request(versionPath), publicationId, versionId);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(hostedResponses.publishedVersion.parse(await response.json())).toEqual({ ok: true, data: version });
  });

  it("rejects malformed IDs with 400 at their route paths", async () => {
    const body = await expectFailure(await handlers.read(request("/x"), "nope", "also-nope"), 400, "INVALID_INPUT");
    expect(body.error.issues?.map(({ path }) => path)).toEqual([["publicationId"], ["versionId"]]);
    repositoryUntouched();
  });

  it("passes a 404 through unchanged", async () => {
    repository.readPublic.mockResolvedValue(notFound);
    const response = await handlers.read(request(versionPath), publicationId, versionId);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(notFound);
  });

  it("hides unexpected errors behind 503", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    repository.readPublic.mockRejectedValue(new Error("password=secret"));
    const body = await expectFailure(await handlers.read(request(versionPath), publicationId, versionId), 503, "UNAVAILABLE");
    expect(JSON.stringify(body)).not.toContain("secret");
  });
});

describe("remix", () => {
  it("answers a new draft with 201", async () => {
    const response = await privateOperations.remix();
    expect(response.status).toBe(201);
    expect(hostedResponses.draft.parse(await response.json())).toEqual({ ok: true, data: remixDraft });
  });

  it("accepts a same-origin browser request without a body", async () => {
    const sent = new Request(`${origin}${versionPath}/remix`, {
      method: "POST",
      headers: { Origin: origin, "Sec-Fetch-Site": "same-origin" },
    });
    expect((await handlers.remix(sent, publicationId, versionId)).status).toBe(201);
  });

  it.each<HeadersInit>([
    { Origin: "https://other.rookery.example", "Sec-Fetch-Site": "same-site" },
    { Origin: "https://elsewhere.example" },
    { Origin: "null" },
    { "Sec-Fetch-Site": "cross-site" },
  ])("rejects a foreign browser request before creating a draft", async (headers) => {
    const sent = new Request(`${origin}${versionPath}/remix`, { method: "POST", headers });
    await expectFailure(await handlers.remix(sent, publicationId, versionId), 400, "INVALID_INPUT");
    repositoryUntouched();
  });

  it("rejects malformed IDs with 400", async () => {
    await expectFailure(await handlers.remix(request("/x", "POST"), publicationId, "nope"), 400, "INVALID_INPUT");
    repositoryUntouched();
  });

  it("passes a 404 through unchanged", async () => {
    repository.remix.mockResolvedValue(notFound);
    const response = await privateOperations.remix();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(notFound);
  });

  it("hides unexpected errors behind 503", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    repository.remix.mockRejectedValue(new Error("password=secret"));
    const body = await expectFailure(await privateOperations.remix(), 503, "UNAVAILABLE");
    expect(JSON.stringify(body)).not.toContain("secret");
  });
});
