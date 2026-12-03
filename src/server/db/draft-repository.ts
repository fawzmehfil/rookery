import { and, asc, eq, gt, lt, sql, type SQL } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  createDraftSchema, draftPageSchema, expectedRevisionSchema, hostedDraftSchema, listDraftsSchema,
  MAX_DRAFT_PAGE_SIZE, recordIdSchema, updateDraftSchema, variantWriteIssues,
  type HostedDraft, type HostedFailure, type HostedResult, type Principal,
} from "@/features/hosted-variants/contracts";
import { parseInput } from "@/server/http/parse-input";
import { failure, unavailable } from "@/server/http/responses";
import type { DraftRepository } from "./repositories";
import { drafts, publications, publishedVersions } from "./schema";

// Accepts the app connection or a test connection built over the same schema.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Database = PgDatabase<PgQueryResultHKT, any>;

/** Largest revision a stored draft can reach (PostgreSQL integer). */
export const MAX_DRAFT_REVISION = 2_147_483_647;

const notFound = (): HostedFailure => failure("NOT_FOUND", "Record not found.");
const conflict = (): HostedFailure =>
  failure("REVISION_CONFLICT", "The draft has been updated. Reload it and try again.");

/** Timestamps leave the database already in the API's ISO-8601 UTC format. */
const isoUpdatedAt = sql<string>`to_char(${drafts.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const summaryColumns = {
  id: drafts.id,
  title: drafts.title,
  revision: drafts.revision,
  updatedAt: isoUpdatedAt,
};

const draftColumns = {
  ...summaryColumns,
  variant: drafts.variant,
  publicationId: publications.id,
  remixPublicationId: publishedVersions.publicationId,
  remixVersionId: publishedVersions.id,
};

const invalidTextMessage = "Use well-formed Unicode text without null characters.";

function isStorableText(value: string): boolean {
  return value.isWellFormed() && !value.includes("\0");
}

function invalidDraftContent({ title, variant }: {
  title?: string;
  variant?: HostedDraft["variant"];
}): HostedFailure | undefined {
  if (title !== undefined && !isStorableText(title)) {
    return failure("INVALID_INPUT", "Invalid request.", [{ path: ["title"], message: invalidTextMessage }]);
  }
  if (!variant) return;

  const names = [
    { path: ["variant", "name"], value: variant.name },
    ...variant.players.map(({ name }, index) => ({ path: ["variant", "players", index, "name"], value: name })),
    ...variant.pieceTypes.map(({ name }, index) => ({ path: ["variant", "pieceTypes", index, "name"], value: name })),
  ];
  const issues = names.filter(({ value }) => !isStorableText(value))
    .map(({ path }) => ({ path, message: invalidTextMessage }));
  issues.push(...variantWriteIssues(variant));
  if (issues.length) return failure("INVALID_VARIANT", "Fix the variant before continuing.", issues);
}

function errorCode(error: unknown): string {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = candidate?.cause?.code ?? candidate?.code;
  return typeof code === "string" ? code : "unknown";
}

/**
 * PostgreSQL-backed private drafts.
 *
 * Every read and write is scoped by the principal's owner ID and the draft ID,
 * so another account's draft is indistinguishable from a missing one. Updates
 * and deletes compare the expected revision in the same statement that writes,
 * so two writers holding the same revision can never both succeed.
 *
 * Pass the database, or a function that returns it so a missing configuration
 * surfaces as UNAVAILABLE rather than a thrown error.
 */
export function createDraftRepository(database: Database | (() => Database)): DraftRepository {
  const resolve = typeof database === "function" ? database : () => database;

  /** Runs one operation, reporting storage failures without leaking details. */
  async function guarded<T>(operation: string, run: (db: Database) => Promise<HostedResult<T>>) {
    try {
      return await run(resolve());
    } catch (error) {
      console.error(`[drafts] ${operation} failed (${errorCode(error)})`);
      return unavailable();
    }
  }

  function ownedBy(principal: Principal, id: string): SQL {
    return and(eq(drafts.id, id), eq(drafts.ownerId, principal.userId))!;
  }

  async function readOwned(db: Database, principal: Principal, id: string): Promise<HostedResult<HostedDraft>> {
    const [row] = await db.select(draftColumns).from(drafts)
      .leftJoin(publications, and(eq(publications.sourceDraftId, drafts.id), eq(publications.ownerId, drafts.ownerId)))
      .leftJoin(publishedVersions, eq(publishedVersions.id, drafts.remixParentVersionId))
      .where(ownedBy(principal, id))
      .limit(1);
    if (!row) return notFound();
    const { remixPublicationId, remixVersionId, ...draft } = row;
    return {
      ok: true,
      data: hostedDraftSchema.parse({
        ...draft,
        remixParent: remixPublicationId && remixVersionId
          ? { publicationId: remixPublicationId, versionId: remixVersionId }
          : null,
      }),
    };
  }

  /** After a write matched no row: missing/foreign (404), exhausted (503) or stale (409). */
  async function explainMiss(db: Database, principal: Principal, id: string, expected: number): Promise<HostedFailure> {
    const [current] = await db.select({ revision: drafts.revision }).from(drafts).where(ownedBy(principal, id)).limit(1);
    if (!current) return notFound();
    if (current.revision === expected && current.revision >= MAX_DRAFT_REVISION) {
      return unavailable("Revision limit reached. Save this draft as a new copy.");
    }
    return conflict();
  }

  return {
    list(principal, query) {
      return guarded("list", async (db) => {
        const input = parseInput(listDraftsSchema, query);
        if (!input.ok) return input;
        const { after } = input.data;
        const rows = await db.select(summaryColumns).from(drafts)
          .where(and(eq(drafts.ownerId, principal.userId), after ? gt(drafts.id, after) : undefined))
          .orderBy(asc(drafts.id))
          .limit(MAX_DRAFT_PAGE_SIZE + 1);
        const page = rows.slice(0, MAX_DRAFT_PAGE_SIZE);
        const hasMore = rows.length > MAX_DRAFT_PAGE_SIZE;
        return {
          ok: true,
          data: draftPageSchema.parse({ drafts: page, nextCursor: hasMore ? page[page.length - 1].id : null }),
        };
      });
    },

    read(principal, id) {
      return guarded("read", async (db) => {
        const key = parseInput(recordIdSchema, id, ["id"]);
        if (!key.ok) return key;
        return readOwned(db, principal, key.data);
      });
    },

    create(principal, raw) {
      return guarded("create", async (db) => {
        const input = parseInput(createDraftSchema, raw);
        if (!input.ok) return input;
        const invalid = invalidDraftContent(input.data);
        if (invalid) return invalid;
        return db.transaction(async (tx) => {
          const [row] = await tx.insert(drafts)
            .values({ ownerId: principal.userId, title: input.data.title, variant: input.data.variant })
            .returning({ id: drafts.id });
          return readOwned(tx, principal, row.id);
        });
      });
    },

    update(principal, id, raw) {
      return guarded("update", async (db) => {
        const key = parseInput(recordIdSchema, id, ["id"]);
        if (!key.ok) return key;
        const input = parseInput(updateDraftSchema, raw);
        if (!input.ok) return input;
        const { expectedRevision, title, variant } = input.data;
        const invalid = invalidDraftContent(input.data);
        if (invalid) return invalid;
        return db.transaction(async (tx) => {
          const [row] = await tx.update(drafts)
            .set({
              ...(title !== undefined && { title }),
              ...(variant !== undefined && { variant }),
              revision: sql`${drafts.revision} + 1`,
              updatedAt: sql`now()`,
            })
            .where(and(
              ownedBy(principal, key.data),
              eq(drafts.revision, expectedRevision),
              lt(drafts.revision, MAX_DRAFT_REVISION),
            ))
            .returning({ id: drafts.id });
          if (!row) return explainMiss(tx, principal, key.data, expectedRevision);
          return readOwned(tx, principal, row.id);
        });
      });
    },

    delete(principal, id, raw) {
      return guarded("delete", async (db) => {
        const key = parseInput(recordIdSchema, id, ["id"]);
        if (!key.ok) return key;
        const input = parseInput(expectedRevisionSchema, raw);
        if (!input.ok) return input;
        const [row] = await db.delete(drafts)
          .where(and(ownedBy(principal, key.data), eq(drafts.revision, input.data.expectedRevision)))
          .returning({ id: drafts.id });
        if (!row) return explainMiss(db, principal, key.data, input.data.expectedRevision);
        return { ok: true, data: { id: row.id } };
      });
    },
  };
}
