// @vitest-environment node

import { beforeEach, expect, it, vi } from "vitest";
import * as publish from "@/app/api/drafts/[id]/publish/route";
import * as version from "@/app/api/variants/[publicationId]/versions/[versionId]/route";
import * as remix from "@/app/api/variants/[publicationId]/versions/[versionId]/remix/route";

const mocks = vi.hoisted(() => {
  const respond = (name: string) => vi.fn(async (_request: Request, ...ids: string[]) => Response.json({ name, ids }));
  return { publish: respond("publish"), read: respond("read"), remix: respond("remix") };
});
vi.mock("server-only", () => ({}));
vi.mock("@/server/publishing/publishing-routes", () => ({ publishingRoutes: mocks }));

const id = "40000000-0000-4000-8000-000000000001";
const publicationId = "30000000-0000-4000-8000-000000000001";
const versionId = "20000000-0000-4000-8000-000000000001";
const url = (path: string) => `https://rookery.example${path}`;

beforeEach(() => vi.clearAllMocks());

it("passes the awaited draft ID to publish", async () => {
  const request = new Request(url(`/api/drafts/${id}/publish`), { method: "POST" });
  const response = await publish.POST(request, { params: Promise.resolve({ id }) });
  expect(await response.json()).toEqual({ name: "publish", ids: [id] });
  expect(mocks.publish).toHaveBeenCalledWith(request, id);
});

it.each([
  ["GET", version.GET, "read"],
  ["POST", remix.POST, "remix"],
] as const)("passes both awaited version IDs to %s", async (method, route, name) => {
  const request = new Request(url(`/api/variants/${publicationId}/versions/${versionId}`), { method });
  const response = await route(request, { params: Promise.resolve({ publicationId, versionId }) });
  expect(await response.json()).toEqual({ name, ids: [publicationId, versionId] });
  expect(mocks[name]).toHaveBeenCalledWith(request, publicationId, versionId);
});

it("exposes only the documented methods", () => {
  expect(Object.keys(publish)).toEqual(["POST"]);
  expect(Object.keys(version)).toEqual(["GET"]);
  expect(Object.keys(remix)).toEqual(["POST"]);
});
