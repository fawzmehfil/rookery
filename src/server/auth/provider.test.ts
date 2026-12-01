// @vitest-environment node

import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("BETTER_AUTH_URL", "https://rookery.example");
  vi.stubEnv("BETTER_AUTH_SECRET", "only-a-test-secret-keep-out-of-real-usage");
  vi.stubEnv("GITHUB_CLIENT_ID", "fixture");
  vi.stubEnv("GITHUB_CLIENT_SECRET", "fixture");
  vi.stubEnv("DATABASE_URL", "postgres://rookery:fixture@127.0.0.1:54329/rookery_test");
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "0");
});

afterEach(() => vi.unstubAllEnvs());

const verifiedUser = {
  id: "fixture", email: "creator@example.test", name: "Creator", emailVerified: true,
  createdAt: new Date(0), updatedAt: new Date(0),
};

it("keeps registrations closed when no invite addresses are configured", async () => {
  vi.stubEnv("ROOKERY_SIGNUP_ALLOWLIST", "");
  const { getAuth } = await import("./provider");
  const beforeCreate = getAuth()?.options.databaseHooks?.user?.create?.before;
  expect(beforeCreate).toBeTypeOf("function");
  expect(await beforeCreate?.(verifiedUser)).toBe(false);
});

it("accepts listed verified emails and rejects other new accounts", async () => {
  vi.stubEnv("ROOKERY_SIGNUP_ALLOWLIST", "  CREATOR@example.test ");
  const { getAuth } = await import("./provider");
  const beforeCreate = getAuth()?.options.databaseHooks?.user?.create?.before;
  expect(beforeCreate).toBeTypeOf("function");
  expect(await beforeCreate?.(verifiedUser)).toBeUndefined();
  expect(await beforeCreate?.({ ...verifiedUser, emailVerified: false })).toBe(false);
  expect(await beforeCreate?.({ ...verifiedUser, email: "other@example.test" })).toBe(false);
});

it("treats an invalid base URL as unavailable", async () => {
  vi.stubEnv("BETTER_AUTH_URL", "https://rookery.example/not-an-origin");
  const { configuredAuthOrigin, getAuth } = await import("./provider");
  expect(configuredAuthOrigin()).toBeNull();
  expect(getAuth()).toBeNull();
});
