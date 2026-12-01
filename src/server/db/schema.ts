import type { VariantDefinition } from "@rookery/rules";
import { sql } from "drizzle-orm";
import {
  boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid, varchar,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow();
const title = () => varchar("title", { length: 120 }).notNull();
const variant = () => jsonb("variant").$type<VariantDefinition>().notNull();

export const appUsers = pgTable("app_users", {
  id: uuid("id").primaryKey().defaultRandom(),
  displayName: varchar("display_name", { length: 120 }).notNull(),
  createdAt: createdAt(),
});

export const publications = pgTable("publications", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => appUsers.id),
  // Provenance survives draft deletion. It uniquely identifies the publication
  // for this draft without requiring the draft row to remain.
  sourceDraftId: uuid("source_draft_id").notNull().unique("publications_source_draft_unique"),
  createdAt: createdAt(),
}, (t) => [index("publications_owner_idx").on(t.ownerId)]);

export const publishedVersions = pgTable("published_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  publicationId: uuid("publication_id").notNull().references(() => publications.id),
  versionNumber: integer("version_number").notNull(),
  sourceRevision: integer("source_revision").notNull(),
  title: title(),
  variant: variant(),
  schemaVersion: integer("schema_version").notNull(),
  engineVersion: varchar("engine_version", { length: 64 }).notNull(),
  creatorDisplayName: varchar("creator_display_name", { length: 120 }).notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  remixParentVersionId: uuid("remix_parent_version_id"),
}, (t) => [
  unique("published_versions_number_unique").on(t.publicationId, t.versionNumber),
  unique("published_versions_source_revision_unique").on(t.publicationId, t.sourceRevision),
  index("published_versions_remix_parent_idx").on(t.remixParentVersionId),
  foreignKey({
    name: "published_versions_remix_parent_fk",
    columns: [t.remixParentVersionId],
    foreignColumns: [t.id],
  }),
  check("published_versions_positive_counters", sql`${t.versionNumber} > 0 AND ${t.sourceRevision} > 0`),
  check("published_versions_schema_version_matches", sql`${t.schemaVersion} > 0 AND ${t.variant} @> jsonb_build_object('schemaVersion', ${t.schemaVersion})`),
  check("published_versions_remix_parent_not_self", sql`${t.remixParentVersionId} <> ${t.id}`),
]);

export const drafts = pgTable("drafts", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull().references(() => appUsers.id),
  title: title(),
  variant: variant(),
  revision: integer("revision").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  remixParentVersionId: uuid("remix_parent_version_id").references(() => publishedVersions.id),
}, (t) => [
  index("drafts_owner_cursor_idx").on(t.ownerId, t.id),
  index("drafts_remix_parent_idx").on(t.remixParentVersionId),
  check("drafts_positive_revision", sql`${t.revision} > 0`),
  check("drafts_variant_object", sql`jsonb_typeof(${t.variant}) = 'object'`),
]);

// Maps one verified provider identity (issuer plus subject, such as GitHub and
// its numeric account ID) to exactly one internal app user. The primary key
// makes retried and concurrent first sign-ins reuse the same app user.
export const appUserIdentities = pgTable("app_user_identities", {
  issuer: varchar("issuer", { length: 64 }).notNull(),
  subject: varchar("subject", { length: 255 }).notNull(),
  appUserId: uuid("app_user_id").notNull().references(() => appUsers.id),
  createdAt: createdAt(),
}, (t) => [
  primaryKey({ name: "app_user_identities_pk", columns: [t.issuer, t.subject] }),
  index("app_user_identities_app_user_idx").on(t.appUserId),
]);

// Better Auth session storage. These tables are private to the auth
// integration. Feature code uses the Principal from src/server/auth instead.
const authTimestamp = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const authUsers = pgTable("auth_users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique("auth_users_email_unique"),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: authTimestamp("created_at").notNull().defaultNow(),
  updatedAt: authTimestamp("updated_at").notNull().defaultNow(),
});

export const authSessions = pgTable("auth_sessions", {
  id: text("id").primaryKey(),
  expiresAt: authTimestamp("expires_at").notNull(),
  token: text("token").notNull().unique("auth_sessions_token_unique"),
  createdAt: authTimestamp("created_at").notNull().defaultNow(),
  updatedAt: authTimestamp("updated_at").notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
}, (t) => [index("auth_sessions_user_idx").on(t.userId)]);

export const authAccounts = pgTable("auth_accounts", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: authTimestamp("access_token_expires_at"),
  refreshTokenExpiresAt: authTimestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: authTimestamp("created_at").notNull().defaultNow(),
  updatedAt: authTimestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  unique("auth_accounts_provider_account_unique").on(t.providerId, t.accountId),
  index("auth_accounts_user_idx").on(t.userId),
]);

export const authVerifications = pgTable("auth_verifications", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: authTimestamp("expires_at").notNull(),
  createdAt: authTimestamp("created_at").notNull().defaultNow(),
  updatedAt: authTimestamp("updated_at").notNull().defaultNow(),
}, (t) => [index("auth_verifications_identifier_idx").on(t.identifier)]);
