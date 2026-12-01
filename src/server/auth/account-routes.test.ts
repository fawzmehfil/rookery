// @vitest-environment node

import { beforeEach, expect, it, vi } from "vitest";
import { GET as signIn } from "@/app/api/account/sign-in/route";
import { POST as signOut } from "@/app/api/account/sign-out/route";

const mocks = vi.hoisted(() => ({
  origin: vi.fn(),
  getAuth: vi.fn(),
  getSession: vi.fn(),
  revokeSession: vi.fn(),
  signInSocial: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/server/auth/provider", () => ({
  configuredAuthOrigin: mocks.origin,
  getAuth: mocks.getAuth,
}));

const appOrigin = "https://rookery.example";
function signOutRequest(origin = appOrigin) {
  return new Request(`${appOrigin}/api/account/sign-out`, {
    method: "POST",
    headers: { Origin: origin },
    body: new URLSearchParams({ returnTo: "/editor" }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.origin.mockReturnValue(appOrigin);
  mocks.getAuth.mockReturnValue({ api: mocks });
});

it("forwards sign-in state cookies while retaining the internal destination", async () => {
  mocks.signInSocial.mockResolvedValue(Response.json({ url: "https://github.com/login/oauth/authorize" }, {
    headers: { "Set-Cookie": "state=temporary; HttpOnly" },
  }));
  const response = await signIn(new Request(`${appOrigin}/api/account/sign-in?returnTo=%2Feditor`));
  expect(mocks.signInSocial).toHaveBeenCalledWith(expect.objectContaining({
    body: expect.objectContaining({ callbackURL: "/editor" }),
  }));
  expect(response.status).toBe(303);
  expect(response.headers.get("set-cookie")).toContain("state=");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

it("rejects cross-origin sign-out before calling the session store", async () => {
  const response = await signOut(signOutRequest("https://another.example"));
  expect(response.status).toBe(400);
  expect(mocks.getSession).not.toHaveBeenCalled();
});

it("revokes the verified session and forwards its clearing cookie", async () => {
  mocks.getSession.mockResolvedValue({ session: { token: "fixture-token" } });
  mocks.revokeSession.mockResolvedValue({
    response: { status: true },
    headers: new Headers({ "Set-Cookie": "session=; Max-Age=0" }),
  });
  const response = await signOut(signOutRequest());
  expect(mocks.revokeSession).toHaveBeenCalledWith(expect.objectContaining({ body: { token: "fixture-token" } }));
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(`${appOrigin}/editor`);
  expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
});

it("reports an unavailable session store without claiming sign-out succeeded", async () => {
  mocks.getSession.mockResolvedValue({ session: { token: "fixture-token" } });
  mocks.revokeSession.mockResolvedValue({ response: { status: false }, headers: new Headers() });
  const response = await signOut(signOutRequest());
  expect(response.status).toBe(503);
  expect(response.headers.get("location")).toBeNull();
  expect(await response.json()).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
});

it("treats a second sign-out as a successful cookie cleanup", async () => {
  mocks.getSession.mockResolvedValue(null);
  mocks.signOut.mockResolvedValue(new Response(null, { headers: { "Set-Cookie": "session=; Max-Age=0" } }));
  const response = await signOut(signOutRequest());
  expect(response.status).toBe(303);
  expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
});
