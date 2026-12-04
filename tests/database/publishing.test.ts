import { randomUUID } from "node:crypto";
import { firstFlightVariant, longWalkVariant } from "@rookery/rules/fixtures";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createDraftSchema, ENGINE_COMPATIBILITY_VERSION, hostedResponses, publishedVersionSchema,
  type HostedDraft, type Principal, type PublishedVersion,
} from "../../src/features/hosted-variants/contracts";
import { setSessionResolver } from "../../src/server/auth/session";
import { createDraftRepository } from "../../src/server/db/draft-repository";
import * as schema from "../../src/server/db/schema";
import { createVersionRepository } from "../../src/server/db/version-repository";
import { createPublishingHandlers } from "../../src/server/publishing/handlers";

vi.mock("server-only", () => ({}));

const { appUsers, drafts, publications, publishedVersions } = schema;

const url = process.env.ROOKERY_DB_TEST_URL;
if (!url) throw new Error("Set ROOKERY_DB_TEST_URL to a migrated disposable PostgreSQL database.");

const connection = postgres(url, { max: 10 });
const database = drizzle(connection, { schema });
const draftsRepo = createDraftRepository(database);
const versions = createVersionRepository(database);
const origin = "https://rookery.example";
const handlers = createPublishingHandlers({ repository: () => versions, trustedOrigin: () => origin });

const alice: Principal = { userId: randomUUID() };
const bob: Principal = { userId: randomUUID() };
const carol: Principal = { userId: randomUUID() };
const dave: Principal = { userId: randomUUID() };
const names = new Map([[alice, "Alice Test"], [bob, "Bob Test"], [carol, "Carol Test"], [dave, "Dave Test"]]);
const users = [...names.keys()].map(({ userId }) => userId);

const notFound = { ok: false, error: { code: "NOT_FOUND", message: "Record not found." } };

beforeAll(async () => {
  await database.insert(appUsers).values([...names].map(([{ userId }, displayName]) => ({ id: userId, displayName })));
});

afterEach(() => setSessionResolver(undefined));

afterAll(async () => {
  const owned = await database.select({ id: publications.id }).from(publications)
    .where(inArray(publications.ownerId, users));
  const publicationIds = owned.map(({ id }) => id);
  // Drafts can point at versions, so they go first; versions and their
  // in-set remix parents are removed in one statement.
  await database.delete(drafts).where(inArray(drafts.ownerId, users));
  if (publicationIds.length) {
    await database.delete(publishedVersions).where(inArray(publishedVersions.publicationId, publicationIds));
    await database.delete(publications).where(inArray(publications.id, publicationIds));
  }
  await database.delete(appUsers).where(inArray(appUsers.id, users));
  await connection.end();
});

/** The variant as the shared schema stores it. */
const stored = (variant: unknown) => createDraftSchema.parse({ title: "x", variant }).variant;

async function createOwned(principal: Principal, title = "Draft", variant: unknown = firstFlightVariant) {
  const result = await draftsRepo.create(principal, { title, variant } as never);
  if (!result.ok) throw new Error(`Fixture draft was rejected: ${JSON.stringify(result.error)}`);
  return result.data;
}

async function save(principal: Principal, draft: HostedDraft, change: { title?: string; variant?: unknown }) {
  const result = await draftsRepo.update(principal, draft.id, { expectedRevision: draft.revision, ...change } as never);
  if (!result.ok) throw new Error(`Fixture save was rejected: ${JSON.stringify(result.error)}`);
  return result.data;
}

async function publish(principal: Principal, draftId: string, expectedRevision: number) {
  const result = await versions.publish(principal, draftId, { expectedRevision });
  if (!result.ok) throw new Error(`Fixture publish was rejected: ${JSON.stringify(result.error)}`);
  return result.data;
}

const refOf = (version: PublishedVersion) => ({ publicationId: version.publication.id, versionId: version.id });

async function publicationRowsFor(draftId: string) {
  return database.select().from(publications).where(eq(publications.sourceDraftId, draftId));
}

/**
 * A public payload has exactly the contract's fields, and no account IDs,
 * emails, source drafts or source revisions anywhere. (Piece placements carry
 * a rules-level `ownerId` such as "white"; that is game data, not an account.)
 */
function expectNoPrivateData(payload: unknown) {
  const body = payload as { data?: PublishedVersion } & PublishedVersion;
  const version = body.data ?? body;
  expect(Object.keys(version).sort()).toEqual([
    "engineVersion", "id", "publication", "publishedAt", "remixParent", "schemaVersion", "title", "variant",
    "versionNumber",
  ]);
  expect(Object.keys(version.publication).sort()).toEqual(["creator", "id"]);
  expect(Object.keys(version.publication.creator)).toEqual(["displayName"]);
  if (version.remixParent) {
    expect(Object.keys(version.remixParent).sort()).toEqual(["creator", "publicationId", "versionId"]);
  }

  const text = JSON.stringify(payload);
  for (const key of ["sourceRevision", "sourceDraftId", "userId", "email"]) expect(text).not.toContain(`"${key}"`);
  for (const userId of users) expect(text).not.toContain(userId);
  expect(text).not.toContain("@");
}

describe("publishing a draft", () => {
  it.each([
    ["schema version 1", firstFlightVariant],
    ["schema version 2", longWalkVariant],
  ])("publishes a %s revision as version 1 and returns the same snapshot on retry", async (_label, source) => {
    const draft = await createOwned(alice, "Original", source);
    const first = await publish(alice, draft.id, 1);

    expect(first.created).toBe(true);
    expect(publishedVersionSchema.parse(first.version)).toEqual(first.version);
    expect(first.version).toMatchObject({
      publication: { creator: { displayName: "Alice Test" } },
      versionNumber: 1,
      title: "Original",
      variant: stored(source),
      schemaVersion: source.schemaVersion,
      engineVersion: ENGINE_COMPATIBILITY_VERSION,
      remixParent: null,
    });
    expect(first.version.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expectNoPrivateData(first.version);

    expect(await draftsRepo.read(alice, draft.id))
      .toMatchObject({ ok: true, data: { publicationId: first.version.publication.id } });
    expect(await publish(alice, draft.id, 1)).toEqual({ version: first.version, created: false });
  });

  it("keeps returning a published revision's snapshot after newer edits and numbers newer revisions", async () => {
    const draft = await createOwned(alice, "Before");
    const v1 = await publish(alice, draft.id, 1);
    const renamed = await save(alice, draft, { title: "After" });

    expect(await publish(alice, draft.id, 1)).toEqual({ version: v1.version, created: false });

    const v2 = await publish(alice, draft.id, renamed.revision);
    expect(v2).toMatchObject({
      created: true,
      version: { versionNumber: 2, title: "After", publication: { id: v1.version.publication.id } },
    });
    expect(v2.version.id).not.toBe(v1.version.id);
    expect(await publicationRowsFor(draft.id)).toHaveLength(1);
  });

  it("rejects a stale or future revision that was never published with 409", async () => {
    const draft = await createOwned(alice);
    await save(alice, draft, { title: "Saved again" });
    const conflict = { ok: false, error: { code: "REVISION_CONFLICT" } };

    expect(await versions.publish(alice, draft.id, { expectedRevision: 1 })).toMatchObject(conflict);
    expect(await versions.publish(alice, draft.id, { expectedRevision: 3 })).toMatchObject(conflict);
    expect(await publicationRowsFor(draft.id)).toEqual([]);
  });

  it("converges racing publishes of the same revision on one snapshot", async () => {
    const draft = await createOwned(alice, "Race");
    const results = await Promise.all(Array.from({ length: 6 }, () =>
      versions.publish(alice, draft.id, { expectedRevision: 1 })));

    const successes = results.flatMap((result) => result.ok ? [result.data] : []);
    expect(successes).toHaveLength(6);
    expect(successes.filter(({ created }) => created)).toHaveLength(1);
    expect(new Set(successes.map(({ version }) => version.id)).size).toBe(1);

    const [publication] = await publicationRowsFor(draft.id);
    expect(await database.select().from(publishedVersions).where(eq(publishedVersions.publicationId, publication.id)))
      .toHaveLength(1);
  });

  it("lets a publish and a save of the same revision race without a lost or mismatched snapshot", async () => {
    const draft = await createOwned(alice, "Contested");
    const [published, saved] = await Promise.all([
      versions.publish(alice, draft.id, { expectedRevision: 1 }),
      draftsRepo.update(alice, draft.id, { expectedRevision: 1, title: "Edited" }),
    ]);

    expect(saved).toMatchObject({ ok: true, data: { revision: 2 } });
    // Whichever ran first, a successful publish captured revision 1 exactly.
    if (published.ok) expect(published.data.version).toMatchObject({ versionNumber: 1, title: "Contested" });
    else expect(published).toMatchObject({ ok: false, error: { code: "REVISION_CONFLICT" } });
  });

  it("hides another account's draft behind the same 404 as a missing one", async () => {
    const draft = await createOwned(alice);

    expect(await versions.publish(carol, draft.id, { expectedRevision: 1 })).toEqual(notFound);
    expect(await versions.publish(carol, randomUUID(), { expectedRevision: 1 })).toEqual(notFound);
    expect(await publicationRowsFor(draft.id)).toEqual([]);
  });

  it("revalidates the saved rules and publishes nothing when they are invalid", async () => {
    const variant = structuredClone(stored(firstFlightVariant));
    variant.setup[1] = { ...variant.setup[1], at: { ...variant.setup[0].at } };
    const [row] = await database.insert(drafts)
      .values({ ownerId: alice.userId, title: "Overlapping", variant })
      .returning({ id: drafts.id });

    const result = await versions.publish(alice, row.id, { expectedRevision: 1 });
    expect(result).toMatchObject({ ok: false, error: { code: "INVALID_VARIANT" } });
    if (!result.ok) {
      expect(result.error.issues?.length).toBeGreaterThan(0);
      for (const { path } of result.error.issues ?? []) expect(path[0]).toBe("variant");
    }
    expect(await publicationRowsFor(row.id)).toEqual([]);
  });

  it("records the creator label stored at publication time", async () => {
    const draft = await createOwned(dave, "Labels");
    const v1 = await publish(dave, draft.id, 1);
    await database.update(appUsers).set({ displayName: "Dave Renamed" }).where(eq(appUsers.id, dave.userId));
    const saved = await save(dave, draft, { title: "Labels 2" });
    const v2 = await publish(dave, draft.id, saved.revision);

    expect(await versions.readPublic(refOf(v1.version)))
      .toMatchObject({ ok: true, data: { publication: { creator: { displayName: "Dave Test" } } } });
    expect(v2.version.publication.creator.displayName).toBe("Dave Renamed");
  });
});

describe("reading an exact public version", () => {
  it("keeps version 1 identical after a later publication, rename and deletion of the draft", async () => {
    const draft = await createOwned(alice, "Durable", longWalkVariant);
    const v1 = await publish(alice, draft.id, 1);
    const changed = await save(alice, draft, {
      title: "Durable, renamed",
      variant: { ...draft.variant, setup: [...draft.variant.setup].reverse() },
    });
    const v2 = await publish(alice, draft.id, changed.revision);
    expect(await draftsRepo.delete(alice, draft.id, { expectedRevision: changed.revision })).toMatchObject({ ok: true });

    expect(await versions.readPublic(refOf(v1.version))).toEqual({ ok: true, data: v1.version });
    expect(await versions.readPublic(refOf(v2.version))).toEqual({ ok: true, data: v2.version });
    expect(await publicationRowsFor(draft.id)).toHaveLength(1);
  });

  it("answers a mismatched pair and an unknown version with the same 404", async () => {
    const mine = await publish(alice, (await createOwned(alice)).id, 1);
    const theirs = await publish(bob, (await createOwned(bob)).id, 1);

    expect(await versions.readPublic({ publicationId: mine.version.publication.id, versionId: theirs.version.id }))
      .toEqual(notFound);
    expect(await versions.readPublic({ publicationId: randomUUID(), versionId: mine.version.id })).toEqual(notFound);
    expect(await versions.readPublic({ publicationId: mine.version.publication.id, versionId: randomUUID() }))
      .toEqual(notFound);
  });

  it("serves guests over HTTP with only public fields, even while accounts are unavailable", async () => {
    const { version } = await publish(alice, (await createOwned(alice, "Public")).id, 1);
    const path = `/api/variants/${version.publication.id}/versions/${version.id}`;

    for (const resolver of [async () => null, async () => { throw new Error("auth down"); }]) {
      setSessionResolver(resolver);
      const response = await handlers.read(new Request(`${origin}${path}`), version.publication.id, version.id);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const body = await response.json();
      expect(hostedResponses.publishedVersion.parse(body)).toEqual({ ok: true, data: version });
      expectNoPrivateData(body);
    }

    const mismatched = await handlers.read(new Request(`${origin}/x`), randomUUID(), version.id);
    expect(mismatched.status).toBe(404);
    expect(await mismatched.json()).toEqual(notFound);
  });
});

describe("remixing an exact version", () => {
  it("copies the version into a new private draft for the remixer and leaves the original intact", async () => {
    const original = await publish(alice, (await createOwned(alice, "Source", longWalkVariant)).id, 1);
    const result = await versions.remix(bob, refOf(original.version));

    expect(result).toMatchObject({
      ok: true,
      data: {
        title: "Source",
        revision: 1,
        variant: original.version.variant,
        publicationId: null,
        remixParent: refOf(original.version),
      },
    });
    if (!result.ok) return;
    expect(await draftsRepo.read(bob, result.data.id)).toEqual({ ok: true, data: result.data });
    expect(await draftsRepo.read(alice, result.data.id)).toEqual(notFound);
    expect(await publicationRowsFor(result.data.id)).toEqual([]);
    expect(await versions.readPublic(refOf(original.version))).toEqual({ ok: true, data: original.version });
  });

  it("keeps the exact parent and attribution after the original publishes newer versions", async () => {
    const source = await createOwned(alice, "Lineage");
    const v1 = await publish(alice, source.id, 1);
    const remix = await versions.remix(bob, refOf(v1.version));
    if (!remix.ok) throw new Error("Remix failed.");

    const sourceSaved = await save(alice, source, { title: "Lineage, revised" });
    await publish(alice, source.id, sourceSaved.revision);
    const remixSaved = await save(bob, remix.data, { title: "Bob's lineage" });
    const bobVersion = await publish(bob, remix.data.id, remixSaved.revision);

    const expectedParent = { ...refOf(v1.version), creator: { displayName: "Alice Test" } };
    expect(bobVersion.version).toMatchObject({
      versionNumber: 1,
      title: "Bob's lineage",
      publication: { creator: { displayName: "Bob Test" } },
      remixParent: expectedParent,
    });
    expect(bobVersion.version.publication.id).not.toBe(v1.version.publication.id);
    expect(await versions.readPublic(refOf(bobVersion.version)))
      .toMatchObject({ ok: true, data: { remixParent: expectedParent } });
    expect(await draftsRepo.read(bob, remix.data.id))
      .toMatchObject({ ok: true, data: { remixParent: refOf(v1.version), publicationId: bobVersion.version.publication.id } });

    // A remix of the remix points at Bob's exact version.
    const second = await versions.remix(carol, refOf(bobVersion.version));
    expect(second).toMatchObject({ ok: true, data: { remixParent: refOf(bobVersion.version) } });
  });

  it("lets a creator remix their own version", async () => {
    const { version } = await publish(alice, (await createOwned(alice, "Mine")).id, 1);
    expect(await versions.remix(alice, refOf(version)))
      .toMatchObject({ ok: true, data: { remixParent: refOf(version), publicationId: null } });
  });

  it("answers a missing or mismatched version with 404 and creates no draft", async () => {
    const mine = await publish(alice, (await createOwned(alice)).id, 1);
    const theirs = await publish(bob, (await createOwned(bob)).id, 1);
    const before = await database.select({ id: drafts.id }).from(drafts).where(eq(drafts.ownerId, carol.userId));

    expect(await versions.remix(carol, { publicationId: mine.version.publication.id, versionId: theirs.version.id }))
      .toEqual(notFound);
    expect(await versions.remix(carol, { publicationId: randomUUID(), versionId: randomUUID() })).toEqual(notFound);
    expect(await database.select({ id: drafts.id }).from(drafts).where(eq(drafts.ownerId, carol.userId)))
      .toEqual(before);
  });

  it("leaves no draft when a stored snapshot cannot be returned as a hosted draft", async () => {
    const draft = await createOwned(alice);
    const [publication] = await database.insert(publications)
      .values({ ownerId: alice.userId, sourceDraftId: draft.id }).returning();
    const [version] = await database.insert(publishedVersions).values({
      publicationId: publication.id,
      versionNumber: 1,
      sourceRevision: 1,
      title: draft.title,
      variant: { ...draft.variant, board: { ...draft.variant.board, files: 0 } },
      schemaVersion: draft.variant.schemaVersion,
      engineVersion: ENGINE_COMPATIBILITY_VERSION,
      creatorDisplayName: "Alice Test",
    }).returning({ id: publishedVersions.id });

    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await versions.remix(bob, { publicationId: publication.id, versionId: version.id }))
        .toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
      expect(await database.select({ id: drafts.id }).from(drafts)
        .where(eq(drafts.remixParentVersionId, version.id))).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });
});

describe("mutation routes over HTTP", () => {
  const json = (body: unknown) => ({
    method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
  });

  it("publishes with 201, retries with 200 and hides the draft from other accounts", async () => {
    const draft = await createOwned(alice, "Over HTTP");
    const path = `${origin}/api/drafts/${draft.id}/publish`;

    setSessionResolver(async () => alice);
    const created = await handlers.publish(new Request(path, json({ expectedRevision: 1 })), draft.id);
    expect(created.status).toBe(201);
    const body = await created.json();
    expect(hostedResponses.publishedVersion.parse(body)).toMatchObject({ ok: true });
    expectNoPrivateData(body);

    const retried = await handlers.publish(new Request(path, json({ expectedRevision: 1 })), draft.id);
    expect(retried.status).toBe(200);
    expect(await retried.json()).toEqual(body);

    setSessionResolver(async () => carol);
    const foreign = await handlers.publish(new Request(path, json({ expectedRevision: 1 })), draft.id);
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual(notFound);
  });

  it("asks a guest to sign in before remixing and creates nothing", async () => {
    const { version } = await publish(alice, (await createOwned(alice, "Guest target")).id, 1);
    const before = await database.select({ id: drafts.id }).from(drafts);

    setSessionResolver(async () => null);
    const response = await handlers.remix(
      new Request(`${origin}/api/variants/${version.publication.id}/versions/${version.id}/remix`, { method: "POST" }),
      version.publication.id,
      version.id,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    expect(await database.select({ id: drafts.id }).from(drafts)).toHaveLength(before.length);

    setSessionResolver(async () => bob);
    const remixed = await handlers.remix(
      new Request(`${origin}/api/variants/${version.publication.id}/versions/${version.id}/remix`, { method: "POST" }),
      version.publication.id,
      version.id,
    );
    expect(remixed.status).toBe(201);
    expect(hostedResponses.draft.parse(await remixed.json()))
      .toMatchObject({ ok: true, data: { remixParent: refOf(version) } });
  });
});
