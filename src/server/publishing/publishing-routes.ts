import "server-only";

import { configuredAuthOrigin } from "@/server/auth/provider";
import { getDatabase } from "@/server/db/client";
import { createVersionRepository } from "@/server/db/version-repository";
import { createPublishingHandlers } from "./handlers";

/**
 * The handlers used by the publish, public version and remix route files. The
 * database connection is resolved lazily inside the repository, so a missing
 * DATABASE_URL answers 503 instead of failing the build or the module import.
 */
export const publishingRoutes = createPublishingHandlers({
  repository: () => createVersionRepository(getDatabase),
  trustedOrigin: configuredAuthOrigin,
});
