import { and, eq, sql } from "drizzle-orm";
import { alias, type AnyPgColumn, type PgDatabase, type PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  createDraftSchema, ENGINE_COMPATIBILITY_VERSION, expectedRevisionSchema, hostedDraftSchema,
  publishedVersionSchema, recordIdSchema, variantWriteIssues, versionReferenceSchema,
  type HostedDraft, type HostedFailure, type HostedResult, type PublishedVersion,
  type VersionReference,
} from "@/features/hosted-variants/contracts";
import { parseInput } from "@/server/http/parse-input";
import { failure, unavailable } from "@/server/http/responses";
import type { VersionRepository } from "./repositories";
import { appUsers, drafts, publications, publishedVersions } from "./schema";

// Accepts the app connection or a test connection built over the same schema.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Database = PgDatabase<PgQueryResultHKT, any>;

const notFound = (): HostedFailure => failure("NOT_FOUND", "Record not found.");
const conflict = (): HostedFailure =>
  failure("REVISION_CONFLICT", "The draft has been updated. Reload it and try again.");

/** Formats a timestamp column as the API's ISO-8601 UTC string inside the query. */
const isoTimestamp = (column: AnyPgColumn) =>
  sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const parentVersion = alias(publishedVersions, "parent_version");

/** Only these columns ever leave the database for a public read. */
const publicColumns = {
  id: publishedVersions.id,
  publicationId: publishedVersions.publicationId,
  versionNumber: publishedVersions.versionNumber,
  title: publishedVersions.title,
  variant: publishedVersions.variant,
  schemaVersion: publishedVersions.schemaVersion,
  engineVersion: publishedVersions.engineVersion,
  creatorDisplayName: publishedVersions.creatorDisplayName,
  publishedAt: isoTimestamp(publishedVersions.publishedAt),
  parentId: parentVersion.id,
  parentPublicationId: parentVersion.publicationId,
  parentCreatorDisplayName: parentVersion.creatorDisplayName,
};

function errorCode(error: unknown): string {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = candidate?.cause?.code ?? candidate?.code;
  return typeof code === "string" ? code : "unknown";
}

/**
 * Reads one version by its exact public pair and projects it to the public
 * contract. Creator labels come from the stored snapshots, never from the
 * current account, and the parent link is the exact stored parent version.
 */
async function readVersion(db: Database, ref: VersionReference): Promise<PublishedVersion | undefined> {
  const [row] = await db.select(publicColumns).from(publishedVersions)
    .leftJoin(parentVersion, eq(parentVersion.id, publishedVersions.remixParentVersionId))
    .where(and(eq(publishedVersions.id, ref.versionId), eq(publishedVersions.publicationId, ref.publicationId)))
    .limit(1);
  if (!row) return undefined;
  return publishedVersionSchema.parse({
    id: row.id,
    publication: { id: row.publicationId, creator: { displayName: row.creatorDisplayName } },
    versionNumber: row.versionNumber,
    title: row.title,
    variant: row.variant,
    schemaVersion: row.schemaVersion,
    engineVersion: row.engineVersion,
    publishedAt: row.publishedAt,
    remixParent: row.parentId && row.parentPublicationId && row.parentCreatorDisplayName
      ? {
        publicationId: row.parentPublicationId,
        versionId: row.parentId,
        creator: { displayName: row.parentCreatorDisplayName },
      }
      : null,
  });
}

/** Revalidates the exact saved draft with the same checks a draft write uses. */
function invalidSnapshot({ title, variant }: { title: string; variant: unknown }):
  | { ok: true; variant: HostedDraft["variant"] }
  | HostedFailure {
  const parsed = parseInput(createDraftSchema, { title, variant });
  if (!parsed.ok) return parsed;
  const issues = variantWriteIssues(parsed.data.variant);
  if (issues.length) return failure("INVALID_VARIANT", "Fix the variant before continuing.", issues);
  return { ok: true, variant: parsed.data.variant };
}

/**
 * PostgreSQL-backed publishing, public version reads and remixes.
 *
 * Publishing runs in one transaction that locks the owned draft row, so two
 * publishes of the same draft serialize: the second sees the first's snapshot
 * and returns it as a retry. Published versions are never updated or deleted
 * here. The unique (publication, version number) and (publication, source
 * revision) keys backstop both invariants.
 *
 * Pass the database, or a function that returns it so a missing configuration
 * surfaces as UNAVAILABLE rather than a thrown error.
 */
export function createVersionRepository(database: Database | (() => Database)): VersionRepository {
  const resolve = typeof database === "function" ? database : () => database;

  /** Runs one operation, reporting storage failures without leaking details. */
  async function guarded<T>(operation: string, run: (db: Database) => Promise<HostedResult<T>>, message?: string) {
    try {
      return await run(resolve());
    } catch (error) {
      console.error(`[publishing] ${operation} failed (${errorCode(error)})`);
      return unavailable(message);
    }
  }

  return {
    publish(principal, draftId, raw) {
      return guarded("publish", async (db) => {
        const key = parseInput(recordIdSchema, draftId, ["id"]);
        if (!key.ok) return key;
        const input = parseInput(expectedRevisionSchema, raw);
        if (!input.ok) return input;
        const { expectedRevision } = input.data;

        return db.transaction(async (tx): Promise<HostedResult<{ version: PublishedVersion; created: boolean }>> => {
          // Locking the owned draft serializes publishes, saves and deletes of it.
          const [draft] = await tx.select({
            id: drafts.id,
            title: drafts.title,
            variant: drafts.variant,
            revision: drafts.revision,
            remixParentVersionId: drafts.remixParentVersionId,
          }).from(drafts)
            .where(and(eq(drafts.id, key.data), eq(drafts.ownerId, principal.userId)))
            .for("update")
            .limit(1);
          if (!draft) return notFound();

          const [publication] = await tx.select({ id: publications.id }).from(publications)
            .where(and(eq(publications.sourceDraftId, draft.id), eq(publications.ownerId, principal.userId)))
            .limit(1);

          // A retry of an already published revision returns that same snapshot,
          // even after newer edits.
          if (publication) {
            const [existing] = await tx.select({ id: publishedVersions.id }).from(publishedVersions)
              .where(and(
                eq(publishedVersions.publicationId, publication.id),
                eq(publishedVersions.sourceRevision, expectedRevision),
              ))
              .limit(1);
            if (existing) {
              const version = await readVersion(tx, { publicationId: publication.id, versionId: existing.id });
              if (version) return { ok: true, data: { version, created: false } };
            }
          }

          if (draft.revision !== expectedRevision) return conflict();

          const snapshot = invalidSnapshot(draft);
          if (!snapshot.ok) return snapshot;

          const [creator] = await tx.select({ displayName: appUsers.displayName }).from(appUsers)
            .where(eq(appUsers.id, principal.userId))
            .limit(1);
          if (!creator) return notFound();

          const publicationId = publication?.id ?? (await tx.insert(publications)
            .values({ ownerId: principal.userId, sourceDraftId: draft.id })
            .returning({ id: publications.id }))[0].id;

          const [{ next }] = await tx.select({
            next: sql<number>`coalesce(max(${publishedVersions.versionNumber}), 0) + 1`.mapWith(Number),
          }).from(publishedVersions).where(eq(publishedVersions.publicationId, publicationId));

          const [inserted] = await tx.insert(publishedVersions).values({
            publicationId,
            versionNumber: next,
            sourceRevision: draft.revision,
            title: draft.title,
            variant: snapshot.variant,
            schemaVersion: snapshot.variant.schemaVersion,
            engineVersion: ENGINE_COMPATIBILITY_VERSION,
            creatorDisplayName: creator.displayName,
            remixParentVersionId: draft.remixParentVersionId,
          }).returning({ id: publishedVersions.id });

          const version = await readVersion(tx, { publicationId, versionId: inserted.id });
          if (!version) throw new Error("Inserted version could not be read back.");
          return { ok: true, data: { version, created: true } };
        });
      });
    },

    readPublic(raw) {
      return guarded("read", async (db) => {
        const ref = parseInput(versionReferenceSchema, raw);
        if (!ref.ok) return ref;
        const version = await readVersion(db, ref.data);
        return version ? { ok: true, data: version } : notFound();
      }, "Published variants are unavailable right now. Try again later.");
    },

    remix(principal, raw) {
      return guarded("remix", async (db) => {
        const ref = parseInput(versionReferenceSchema, raw);
        if (!ref.ok) return ref;
        // Commit only if the copied rules can be returned as a hosted draft.
        return db.transaction(async (tx) => {
          const [source] = await tx.select({
            id: publishedVersions.id,
            publicationId: publishedVersions.publicationId,
            title: publishedVersions.title,
            variant: publishedVersions.variant,
          }).from(publishedVersions)
            .where(and(
              eq(publishedVersions.id, ref.data.versionId),
              eq(publishedVersions.publicationId, ref.data.publicationId),
            ))
            .limit(1);
          if (!source) return notFound();

          // A remix is a private draft until its new owner publishes it.
          const [row] = await tx.insert(drafts).values({
            ownerId: principal.userId,
            title: source.title,
            variant: source.variant,
            remixParentVersionId: source.id,
          }).returning({
            id: drafts.id,
            title: drafts.title,
            revision: drafts.revision,
            updatedAt: isoTimestamp(drafts.updatedAt),
            variant: drafts.variant,
          });
          return {
            ok: true,
            data: hostedDraftSchema.parse({
              ...row,
              publicationId: null,
              remixParent: { publicationId: source.publicationId, versionId: source.id },
            }),
          };
        });
      });
    },
  };
}
