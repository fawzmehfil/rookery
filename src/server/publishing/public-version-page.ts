import "server-only";

import { connection } from "next/server";
import { cache } from "react";
import {
  publishedVersionSchema, versionReferenceSchema,
  type HostedResult, type PublishedVersion, type VersionReference,
} from "@/features/hosted-variants/contracts";
import { getDatabase } from "@/server/db/client";
import { createVersionRepository } from "@/server/db/version-repository";

export type PublicVersionLoad =
  | { status: "found"; version: PublishedVersion }
  | { status: "not-found" }
  | { status: "unavailable" };

export type PublicVersionReader = (ref: VersionReference) => Promise<HostedResult<PublishedVersion>>;

/**
 * Turns the route IDs into a page state using the exact public read.
 *
 * Malformed, unknown and mismatched pairs all become "not-found", matching the
 * API's single 404. Storage failures, thrown errors and any record that does
 * not parse as the strict public projection become "unavailable", so nothing
 * outside `publishedVersionSchema` can reach page props or markup.
 */
export async function loadPublicVersion(
  read: PublicVersionReader,
  params: { publicationId: string; versionId: string },
): Promise<PublicVersionLoad> {
  const ref = versionReferenceSchema.safeParse(params);
  if (!ref.success) return { status: "not-found" };
  const canonicalRef = {
    publicationId: ref.data.publicationId.toLowerCase(),
    versionId: ref.data.versionId.toLowerCase(),
  };

  let result: HostedResult<PublishedVersion>;
  try {
    result = await read(canonicalRef);
  } catch {
    console.error("[public-variant] read failed unexpectedly");
    return { status: "unavailable" };
  }

  if (!result.ok) {
    const missing = result.error.code === "NOT_FOUND" || result.error.code === "INVALID_INPUT";
    return missing ? { status: "not-found" } : { status: "unavailable" };
  }

  const version = publishedVersionSchema.safeParse(result.data);
  if (!version.success
    || version.data.id !== canonicalRef.versionId
    || version.data.publication.id !== canonicalRef.publicationId) {
    console.error("[public-variant] read returned an unexpected record");
    return { status: "unavailable" };
  }
  return { status: "found", version: version.data };
}

/**
 * The page's loader, shared by `generateMetadata` and the page within one
 * request. It reads the database on every request and never consults the
 * session, so the page works for guests and while accounts are unavailable.
 */
export const loadPublicVersionPage = cache(async (publicationId: string, versionId: string) => {
  await connection();
  return loadPublicVersion(
    (ref) => createVersionRepository(getDatabase).readPublic(ref),
    { publicationId, versionId },
  );
});
