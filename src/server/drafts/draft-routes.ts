import "server-only";

import { getDatabase } from "@/server/db/client";
import { createDraftRepository } from "@/server/db/draft-repository";
import { createDraftHandlers } from "./handlers";

/**
 * The handlers used by the /api/drafts route files. The database connection is
 * resolved lazily inside the repository, so a missing DATABASE_URL answers 503
 * instead of failing the build or the module import.
 */
export const draftRoutes = createDraftHandlers({
  repository: () => createDraftRepository(getDatabase),
});
