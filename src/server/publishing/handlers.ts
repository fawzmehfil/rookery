import "server-only";

import {
  expectedRevisionSchema, recordIdSchema, versionReferenceSchema, type Principal,
} from "@/features/hosted-variants/contracts";
import { requirePrincipal } from "@/server/auth/session";
import type { VersionRepository } from "@/server/db/repositories";
import { readJsonBody } from "@/server/http/json-body";
import { parseInput } from "@/server/http/parse-input";
import { failure, failureResponse, resultResponse, successResponse, unavailable } from "@/server/http/responses";

export type PublishingHandlerDependencies = {
  /** Called once per request that reaches storage. */
  repository: () => VersionRepository;
  /** The application origin configured for cookie-authenticated browser requests. */
  trustedOrigin: () => string | null;
};

const versionReference = (publicationId: string, versionId: string) =>
  parseInput(versionReferenceSchema, { publicationId, versionId });

/**
 * HTTP handlers for publishing, exact public version reads and remixes.
 *
 * Publish and remix follow the draft handlers' order: authenticate (401/503),
 * validate the route IDs (400), read and parse any body (400/413), then call
 * the repository with the session principal. The public read needs no session
 * and never consults one, so it keeps working while accounts are unavailable.
 * Every response is private and uncached.
 */
export function createPublishingHandlers({ repository, trustedOrigin }: PublishingHandlerDependencies) {
  async function authenticated(
    request: Request,
    work: (principal: Principal, versions: VersionRepository) => Promise<Response>,
  ): Promise<Response> {
    try {
      const session = await requirePrincipal(request.headers);
      if (!session.ok) return failureResponse(session);
      return await work(session.principal, repository());
    } catch {
      console.error("[publishing] request failed unexpectedly");
      return failureResponse(unavailable());
    }
  }

  return {
    /** POST /api/drafts/{id}/publish with `{ expectedRevision }`. 201 new, 200 retry. */
    publish(request: Request, id: string) {
      return authenticated(request, async (principal, versions) => {
        const key = parseInput(recordIdSchema, id, ["id"]);
        if (!key.ok) return failureResponse(key);
        const body = await readJsonBody(request);
        if (!body.ok) return failureResponse(body);
        const input = parseInput(expectedRevisionSchema, body.data);
        if (!input.ok) return failureResponse(input);
        const result = await versions.publish(principal, key.data, input.data);
        if (!result.ok) return failureResponse(result);
        return successResponse(result.data.version, result.data.created ? 201 : 200);
      });
    },

    /** GET /api/variants/{publicationId}/versions/{versionId}. No session required. */
    async read(_request: Request, publicationId: string, versionId: string) {
      try {
        const ref = versionReference(publicationId, versionId);
        if (!ref.ok) return failureResponse(ref);
        return resultResponse(await repository().readPublic(ref.data));
      } catch {
        console.error("[publishing] request failed unexpectedly");
        return failureResponse(unavailable("Published variants are unavailable right now. Try again later."));
      }
    },

    /** POST /api/variants/{publicationId}/versions/{versionId}/remix. Path only. */
    remix(request: Request, publicationId: string, versionId: string) {
      return authenticated(request, async (principal, versions) => {
        const origin = request.headers.get("origin");
        const fetchSite = request.headers.get("sec-fetch-site");
        if ((origin !== null && origin !== trustedOrigin()) ||
          fetchSite === "cross-site" || fetchSite === "same-site") {
          return failureResponse(failure("INVALID_INPUT", "Remix requests must come from this site."));
        }
        const ref = versionReference(publicationId, versionId);
        if (!ref.ok) return failureResponse(ref);
        return resultResponse(await versions.remix(principal, ref.data), 201);
      });
    },
  };
}

export type PublishingHandlers = ReturnType<typeof createPublishingHandlers>;
