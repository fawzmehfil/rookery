import type { z } from "zod";
import { hostedResponses, publicVersionPath, type HostedResult, type HostedVariantClient } from "./contracts";

export function createHostedVariantClient(fetcher: typeof fetch = (...args) => fetch(...args)): HostedVariantClient {
  async function request<T>(path: string, schema: z.ZodType<HostedResult<T>>, method = "GET", body?: unknown): Promise<HostedResult<T>> {
    try {
      const response = await fetcher(path, {
        method,
        cache: "no-store",
        credentials: "same-origin",
        ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
      const result = schema.safeParse(await response.json());
      if (result.success && result.data.ok === response.ok) return result.data;
    } catch {
      // A network error or invalid response does not acknowledge the operation.
    }
    return { ok: false, error: { code: "UNAVAILABLE", message: "Couldn't confirm the request. Try again or check your saved drafts." } };
  }

  const draftPath = (id: string) => `/api/drafts/${encodeURIComponent(id)}`;
  return {
    listDrafts: (input) => request(input?.after ? `/api/drafts?after=${encodeURIComponent(input.after)}` : "/api/drafts", hostedResponses.listDrafts),
    readDraft: (id) => request(draftPath(id), hostedResponses.draft),
    createDraft: (input) => request("/api/drafts", hostedResponses.draft, "POST", input),
    updateDraft: (id, input) => request(draftPath(id), hostedResponses.draft, "PATCH", input),
    deleteDraft: (id, input) => request(draftPath(id), hostedResponses.deleteDraft, "DELETE", input),
    publishDraft: (id, input) => request(`${draftPath(id)}/publish`, hostedResponses.publishedVersion, "POST", input),
    readPublishedVersion: (ref) => request(`/api${publicVersionPath(ref)}`, hostedResponses.publishedVersion),
    remixVersion: (ref) => request(`/api${publicVersionPath(ref)}/remix`, hostedResponses.draft, "POST"),
  };
}

export const hostedVariantClient = createHostedVariantClient();
