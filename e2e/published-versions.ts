import { randomUUID } from "node:crypto";
import { firstFlightVariant, longWalkVariant } from "@rookery/rules/fixtures";
import { and, inArray, isNotNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/server/db/schema";

const { appUsers, drafts, publications, publishedVersions } = schema;

export const ENGINE_VERSION = "rookery-rules-1";

export type SeededVersion = {
  publicationId: string;
  versionId: string;
  title: string;
  creator: string;
  versionNumber: number;
};

export type SeededAccount = { id: string; displayName: string };

export type PublishedVersionSeed = {
  /** Alice's first published version. */
  original: SeededVersion;
  /** A later version of the same publication, with different rules. */
  revised: SeededVersion;
  /** Bob's published remix of the original version. */
  remix: SeededVersion;
  /** The two test accounts' internal IDs and public names. */
  accounts: { alice: SeededAccount; bob: SeededAccount };
  /** Account, draft and owner IDs that must never appear on a public page. */
  privateIds: string[];
  close(): Promise<void>;
};

/**
 * Writes the rows a real publish and remix would leave behind: two test
 * accounts, Alice's publication with versions 1 and 2, and Bob's published
 * remix of version 1. The app's repository imports server-only modules, so the
 * rows are inserted with the shared Drizzle schema instead. `close` removes
 * everything this call created.
 */
export async function seedPublishedVersions(url: string): Promise<PublishedVersionSeed> {
  const connection = postgres(url, { max: 2 });
  const db = drizzle(connection, { schema });
  const run = randomUUID().slice(0, 8);
  const alice = { id: randomUUID(), displayName: `Alice ${run}` };
  const bob = { id: randomUUID(), displayName: `Bob ${run}` };

  await db.insert(appUsers).values([alice, bob]);

  const [aliceDraft] = await db.insert(drafts).values({
    ownerId: alice.id, title: "First Flight", variant: firstFlightVariant, revision: 2,
  }).returning({ id: drafts.id });
  const [alicePublication] = await db.insert(publications).values({
    ownerId: alice.id, sourceDraftId: aliceDraft.id,
  }).returning({ id: publications.id });

  const snapshot = (input: {
    publicationId: string; versionNumber: number; sourceRevision: number; title: string;
    variant: typeof firstFlightVariant | typeof longWalkVariant; creator: string; parent?: string;
  }) => ({
    publicationId: input.publicationId,
    versionNumber: input.versionNumber,
    sourceRevision: input.sourceRevision,
    title: input.title,
    variant: input.variant,
    schemaVersion: input.variant.schemaVersion,
    engineVersion: ENGINE_VERSION,
    creatorDisplayName: input.creator,
    remixParentVersionId: input.parent ?? null,
  });

  const [original] = await db.insert(publishedVersions).values(snapshot({
    publicationId: alicePublication.id, versionNumber: 1, sourceRevision: 1,
    title: "First Flight", variant: firstFlightVariant, creator: alice.displayName,
  })).returning({ id: publishedVersions.id });
  const [revised] = await db.insert(publishedVersions).values(snapshot({
    publicationId: alicePublication.id, versionNumber: 2, sourceRevision: 2,
    title: "The Long Walk", variant: longWalkVariant, creator: alice.displayName,
  })).returning({ id: publishedVersions.id });

  const [bobDraft] = await db.insert(drafts).values({
    ownerId: bob.id, title: "First Flight Remix", variant: firstFlightVariant, remixParentVersionId: original.id,
  }).returning({ id: drafts.id });
  const [bobPublication] = await db.insert(publications).values({
    ownerId: bob.id, sourceDraftId: bobDraft.id,
  }).returning({ id: publications.id });
  const [remix] = await db.insert(publishedVersions).values(snapshot({
    publicationId: bobPublication.id, versionNumber: 1, sourceRevision: 1,
    title: "First Flight Remix", variant: firstFlightVariant, creator: bob.displayName, parent: original.id,
  })).returning({ id: publishedVersions.id });

  return {
    original: { publicationId: alicePublication.id, versionId: original.id, title: "First Flight", creator: alice.displayName, versionNumber: 1 },
    revised: { publicationId: alicePublication.id, versionId: revised.id, title: "The Long Walk", creator: alice.displayName, versionNumber: 2 },
    remix: { publicationId: bobPublication.id, versionId: remix.id, title: "First Flight Remix", creator: bob.displayName, versionNumber: 1 },
    accounts: { alice, bob },
    privateIds: [alice.id, bob.id, aliceDraft.id, bobDraft.id],
    async close() {
      const owners = [alice.id, bob.id];
      // Drafts point at versions, and remix versions point at their sources.
      // Tests may have published more versions for these accounts, so every
      // version of their publications goes, remixes first.
      await db.delete(drafts).where(inArray(drafts.ownerId, owners));
      const owned = (await db.select({ id: publications.id }).from(publications)
        .where(inArray(publications.ownerId, owners))).map(({ id }) => id);
      await db.delete(publishedVersions).where(and(
        inArray(publishedVersions.publicationId, owned), isNotNull(publishedVersions.remixParentVersionId),
      ));
      await db.delete(publishedVersions).where(inArray(publishedVersions.publicationId, owned));
      await db.delete(publications).where(inArray(publications.ownerId, owners));
      await db.delete(appUsers).where(inArray(appUsers.id, owners));
      await connection.end();
    },
  };
}
