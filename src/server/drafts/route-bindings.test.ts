// @vitest-environment node

import { beforeEach, expect, it, vi } from "vitest";
import * as collection from "@/app/api/drafts/route";
import * as single from "@/app/api/drafts/[id]/route";

const mocks = vi.hoisted(() => {
  const respond = (name: string) => vi.fn(async (_request: Request, id?: string) => Response.json({ name, id }));
  return {
    list: respond("list"), create: respond("create"), read: respond("read"),
    update: respond("update"), remove: respond("remove"),
  };
});
vi.mock("server-only", () => ({}));
vi.mock("@/server/drafts/draft-routes", () => ({ draftRoutes: mocks }));

const id = "40000000-0000-4000-8000-000000000001";
const url = (path: string) => `https://rookery.example${path}`;
const ctx = { params: Promise.resolve({ id }) };

beforeEach(() => vi.clearAllMocks());

it("binds the collection routes", async () => {
  const listRequest = new Request(url("/api/drafts"));
  expect(await (await collection.GET(listRequest)).json()).toEqual({ name: "list" });
  expect(mocks.list).toHaveBeenCalledWith(listRequest);

  const createRequest = new Request(url("/api/drafts"), { method: "POST", body: "{}" });
  expect(await (await collection.POST(createRequest)).json()).toEqual({ name: "create" });
  expect(mocks.create).toHaveBeenCalledWith(createRequest);
});

it.each([
  ["GET", single.GET, "read"],
  ["PATCH", single.PATCH, "update"],
  ["DELETE", single.DELETE, "remove"],
] as const)("passes the awaited route ID to %s", async (method, route, name) => {
  const request = new Request(url(`/api/drafts/${id}`), { method });
  expect(await (await route(request, ctx)).json()).toEqual({ name, id });
  expect(mocks[name]).toHaveBeenCalledWith(request, id);
});

it("exposes only the documented methods", () => {
  expect(Object.keys(collection).sort()).toEqual(["GET", "POST"]);
  expect(Object.keys(single).sort()).toEqual(["DELETE", "GET", "PATCH"]);
});
