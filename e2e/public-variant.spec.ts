import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { DRAFT_STORAGE_KEY, showcases, square } from "./fixtures";
import { seedPublishedVersions, type PublishedVersionSeed, type SeededVersion } from "./published-versions";

const databaseConfigured = Boolean(process.env.DATABASE_URL);
const testDatabaseUrl = process.env.ROOKERY_DB_TEST_URL;
const path = ({ publicationId, versionId }: Pick<SeededVersion, "publicationId" | "versionId">) =>
  `/variants/${publicationId}/versions/${versionId}`;

/**
 * Fails the test on any uncaught page error or console error. A 404 page may
 * allow the browser's own report of the document's 404 status.
 */
function watchConsole(page: Page, { allowDocument404 = false } = {}) {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (allowDocument404 && message.text().includes("status of 404")) return;
    problems.push(`console: ${message.text()}`);
  });
  return () => expect(problems, "browser console should stay clean").toEqual([]);
}

async function expectNoHorizontalScroll(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test.describe("public version links without published data", () => {
  test("a malformed link answers a real 404 with a clear explanation", async ({ page }) => {
    const clean = watchConsole(page, { allowDocument404: true });
    const response = await page.goto("/variants/not-a-publication/versions/not-a-version");

    expect(response?.status()).toBe(404);
    await expect(page).toHaveTitle("Version not found · Rookery");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("This variant link doesn’t lead to a published version");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await page.getByRole("link", { name: "Create a variant" }).press("Enter");
    await expect(page).toHaveURL(/\/editor$/);
    clean();
  });

  test("a valid link explains unavailable storage and offers a retry", async ({ page }) => {
    test.skip(databaseConfigured, "Runs only when the server has no database configured.");
    const clean = watchConsole(page);
    const link = `/variants/${randomUUID()}/versions/${randomUUID()}`;
    await page.goto(link);

    await expect(page).toHaveTitle("Variant unavailable · Rookery");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("This variant can’t be loaded right now");
    await expect(page.getByRole("main").getByRole("alert")).toContainText("The link is still valid");
    await expect(page.getByRole("link", { name: "Try again" })).toHaveAttribute("href", link);
    await expectNoHorizontalScroll(page);
    clean();
  });
});

test.describe("published versions for a signed-out visitor", () => {
  test.skip(!testDatabaseUrl, "Set ROOKERY_DB_TEST_URL to the app's migrated disposable test database.");

  let seed: PublishedVersionSeed;
  test.beforeAll(async () => { seed = await seedPublishedVersions(testDatabaseUrl!); });
  test.afterAll(async () => { await seed?.close(); });

  test("a clean browser opens a remix, sees its exact details and follows the source link", async ({ page, request }) => {
    const clean = watchConsole(page);
    const response = await page.goto(path(seed.remix));
    expect(response?.status()).toBe(200);

    await expect(page).toHaveTitle("First Flight Remix · Version 1 · Rookery");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("First Flight Remix");
    await expect(page.getByText(`By ${seed.remix.creator}`)).toBeVisible();
    await expect(page.getByText(/^Version 1 · Published/)).toBeVisible();
    await expect(page.getByRole("region", { name: "Objective" })).toContainText("Capture the royal.");
    const preview = page.getByRole("group", { name: "First Flight Remix board preview" });
    await expect(square(preview, "a1")).toHaveAccessibleName("a1, White Tower");
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", new RegExp(`${path(seed.remix)}$`));
    await expectNoHorizontalScroll(page);

    // Only the public projection reaches the browser: no account or draft data.
    const html = await (await request.get(path(seed.remix))).text();
    for (const secret of seed.privateIds) expect(html).not.toContain(secret);

    const source = page.getByRole("link", { name: `the exact version by ${seed.original.creator}` });
    await expect(source).toHaveAttribute("href", path(seed.original));
    await source.click();
    await expect(page).toHaveURL(new RegExp(`${path(seed.original)}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("First Flight");
    await expect(page.getByText(`By ${seed.original.creator}`)).toBeVisible();
    await expect(page.getByText(/Remix of/)).toHaveCount(0);
    clean();
  });

  test("plays the published rules to a win without touching the browser draft or the version", async ({ page, request }) => {
    const clean = watchConsole(page);
    const before = await (await request.get(`/api${path(seed.remix)}`)).json();
    await page.goto(path(seed.remix));
    await page.evaluate((key) => window.localStorage.setItem(key, "browser draft sentinel"), DRAFT_STORAGE_KEY);

    await page.getByRole("button", { name: "Play this version" }).click();
    await expect(page.getByText("Guest playtest · Version 1")).toBeAttached();
    const board = page.getByRole("group", { name: "First Flight playtest board" });
    const firstFlight = showcases[0];
    for (const [from, to] of firstFlight.moves) {
      await square(board, from).click();
      await square(board, to).click();
      await expect(square(board, to)).toHaveAccessibleName(/last move/);
    }
    await expect(page.getByRole("heading", { name: "White wins" })).toBeVisible();

    await page.getByRole("button", { name: "Back to variant page" }).click();
    await expect(page.getByRole("button", { name: "Play this version" })).toBeFocused();
    await expect(square(page.getByRole("group", { name: "First Flight Remix board preview" }), "a1"))
      .toHaveAccessibleName("a1, White Tower");

    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("First Flight Remix");
    expect(await page.evaluate((key) => window.localStorage.getItem(key), DRAFT_STORAGE_KEY)).toBe("browser draft sentinel");
    expect(await (await request.get(`/api${path(seed.remix)}`)).json()).toEqual(before);
    clean();
  });

  test("the play and return controls work with the keyboard", async ({ page }) => {
    await page.goto(path(seed.original));
    await page.getByRole("button", { name: "Play this version" }).focus();
    await page.keyboard.press("Enter");

    const board = page.getByRole("group", { name: "First Flight playtest board" });
    await square(board, "a1").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(square(board, "a2")).toHaveAccessibleName(/White Tower/);

    await page.getByRole("button", { name: "Back to variant page" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Play this version" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("textbox", { name: "Link to this version" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Copy link" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: /Link copied|link is selected/ })).toBeVisible();
  });

  test("a newer version leaves the older exact-version page and playtest intact", async ({ page }) => {
    await page.goto(path(seed.revised));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("The Long Walk");
    await expect(page.getByText(/^Version 2 · Published/)).toBeVisible();

    await page.goto(path(seed.original));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("First Flight");
    await expect(page.getByText(/^Version 1 · Published/)).toBeVisible();
    await page.getByRole("button", { name: "Play this version" }).click();
    const board = page.getByRole("group", { name: "First Flight playtest board" });
    await expect(square(board, "c5")).toHaveAccessibleName(/Black Sovereign/);
  });

  test("accepts uppercase UUIDs and shares the canonical version link", async ({ page }) => {
    const response = await page.goto(path({
      publicationId: seed.original.publicationId.toUpperCase(),
      versionId: seed.original.versionId.toUpperCase(),
    }));
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(seed.original.title);
    const canonical = path(seed.original);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", new RegExp(`${canonical}$`));
    await expect(page.getByRole("textbox", { name: "Link to this version" })).toHaveValue(new RegExp(`${canonical}$`));
  });

  test("unknown and mismatched pairs answer the same 404", async ({ page }) => {
    for (const link of [
      path({ publicationId: seed.original.publicationId, versionId: seed.remix.versionId }),
      path({ publicationId: randomUUID(), versionId: seed.original.versionId }),
      path({ publicationId: randomUUID(), versionId: randomUUID() }),
    ]) {
      const response = await page.goto(link);
      expect(response?.status(), link).toBe(404);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("This variant link doesn’t lead to a published version");
    }
  });
});
