import { test, expect, type BrowserContext } from "@playwright/test";
import { createHostedVariantFake } from "../src/features/hosted-variants/fake-client";
import { exampleOwner } from "../src/features/hosted-variants/fixtures";
import { DRAFT_STORAGE_KEY, board, square } from "./fixtures";

async function useFixtureAccount(context: BrowserContext, client: ReturnType<ReturnType<typeof createHostedVariantFake>["as"]>) {
  await context.route("**/api/account/me", route => route.fulfill({ json: { status: "signed-in", displayName: "Alice" } }));
  await context.route(/\/api\/drafts(?:\/[^/?]+(?:\/publish)?)?(?:\?.*)?$/, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const [, , , id, action] = url.pathname.split("/");
    const method = request.method();
    if (action === "publish") return route.fulfill({ json: await client.publishDraft(id, request.postDataJSON()) });
    if (method === "PATCH") return route.fulfill({ json: await client.updateDraft(id, request.postDataJSON()) });
    if (method === "DELETE") return route.fulfill({ json: await client.deleteDraft(id, request.postDataJSON()) });
    if (method === "POST") return route.fulfill({ status: 201, json: await client.createDraft(request.postDataJSON()) });
    if (id) return route.fulfill({ json: await client.readDraft(id) });
    const after = url.searchParams.get("after");
    return route.fulfill({ json: await client.listDrafts(after ? { after } : undefined) });
  });
}

test("copies browser edits, saves and publishes from a second browser session", async ({ browser, context, page }, info) => {
  const fake = createHostedVariantFake();
  const client = fake.as(exampleOwner);
  await useFixtureAccount(context, client);
  await page.goto("/editor");
  await square(board(page), "a1").click();
  await square(board(page), "a2").click();
  const localBeforeCopy = () => page.evaluate(key => localStorage.getItem(key), DRAFT_STORAGE_KEY);
  await expect.poll(async () => {
    const raw = await localBeforeCopy();
    return raw ? JSON.parse(raw).variant.setup.find((piece: { id: string }) => piece.id === "white-tower")?.at : null;
  }).toEqual({ file: 0, rank: 1 });
  const browserCopy = await localBeforeCopy();

  await page.getByRole("button", { name: "Copy to my account" }).press("Enter");
  await expect(page).toHaveURL(/\/editor\/drafts\//);
  const draftUrl = page.url();
  await expect(page.getByRole("textbox", { name: "Account draft title" })).toHaveValue("First Flight");
  await expect(square(board(page), "a2")).toHaveAccessibleName(/White Tower/);
  await expect.poll(localBeforeCopy).toBe(browserCopy);

  const second = await browser.newContext({ ...info.project.use });
  try {
    await useFixtureAccount(second, client);
    const creator = await second.newPage();
    await creator.goto(draftUrl);
    await expect(square(board(creator), "a2")).toHaveAccessibleName(/White Tower/);
    await expect.poll(() => creator.evaluate(key => localStorage.getItem(key), DRAFT_STORAGE_KEY)).toBeNull();
    await creator.getByRole("textbox", { name: "Account draft title" }).fill("Alice’s First Flight");
    await expect(creator.getByRole("button", { name: "Publish saved revision" })).toBeDisabled();
    await creator.getByRole("button", { name: "Save account draft" }).press("Enter");
    await expect(creator.getByText("Saved to your account · revision 2")).toBeVisible();
    await creator.getByRole("button", { name: "Publish saved revision" }).press("Enter");
    await expect(creator.getByRole("button", { name: "Cancel replacement" })).toBeFocused();
    await creator.getByRole("button", { name: "Confirm public publication" }).press("Enter");
    const publicLink = creator.getByRole("link", { name: /\/variants\// });
    await expect(publicLink).toBeVisible();
    const [, , publicationId, , versionId] = new URL((await publicLink.getAttribute("href"))!).pathname.split("/");
    expect(await fake.as(null).readPublishedVersion({ publicationId, versionId })).toMatchObject({
      ok: true, data: { title: "Alice’s First Flight" },
    });
    await creator.getByRole("region", { name: "Account save and publication" }).screenshot({ path: info.outputPath("account-publish.png") });
    await creator.getByRole("link", { name: "Account drafts" }).click();
    await expect(creator.getByRole("link", { name: "Open Alice’s First Flight" })).toBeVisible();
    await expect.poll(() => creator.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await creator.screenshot({ path: info.outputPath("account-dashboard.png") });
  } finally {
    await second.close();
  }
});
