import "server-only";

import type { z } from "zod";
import {
  createDraftSchema, expectedRevisionSchema, listDraftsSchema, recordIdSchema, updateDraftSchema,
  type HostedResult, type Principal,
} from "@/features/hosted-variants/contracts";
import { requirePrincipal } from "@/server/auth/session";
import type { DraftRepository } from "@/server/db/repositories";
import { readJsonBody } from "@/server/http/json-body";
import { parseInput } from "@/server/http/parse-input";
import { failure, failureResponse, resultResponse, unavailable } from "@/server/http/responses";

export type DraftHandlerDependencies = {
  /** Called once per authenticated request, so storage is only touched when needed. */
  repository: () => DraftRepository;
};

/** Turns the list query string into an object, rejecting repeated keys. */
function queryInput(params: URLSearchParams): HostedResult<Record<string, string>> {
  const query: Record<string, string> = {};
  for (const key of new Set(params.keys())) {
    if (params.getAll(key).length > 1) {
      return failure("INVALID_INPUT", "Invalid request.", [{ path: [key], message: "Provide this parameter once." }]);
    }
    query[key] = params.get(key)!;
  }
  return { ok: true, data: query };
}

async function jsonInput<T extends z.ZodType>(request: Request, schema: T): Promise<HostedResult<z.output<T>>> {
  const body = await readJsonBody(request);
  return body.ok ? parseInput(schema, body.data) : body;
}

const draftId = (id: string) => parseInput(recordIdSchema, id, ["id"]);

/**
 * HTTP handlers for the private draft routes.
 *
 * Each request is processed in a fixed order: authenticate (401/503), validate
 * the route ID (400), read and parse the body or query (400/413/422), then call
 * the repository with the session principal. Ownership always comes from the
 * session, never from the request. Every response is private and uncached.
 */
export function createDraftHandlers({ repository }: DraftHandlerDependencies) {
  async function authenticated(
    request: Request,
    work: (principal: Principal, drafts: DraftRepository) => Promise<Response>,
  ): Promise<Response> {
    try {
      const session = await requirePrincipal(request.headers);
      if (!session.ok) return failureResponse(session);
      return await work(session.principal, repository());
    } catch {
      console.error("[drafts] request failed unexpectedly");
      return failureResponse(unavailable());
    }
  }

  return {
    /** GET /api/drafts?after={id} */
    list(request: Request) {
      return authenticated(request, async (principal, drafts) => {
        const query = queryInput(new URL(request.url).searchParams);
        if (!query.ok) return failureResponse(query);
        const input = parseInput(listDraftsSchema, query.data);
        if (!input.ok) return failureResponse(input);
        return resultResponse(await drafts.list(principal, input.data));
      });
    },

    /** POST /api/drafts */
    create(request: Request) {
      return authenticated(request, async (principal, drafts) => {
        const input = await jsonInput(request, createDraftSchema);
        if (!input.ok) return failureResponse(input);
        return resultResponse(await drafts.create(principal, input.data), 201);
      });
    },

    /** GET /api/drafts/{id} */
    read(request: Request, id: string) {
      return authenticated(request, async (principal, drafts) => {
        const key = draftId(id);
        if (!key.ok) return failureResponse(key);
        return resultResponse(await drafts.read(principal, key.data));
      });
    },

    /** PATCH /api/drafts/{id} */
    update(request: Request, id: string) {
      return authenticated(request, async (principal, drafts) => {
        const key = draftId(id);
        if (!key.ok) return failureResponse(key);
        const input = await jsonInput(request, updateDraftSchema);
        if (!input.ok) return failureResponse(input);
        return resultResponse(await drafts.update(principal, key.data, input.data));
      });
    },

    /** DELETE /api/drafts/{id} with an expectedRevision JSON body */
    remove(request: Request, id: string) {
      return authenticated(request, async (principal, drafts) => {
        const key = draftId(id);
        if (!key.ok) return failureResponse(key);
        const input = await jsonInput(request, expectedRevisionSchema);
        if (!input.ok) return failureResponse(input);
        return resultResponse(await drafts.delete(principal, key.data, input.data));
      });
    },
  };
}

export type DraftHandlers = ReturnType<typeof createDraftHandlers>;
