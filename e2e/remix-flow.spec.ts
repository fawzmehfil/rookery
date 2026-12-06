import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { board, square, watchConsole } from "./fixtures";
import { seedPublishedVersions, type PublishedVersionSeed, type SeededVersion } from "./published-versions";
import { openTestAccounts, type TestAccounts } from "./test-accounts";

const testDatabaseUrl = process.env.ROOKERY_DB_TEST_URL;
const secret = process.env.BETTER_AUTH_SECRET;
const authOrigin = process.env.BETTER_AUTH_URL;

const path = ({ publicationId, versionId }: Pick<SeededVersion, "publicationId" | "versionId">) =>
  `/variants/${publicationId}/versions/${versionId}`;
const remixRequests = /\/api\/variants\/[^/]+\/versions\/[^/]+\/remix$/;

const remixButton = (page: Page) => page.getByRole("button", { name: "Remix this version" });
const panel = (page: Page) => page.getByRole("region", { name: "Make your own remix" });
const confirmButton = (page: Page) => panel(page).getByRole("button", { name: "Create private remix" });

test.describe("remix from a public version with live accounts", () => {
  test.skip(
    !testDatabaseUrl || !secret || !authOrigin,
    "Set ROOKERY_DB_TEST_URL, BETTER_AUTH_URL and BETTER_AUTH_SECRET to run the live remix flow. See docs/sprint-3-remix-flow.md.",
  );

  let seed: PublishedVersionSeed;
  let accounts: TestAccounts;
  test.beforeAll(async () => {
    seed = await seedPublishedVersions(testDatabaseUrl!);
    accounts = await openTestAccounts({ databaseUrl: testDatabaseUrl!, secret: secret!, origin: authOrigin! });
  });
  test.afterAll(async () => {
    await accounts?.close();
    await seed?.close();
  });

  /** A separate browser, as another person would have. */
  async function otherBrowser(browser: Browser, info: TestInfo, work: (context: BrowserContext) => Promise<void>) {
    const context = await browser.newContext({ ...info.project.use });
    try {
      await work(context);
    } finally {
      await context.close();
    }
  }

  test("a guest is sent to sign in, returns to the same version, and creates a remix only on confirmation", async ({ page, context, request }) => {
    const { bob } = seed.accounts;
    const source = path(seed.original);
    const before = await accounts.remixDraftCount(bob);
    const clean = watchConsole(page);

    await page.goto(source);
    await remixButton(page).focus();
    await page.keyboard.press("Enter");
    const signIn = panel(page).getByRole("link", { name: "Sign in to remix" });
    await expect(signIn).toBeFocused();
    await expect(panel(page)).toContainText("private until you publish it");
    await expect(confirmButton(page)).toHaveCount(0);

    // The link starts the provider sign-in and carries this exact page as the return path.
    const href = (await signIn.getAttribute("href"))!;
    expect(new URL(href, authOrigin).searchParams.get("returnTo")).toBe(source);
    const started = await request.get(href, { maxRedirects: 0 });
    expect(started.status()).toBe(303);
    expect(started.headers().location).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize\?/);

    // Coming back signed in. Arriving on the page creates nothing.
    await accounts.signIn(context, bob);
    await page.goto(source);
    await expect(page.getByText(`Signed in as ${bob.displayName}`)).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(seed.original.title);
    await expect(panel(page)).toHaveCount(0);
    expect(await accounts.remixDraftCount(bob)).toBe(before);

    // Keyboard only: open, land on Cancel, move to the confirmation, confirm.
    await remixButton(page).focus();
    await page.keyboard.press("Enter");
    await expect(panel(page).getByRole("button", { name: "Cancel" })).toBeFocused();
    expect(await accounts.remixDraftCount(bob)).toBe(before);
    await page.keyboard.press("Tab");
    await expect(confirmButton(page)).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(page).toHaveURL(/\/editor\/drafts\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("textbox", { name: "Account draft title" })).toHaveValue(seed.original.title);
    expect(await accounts.remixDraftCount(bob)).toBe(before + 1);
    clean();
  });

  test("Bob remixes Alice's exact version, edits and publishes it, and the original stays unchanged", async ({ page, context, browser, request }, info) => {
    const { alice, bob } = seed.accounts;
    const source = path(seed.original);
    const originalBefore = await (await request.get(`/api${source}`)).json();
    const revisedBefore = await (await request.get(`/api${path(seed.revised)}`)).json();
    const clean = watchConsole(page);

    await accounts.signIn(context, bob);
    await page.goto(source);
    await remixButton(page).click();
    await expect(panel(page)).toContainText(`credits version 1 by ${alice.displayName}`);
    await confirmButton(page).click();

    // Handoff: the returned draft opens by ID in the account editor with Alice's rules.
    await expect(page).toHaveURL(/\/editor\/drafts\/[0-9a-f-]{36}$/);
    const draftUrl = page.url();
    const title = page.getByRole("textbox", { name: "Account draft title" });
    await expect(title).toHaveValue("First Flight");
    await expect(square(board(page), "a1")).toHaveAccessibleName(/White Tower/);
    const attribution = page.getByRole("link", { name: `First Flight, version 1 by ${alice.displayName}` });
    await expect(attribution).toHaveAttribute("href", source);
    await expect(page.getByText("Saved to your account · revision 1")).toBeVisible();

    // Independent rules: Bob changes the position and the title, then publishes.
    await square(board(page), "a1").click();
    await square(board(page), "a2").click();
    await expect(square(board(page), "a2")).toHaveAccessibleName(/White Tower/);
    await title.fill("Bob’s Flight");
    await page.getByRole("button", { name: "Save account draft" }).click();
    await expect(page.getByText("Saved to your account · revision 2")).toBeVisible();
    await page.getByRole("button", { name: "Publish saved revision" }).click();
    await page.getByRole("button", { name: "Confirm public publication" }).click();
    const publicLink = page.getByRole("link", { name: /\/variants\// });
    await expect(publicLink).toBeVisible();
    const bobsPath = new URL((await publicLink.getAttribute("href"))!).pathname;
    clean();

    // A signed-out visitor sees Bob's version credit Alice's exact version 1.
    await otherBrowser(browser, info, async (guestContext) => {
      const guest = await guestContext.newPage();
      await guest.goto(bobsPath);
      await expect(guest.getByRole("heading", { level: 1 })).toHaveText("Bob’s Flight");
      await expect(guest.getByText(`By ${bob.displayName}`)).toBeVisible();
      const preview = guest.getByRole("group", { name: "Bob’s Flight board preview" });
      await expect(square(preview, "a2")).toHaveAccessibleName("a2, White Tower");
      await expect(square(preview, "a1")).toHaveAccessibleName("a1");

      const parent = guest.getByRole("link", { name: `the exact version by ${alice.displayName}` });
      await expect(parent).toHaveAttribute("href", source);
      await parent.click();
      await expect(guest).toHaveURL(new RegExp(`${source}$`));
      await expect(guest.getByRole("heading", { level: 1 })).toHaveText("First Flight");
      await expect(guest.getByText(/^Version 1 · Published/)).toBeVisible();
      await expect(square(guest.getByRole("group", { name: "First Flight board preview" }), "a1"))
        .toHaveAccessibleName("a1, White Tower");
    });

    // Alice's versions are byte-for-byte what they were, including the later version 2.
    expect(await (await request.get(`/api${source}`)).json()).toEqual(originalBefore);
    expect(await (await request.get(`/api${path(seed.revised)}`)).json()).toEqual(revisedBefore);

    // Alice, signed in on her own browser, cannot see or open Bob's draft.
    await otherBrowser(browser, info, async (aliceContext) => {
      await accounts.signIn(aliceContext, alice);
      const hers = await aliceContext.newPage();
      await hers.goto("/drafts");
      await expect(hers.getByRole("region", { name: "Saved drafts" })).toBeVisible();
      await expect(hers.getByRole("link", { name: "Open Bob’s Flight" })).toHaveCount(0);
      await hers.goto(draftUrl);
      await expect(hers.getByRole("button", { name: "Retry opening draft" })).toBeVisible();
      await expect(hers.getByRole("group", { name: "Variant editor board" })).toHaveCount(0);
    });
  });

  test("activating the confirmation repeatedly while pending sends one request", async ({ page, context }) => {
    const { bob } = seed.accounts;
    const before = await accounts.remixDraftCount(bob);
    let requests = 0;
    await page.route(remixRequests, async (route) => {
      requests += 1;
      await new Promise((resolve) => setTimeout(resolve, 800));
      await route.continue();
    });

    await accounts.signIn(context, bob);
    await page.goto(path(seed.original));
    await remixButton(page).click();
    await confirmButton(page).dblclick();
    await expect(panel(page).getByRole("status")).toHaveText("Creating your private remix…");
    await confirmButton(page).click({ force: true });
    await confirmButton(page).press("Enter");

    await expect(page).toHaveURL(/\/editor\/drafts\/[0-9a-f-]{36}$/);
    expect(requests).toBe(1);
    expect(await accounts.remixDraftCount(bob)).toBe(before + 1);
  });

  test("an unconfirmed request keeps the source page, points to Account drafts, and retries only on a new confirmation", async ({ page, context }) => {
    const { bob } = seed.accounts;
    const before = await accounts.remixDraftCount(bob);
    let requests = 0;
    await page.route(remixRequests, async (route) => {
      requests += 1;
      if (requests === 1) await route.abort("connectionfailed");
      else await route.continue();
    });

    await accounts.signIn(context, bob);
    await page.goto(path(seed.original));
    await remixButton(page).click();
    await confirmButton(page).click();

    await expect(panel(page).getByRole("alert")).toContainText("couldn’t confirm whether the remix was created");
    const dashboard = panel(page).getByRole("link", { name: "Check Account drafts (opens a new tab)" });
    await expect(dashboard).toBeFocused();
    await expect(dashboard).toHaveAttribute("href", "/drafts");
    await expect(page).toHaveURL(new RegExp(`${path(seed.original)}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(seed.original.title);
    await expect(page.getByRole("button", { name: "Play this version" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await accounts.remixDraftCount(bob)).toBe(before);

    await panel(page).getByRole("button", { name: "Try again" }).press("Enter");
    await expect(panel(page).getByRole("button", { name: "Cancel" })).toBeFocused();
    expect(requests).toBe(1);
    await confirmButton(page).click();

    await expect(page).toHaveURL(/\/editor\/drafts\/[0-9a-f-]{36}$/);
    expect(requests).toBe(2);
    expect(await accounts.remixDraftCount(bob)).toBe(before + 1);
  });

  test("a session that ended before confirming creates nothing and offers sign-in back to this page", async ({ page, context }) => {
    const { bob } = seed.accounts;
    const source = path(seed.original);
    const before = await accounts.remixDraftCount(bob);

    const endSession = await accounts.signIn(context, bob);
    await page.goto(source);
    await remixButton(page).click();
    await expect(confirmButton(page)).toBeVisible();
    await endSession();
    await confirmButton(page).click();

    await expect(panel(page).getByRole("alert")).toContainText("You’re signed out, so no remix was created");
    const signIn = panel(page).getByRole("link", { name: "Sign in to remix" });
    await expect(signIn).toBeFocused();
    expect(new URL((await signIn.getAttribute("href"))!, authOrigin).searchParams.get("returnTo")).toBe(source);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(seed.original.title);
    expect(await accounts.remixDraftCount(bob)).toBe(before);
  });

  test("a version that no longer exists explains itself and offers no retry", async ({ page, context }) => {
    const { bob } = seed.accounts;
    const before = await accounts.remixDraftCount(bob);
    // Send the request for this page to a pair that matches no version.
    await page.route(remixRequests, (route) => route.continue({
      url: new URL(`/api${path({ publicationId: seed.original.publicationId, versionId: seed.remix.versionId })}/remix`, authOrigin).href,
    }));

    await accounts.signIn(context, bob);
    await page.goto(path(seed.original));
    await remixButton(page).click();
    await confirmButton(page).click();

    await expect(panel(page).getByRole("alert")).toContainText("no longer available. No draft was created");
    await expect(panel(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
    await panel(page).getByRole("button", { name: "Close" }).press("Enter");
    await expect(remixButton(page)).toBeFocused();
    expect(await accounts.remixDraftCount(bob)).toBe(before);
  });
});
