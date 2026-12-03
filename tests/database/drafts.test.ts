import { randomUUID } from "node:crypto";
import { firstFlightVariant, longWalkVariant } from "@rookery/rules/fixtures";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createDraftSchema, ENGINE_COMPATIBILITY_VERSION, type HostedDraft, type Principal,
} from "../../src/features/hosted-variants/contracts";
import { createDraftRepository, MAX_DRAFT_REVISION } from "../../src/server/db/draft-repository";
import * as schema from "../../src/server/db/schema";

vi.mock("server-only", () => ({}));

const { appUsers, drafts, publications, publishedVersions } = schema;

const url = process.env.ROOKERY_DB_TEST_URL;
if (!url) throw new Error("Set ROOKERY_DB_TEST_URL to a migrated disposable PostgreSQL database.");

const connection = postgres(url, { max: 10 });
const database = drizzle(connection, { schema });
const repository = createDraftRepository(database);

const alice: Principal = { userId: randomUUID() };
const bob: Principal = { userId: randomUUID() };
const carol: Principal = { userId: randomUUID() };
const dave: Principal = { userId: randomUUID() };
const users = [alice, bob, carol, dave].map(({ userId }) => userId);
const createdPublications: string[] = [];
const createdVersions: string[] = [];

const notFound = { ok: false, error: { code: "NOT_FOUND", message: "Record not found." } };

beforeAll(async () => {
  await database.insert(appUsers).values(users.map((id, index) => ({ id, displayName: `Test creator ${index}` })));
});

afterAll(async () => {
  await database.delete(drafts).where(inArray(drafts.ownerId, users));
  if (createdVersions.length) await database.delete(publishedVersions).where(inArray(publishedVersions.id, createdVersions));
  if (createdPublications.length) await database.delete(publications).where(inArray(publications.id, createdPublications));
  await database.delete(appUsers).where(inArray(appUsers.id, users));
  await connection.end();
});

async function createOwned(principal: Principal, title = "Draft", variant: unknown = firstFlightVariant) {
  const result = await repository.create(principal, { title, variant } as never);
  if (!result.ok) throw new Error(`Fixture draft was rejected: ${JSON.stringify(result.error)}`);
  return result.data;
}

describe("draft lifecycle", () => {
  it.each([
    ["schema version 1", firstFlightVariant],
    ["schema version 2", longWalkVariant],
  ])("creates, reopens in a new session, renames, saves and deletes a %s draft", async (_label, source) => {
    const expectedVariant = createDraftSchema.parse({ title: "x", variant: source }).variant;
    const created = await createOwned(alice, "  My variant  ", source);
    expect(created).toMatchObject({
      title: "My variant", revision: 1, publicationId: null, remixParent: null, variant: expectedVariant,
    });
    expect(created.variant.schemaVersion).toBe(source.schemaVersion);
    expect(created.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    // A separate connection stands in for a new browser session.
    const otherConnection = postgres(url!, { max: 1 });
    try {
      const reopened = await createDraftRepository(drizzle(otherConnection, { schema })).read(alice, created.id);
      expect(reopened).toEqual({ ok: true, data: created });
    } finally {
      await otherConnection.end();
    }

    const newTitle = "Renamed ♜ 🚀";
    const renamed = await repository.update(alice, created.id, { expectedRevision: 1, title: newTitle });
    expect(renamed).toMatchObject({ ok: true, data: { title: newTitle, revision: 2, variant: expectedVariant } });

    // Saving keeps the schema version and the authored array order.
    const reordered = { ...expectedVariant, setup: [...expectedVariant.setup].reverse() };
    const saved = await repository.update(alice, created.id, { expectedRevision: 2, variant: reordered });
    expect(saved).toMatchObject({ ok: true, data: { title: newTitle, revision: 3 } });
    if (!saved.ok) return;
    expect(saved.data.variant).toEqual(reordered);
    expect(saved.data.variant.setup.map(({ id }) => id)).toEqual(reordered.setup.map(({ id }) => id));
    expect(Date.parse(saved.data.updatedAt)).toBeGreaterThanOrEqual(Date.parse(created.updatedAt));

    expect(await repository.delete(alice, created.id, { expectedRevision: 3 })).toEqual({ ok: true, data: { id: created.id } });
    expect(await repository.read(alice, created.id)).toEqual(notFound);
  });
});

describe("owner scoping", () => {
  it("answers another account exactly like a nonexistent record and leaves the draft untouched", async () => {
    const draft = await createOwned(alice);
    expect(await repository.read(bob, draft.id)).toEqual(notFound);
    expect(await repository.read(alice, randomUUID())).toEqual(notFound);
    expect(await repository.update(bob, draft.id, { expectedRevision: 1, title: "Stolen" })).toEqual(notFound);
    expect(await repository.update(alice, randomUUID(), { expectedRevision: 1, title: "Missing" })).toEqual(notFound);
    expect(await repository.delete(bob, draft.id, { expectedRevision: 1 })).toEqual(notFound);
    expect(await repository.delete(alice, randomUUID(), { expectedRevision: 1 })).toEqual(notFound);
    expect(await repository.read(alice, draft.id)).toEqual({ ok: true, data: draft });
  });

  it("rejects malformed IDs and server-managed fields", async () => {
    expect(await repository.read(alice, "not-a-uuid")).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    const result = await repository.create(alice, { title: "Draft", variant: firstFlightVariant, ownerId: bob.userId } as never);
    expect(result).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  });
});

describe("list pagination", () => {
  it("walks 50-item UUID-ordered pages scoped to the owner without duplicates or gaps", async () => {
    const { variant } = createDraftSchema.parse({ title: "x", variant: firstFlightVariant });
    const inserted = await database.insert(drafts)
      .values(Array.from({ length: 120 }, (_, index) => ({ ownerId: carol.userId, title: `Draft ${index}`, variant })))
      .returning({ id: drafts.id });
    await createOwned(bob, "Not Carol's");
    const expected = inserted.map(({ id }) => id).sort();

    const first = await repository.list(carol, {});
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.drafts).toHaveLength(50);
    expect(first.data.nextCursor).toBe(first.data.drafts[49].id);
    for (const summary of first.data.drafts) expect(Object.keys(summary).sort()).toEqual(["id", "revision", "title", "updatedAt"]);

    // Rows inserted on both sides of the cursor between page requests.
    const behind = `00000000-0000-4000-8000-${randomUUID().slice(-12)}`;
    const ahead = `ffffffff-ffff-4fff-bfff-${randomUUID().slice(-12)}`;
    await database.insert(drafts).values([
      { id: behind, ownerId: carol.userId, title: "Behind", variant },
      { id: ahead, ownerId: carol.userId, title: "Ahead", variant },
    ]);

    const seen = [...first.data.drafts.map(({ id }) => id)];
    const sizes = [first.data.drafts.length];
    let cursor = first.data.nextCursor;
    while (cursor) {
      const page = await repository.list(carol, { after: cursor });
      if (!page.ok) throw new Error(page.error.code);
      sizes.push(page.data.drafts.length);
      seen.push(...page.data.drafts.map(({ id }) => id));
      cursor = page.data.nextCursor;
    }

    expect(sizes).toEqual([50, 50, 21]);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual([...seen].sort());
    expect(seen.filter((id) => id !== ahead)).toEqual(expected);
    expect(seen).toContain(ahead);
    expect(seen).not.toContain(behind);
  });

  it("ends with a null cursor when the last page is exactly full", async () => {
    const { variant } = createDraftSchema.parse({ title: "x", variant: longWalkVariant });
    await database.insert(drafts)
      .values(Array.from({ length: 50 }, (_, index) => ({ ownerId: dave.userId, title: `Draft ${index}`, variant })));
    const page = await repository.list(dave, {});
    expect(page).toMatchObject({ ok: true, data: { nextCursor: null } });
    if (page.ok) expect(page.data.drafts).toHaveLength(50);
    expect(await repository.list(dave, { after: randomUUID(), extra: true } as never))
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  });
});

describe("revision conditions", () => {
  it("lets exactly one of two writers with the same revision succeed", async () => {
    const draft = await createOwned(alice);
    const results = await Promise.all([
      repository.update(alice, draft.id, { expectedRevision: 1, title: "Writer A" }),
      repository.update(alice, draft.id, { expectedRevision: 1, title: "Writer B" }),
    ]);
    const winners = results.filter((result) => result.ok);
    const losers = results.filter((result) => !result.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toEqual([{ ok: false, error: expect.objectContaining({ code: "REVISION_CONFLICT" }) }]);
    const stored = await repository.read(alice, draft.id);
    expect(stored).toEqual(winners[0]);
    expect(stored).toMatchObject({ ok: true, data: { revision: 2 } });
  });

  it("keeps the latest draft after stale edits, stale deletes and invalid saves", async () => {
    const draft = await createOwned(alice);
    const latest = await repository.update(alice, draft.id, { expectedRevision: 1, title: "Latest" });
    expect(latest.ok).toBe(true);

    expect(await repository.update(alice, draft.id, { expectedRevision: 1, title: "Stale" }))
      .toMatchObject({ ok: false, error: { code: "REVISION_CONFLICT" } });
    expect(await repository.delete(alice, draft.id, { expectedRevision: 1 }))
      .toMatchObject({ ok: false, error: { code: "REVISION_CONFLICT" } });

    const structural = { ...firstFlightVariant, board: { ...firstFlightVariant.board, files: 0 } };
    expect(await repository.update(alice, draft.id, { expectedRevision: 2, variant: structural } as never))
      .toMatchObject({ ok: false, error: { code: "INVALID_VARIANT", issues: [expect.objectContaining({ path: ["variant", "board", "files"] })] } });

    const [first, second, ...rest] = firstFlightVariant.setup;
    const overlapping = { ...firstFlightVariant, setup: [first, { ...second, at: first.at }, ...rest] };
    const semantic = await repository.update(alice, draft.id, { expectedRevision: 2, variant: overlapping as never });
    expect(semantic).toMatchObject({ ok: false, error: { code: "INVALID_VARIANT" } });
    if (!semantic.ok) expect(semantic.error.issues?.every(({ path }) => path[0] === "variant")).toBe(true);

    expect(await repository.read(alice, draft.id)).toEqual(latest);
  });

  it("reports text PostgreSQL cannot store with field paths and keeps the saved draft", async () => {
    const draft = await createOwned(alice);
    const invalidTitle = "Title\0";
    expect(await repository.create(alice, { title: invalidTitle, variant: draft.variant })).toMatchObject({
      ok: false, error: { code: "INVALID_INPUT", issues: [expect.objectContaining({ path: ["title"] })] },
    });
    expect(await repository.update(alice, draft.id, { expectedRevision: 1, title: "Title\ud800" })).toMatchObject({
      ok: false, error: { code: "INVALID_INPUT", issues: [expect.objectContaining({ path: ["title"] })] },
    });

    const variant = structuredClone(draft.variant);
    variant.name = "Variant\ud800";
    variant.players[0].name = "Player\0";
    variant.pieceTypes[0].name = "Piece\udc00";
    expect(await repository.update(alice, draft.id, { expectedRevision: 1, variant })).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_VARIANT",
        issues: [
          expect.objectContaining({ path: ["variant", "name"] }),
          expect.objectContaining({ path: ["variant", "players", 0, "name"] }),
          expect.objectContaining({ path: ["variant", "pieceTypes", 0, "name"] }),
        ],
      },
    });
    expect(await repository.read(alice, draft.id)).toEqual({ ok: true, data: draft });
  });

  it("refuses to advance past the largest storable revision without changing the draft", async () => {
    const draft = await createOwned(alice);
    await database.update(drafts).set({ revision: MAX_DRAFT_REVISION }).where(eq(drafts.id, draft.id));
    expect(await repository.update(alice, draft.id, { expectedRevision: MAX_DRAFT_REVISION, title: "Overflow" }))
      .toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    expect(await repository.read(alice, draft.id))
      .toMatchObject({ ok: true, data: { title: draft.title, revision: MAX_DRAFT_REVISION } });
    expect(await repository.delete(alice, draft.id, { expectedRevision: MAX_DRAFT_REVISION })).toMatchObject({ ok: true });
  });
});

describe("publication and remix links", () => {
  it("returns the publication ID and exact remix parent, and keeps both after deleting the source draft", async () => {
    const source: HostedDraft = await createOwned(alice, "Original");
    const publicationId = randomUUID();
    const versionId = randomUUID();
    createdPublications.push(publicationId);
    createdVersions.push(versionId);
    await database.insert(publications).values({ id: publicationId, ownerId: alice.userId, sourceDraftId: source.id });
    await database.insert(publishedVersions).values({
      id: versionId, publicationId, versionNumber: 1, sourceRevision: 1, title: source.title,
      variant: source.variant, schemaVersion: source.variant.schemaVersion,
      engineVersion: ENGINE_COMPATIBILITY_VERSION, creatorDisplayName: "Test creator 0",
    });
    expect(await repository.read(alice, source.id)).toMatchObject({ ok: true, data: { publicationId } });

    const [remix] = await database.insert(drafts).values({
      ownerId: bob.userId, title: "Remix", variant: source.variant, remixParentVersionId: versionId,
    }).returning({ id: drafts.id });
    const remixParent = { publicationId, versionId };
    expect(await repository.read(bob, remix.id)).toMatchObject({ ok: true, data: { remixParent, publicationId: null } });

    expect(await repository.delete(alice, source.id, { expectedRevision: 1 })).toMatchObject({ ok: true });
    expect(await database.select().from(publications).where(eq(publications.id, publicationId)))
      .toMatchObject([{ sourceDraftId: source.id }]);
    expect(await database.select().from(publishedVersions).where(eq(publishedVersions.id, versionId)))
      .toMatchObject([{ variant: source.variant }]);
    expect(await repository.read(bob, remix.id)).toMatchObject({ ok: true, data: { remixParent } });
  });
});
