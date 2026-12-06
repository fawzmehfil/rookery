import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { firstFlightVariant } from "@rookery/rules/fixtures";
import * as download from "@/features/draft-persistence/download";
import { AccountEditor } from "./account-editor";
import { CopyBrowserDraft } from "./copy-browser-draft";
import { DraftDashboard } from "./draft-dashboard";
import { publicVersionPath } from "./contracts";
import { createHostedVariantFake } from "./fake-client";
import { exampleOwnedDraft, exampleOwner, exampleGuestCreator, exampleVersions, referenceOf } from "./fixtures";
import { accountDraftPath } from "./paths";
import { createHostedVariantClient } from "./http-client";

afterEach(cleanup);
const id = exampleOwnedDraft.id;
const ownerClient = () => createHostedVariantFake().as(exampleOwner);
const saveButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save account draft" });
const publishButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Publish saved revision" });

it("lists, creates, opens, renames and confirms deletion without removing a published version", async () => {
  const client = ownerClient();
  const published = await client.publishDraft(id, { expectedRevision: 1 });
  if (!published.ok) throw new Error(published.error.message);
  const user = userEvent.setup();
  render(<DraftDashboard client={client} />);
  expect(screen.getByRole("status").textContent).toMatch(/Loading/);
  expect((await screen.findByRole("link", { name: "Open The Long Walk" })).getAttribute("href")).toBe(accountDraftPath(id));
  await user.click(screen.getByRole("button", { name: "Rename The Long Walk" }));
  await user.clear(screen.getByLabelText("Draft title"));
  await user.type(screen.getByLabelText("Draft title"), "Walking variant");
  await user.click(screen.getByRole("button", { name: "Save title" }));
  await screen.findByRole("link", { name: "Open Walking variant" });
  await user.click(screen.getByRole("button", { name: "Delete Walking variant" }));
  expect(screen.getByRole("alert").textContent).toContain("will remain reachable");
  await user.click(screen.getByRole("button", { name: "Cancel replacement" }));
  expect(screen.getByRole("link", { name: "Open Walking variant" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Delete Walking variant" }));
  await user.click(screen.getByRole("button", { name: "Confirm delete draft" }));
  await screen.findByText(/You have no account drafts/);
  expect(await client.readPublishedVersion(referenceOf(published.data))).toEqual(published);
  await user.click(screen.getByRole("button", { name: "Create draft" }));
  expect((await screen.findByRole("link", { name: "Open new draft" })).getAttribute("href")).toMatch(/^\/editor\/drafts\//);
});

it("loads another page using the returned cursor", async () => {
  const client = ownerClient();
  const next = { ...exampleOwnedDraft, id: exampleOwner.userId, title: "Second page" };
  const listDrafts = vi.fn< typeof client.listDrafts>()
    .mockResolvedValueOnce({ ok: true, data: { drafts: [exampleOwnedDraft], nextCursor: id } })
    .mockResolvedValueOnce({ ok: true, data: { drafts: [next], nextCursor: null } });
  render(<DraftDashboard client={{ ...client, listDrafts }} />);
  await userEvent.click(await screen.findByRole("button", { name: "Load more drafts" }));
  await screen.findByRole("link", { name: "Open Second page" });
  expect(listDrafts).toHaveBeenLastCalledWith({ after: id });
  expect(screen.getByRole("link", { name: "Open The Long Walk" })).toBeTruthy();
});

it("offers a sign-in return link on an expired deep link", async () => {
  render(<AccountEditor id={id} client={createHostedVariantFake().as(null)} />);
  const link = await screen.findByRole("link", { name: "Sign in" });
  expect(link.getAttribute("href")).toContain(encodeURIComponent(accountDraftPath(id)));
  expect(screen.queryByRole("button", { name: "Open playtest" })).toBeNull();
});

it("keeps newer edits through a late save acknowledgement and publishes the exact next revision", async () => {
  const client = ownerClient();
  const user = userEvent.setup();
  let finish!: () => Promise<void>;
  const updateDraft = vi.fn<typeof client.updateDraft>().mockImplementationOnce((draftId, input) => new Promise(resolve => {
    finish = async () => resolve(await client.updateDraft(draftId, input));
  })).mockImplementation(client.updateDraft);
  const publishDraft = vi.fn(client.publishDraft);
  render(<AccountEditor id={id} client={{ ...client, updateDraft, publishDraft }} />);
  const title = await screen.findByRole<HTMLInputElement>("textbox", { name: "Account draft title" });
  await user.clear(title);
  await user.type(title, "Save this");
  expect(publishButton().disabled).toBe(true);
  await user.click(saveButton());
  await user.type(title, " and the next edit");
  expect(saveButton().disabled).toBe(true);
  await act(async () => finish());
  expect(title.value).toBe("Save this and the next edit");
  expect(publishButton().disabled).toBe(true);
  await user.click(saveButton());
  await screen.findByText("Saved to your account · revision 3");
  expect(updateDraft.mock.calls.map(([, input]) => [input.expectedRevision, input.title])).toEqual([
    [1, "Save this"], [2, "Save this and the next edit"],
  ]);
  await user.click(publishButton());
  expect(publishDraft).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Confirm public publication" }));
  await screen.findByText("Published revision 3");
  const result = await publishDraft.mock.results[0].value;
  if (!result.ok) throw new Error(result.error.message);
  expect(publishDraft).toHaveBeenCalledWith(id, { expectedRevision: 3 });
  const link = screen.getByRole("link", { name: /\/variants\// });
  expect(new URL(link.getAttribute("href")!).pathname).toBe(publicVersionPath(referenceOf(result.data)));
});

it("blocks invalid changes and keeps the saved copy available after a stale write", async () => {
  const client = ownerClient();
  const user = userEvent.setup();
  const updateDraft = vi.fn(client.updateDraft);
  render(<AccountEditor id={id} client={{ ...client, updateDraft }} />);
  const title = await screen.findByRole<HTMLInputElement>("textbox", { name: "Account draft title" });
  await user.clear(title);
  expect(saveButton().disabled).toBe(true);
  expect(publishButton().disabled).toBe(true);
  expect(updateDraft).not.toHaveBeenCalled();
  await user.type(title, "My unsaved work");
  await client.updateDraft(id, { title: "Another session's title", expectedRevision: 1 });
  await user.click(saveButton());
  await screen.findByText(/Save conflict/);
  expect(title.value).toBe("My unsaved work");
  expect(saveButton().disabled).toBe(true);
  expect(publishButton().disabled).toBe(true);
  expect(screen.getByRole("button", { name: "Download edits for recovery" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Save edits as a new draft" }));
  await screen.findByRole("link", { name: "Open recovery copy" });
  expect(await client.readDraft(id)).toMatchObject({ ok: true, data: { title: "Another session's title", revision: 2 } });
});

it("retains active edits and shows no new link on a failed publication", async () => {
  const client = ownerClient();
  const publishDraft = vi.fn<typeof client.publishDraft>().mockResolvedValue({ ok: false, error: { code: "UNAVAILABLE", message: "Publishing is offline." } });
  const user = userEvent.setup();
  render(<AccountEditor id={id} client={{ ...client, publishDraft }} />);
  const title = await screen.findByRole<HTMLInputElement>("textbox", { name: "Account draft title" });
  await user.click(publishButton());
  await user.click(screen.getByRole("button", { name: "Confirm public publication" }));
  await screen.findByText("Publishing is offline.");
  expect(title.value).toBe("The Long Walk");
  expect(screen.queryByRole("button", { name: "Copy public link" })).toBeNull();
});

it("keeps an invalid board edit in the editor while the valid revision remains saved", async () => {
  const client = ownerClient();
  const updateDraft = vi.fn(client.updateDraft);
  const user = userEvent.setup();
  render(<AccountEditor id={id} client={{ ...client, updateDraft }} />);
  const board = within(await screen.findByRole("group", { name: "Variant editor board" }));
  await user.click(screen.getByRole("radio", { name: "Remove" }));
  await user.click(board.getByRole("button", { name: /a1, White Runner/ }));
  expect(board.getByRole("button", { name: "a1" })).toBeTruthy();
  expect(saveButton().disabled).toBe(true);
  expect(publishButton().disabled).toBe(true);
  expect(updateDraft).not.toHaveBeenCalled();
  expect(await client.readDraft(id)).toMatchObject({ ok: true, data: exampleOwnedDraft });
});

it("reopens a recovery download with its title and unsaved rules, and can undo it", async () => {
  const client = ownerClient();
  const user = userEvent.setup();
  const updateDraft = vi.fn(client.updateDraft);
  const downloadText = vi.spyOn(download, "downloadText").mockImplementation(() => {});
  const editor = () => <AccountEditor id={id} client={{ ...client, updateDraft }} />;
  const board = () => within(screen.getByRole("group", { name: "Variant editor board" }));
  const currentTitle = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Account draft title" }).value;
  try {
    const first = render(editor());
    const title = await screen.findByRole("textbox", { name: "Account draft title" });
    await user.clear(title);
    await user.type(title, "Recovered working draft");
    await user.click(screen.getByRole("radio", { name: "Remove" }));
    await user.click(board().getByRole("button", { name: /a1, White Runner/ }));
    await user.click(screen.getByRole("button", { name: "Download edits for recovery" }));
    const [name, text] = downloadText.mock.calls[0];
    first.unmount();

    render(editor());
    await screen.findByRole("textbox", { name: "Account draft title" });
    await user.upload(screen.getByLabelText("Import JSON"), new File([text], name, { type: "application/json" }));
    await user.click(await screen.findByRole("button", { name: "Confirm import The Long Walk" }));
    expect(currentTitle()).toBe("Recovered working draft");
    expect(board().getByRole("button", { name: "a1" })).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    expect(publishButton().disabled).toBe(true);
    expect(updateDraft).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Undo import" }));
    expect(currentTitle()).toBe(exampleOwnedDraft.title);
    expect(board().getByRole("button", { name: /a1, White Runner/ })).toBeTruthy();
  } finally {
    downloadText.mockRestore();
  }
});

it("opens a remixed draft by ID and shows the exact source reference", async () => {
  const client = createHostedVariantFake().as(exampleGuestCreator);
  const source = referenceOf(exampleVersions[0]);
  const remix = await client.remixVersion(source);
  if (!remix.ok) throw new Error(remix.error.message);
  render(<AccountEditor id={remix.data.id} client={client} />);
  const link = await screen.findByRole("link", { name: "First Flight, version 1 by Alice" });
  expect(link.getAttribute("href")).toBe(publicVersionPath(source));
  expect(link.closest("p")?.textContent).toBe("Remixed from First Flight, version 1 by Alice.");
  expect(screen.getByRole("group", { name: "Variant editor board" })).toBeTruthy();
});

it("keeps the exact source link on a remixed draft when the public version cannot be read", async () => {
  const client = createHostedVariantFake().as(exampleGuestCreator);
  const source = referenceOf(exampleVersions[0]);
  const remix = await client.remixVersion(source);
  if (!remix.ok) throw new Error(remix.error.message);
  const readPublishedVersion = vi.fn<typeof client.readPublishedVersion>()
    .mockResolvedValue({ ok: false, error: { code: "UNAVAILABLE", message: "Unavailable." } });
  render(<AccountEditor id={remix.data.id} client={{ ...client, readPublishedVersion }} />);
  expect((await screen.findByRole("link", { name: "the original public version" })).getAttribute("href")).toBe(publicVersionPath(source));
  expect(readPublishedVersion).toHaveBeenCalledWith(source);
  expect(screen.getByRole("textbox", { name: "Account draft title" })).toBeTruthy();
});

it("copies the exact valid browser draft and offers the new ID without changing the local object", async () => {
  const client = ownerClient();
  const draft = structuredClone(firstFlightVariant);
  const onOpen = vi.fn();
  render(<CopyBrowserDraft draft={draft} locallySafe signedIn client={client} onOpen={onOpen} />);
  await userEvent.click(screen.getByRole("button", { name: "Copy to my account" }));
  const link = await screen.findByRole("link", { name: "Open account copy in a new tab" });
  expect(onOpen).toHaveBeenCalledWith(link.getAttribute("href"));
  const copied = await client.readDraft(link.getAttribute("href")!.split("/").at(-1)!);
  expect(copied).toMatchObject({ ok: true, data: { variant: draft } });
  expect(draft).toEqual(firstFlightVariant);
});

it("preserves the local workspace and avoids navigation when copying fails", async () => {
  const client = createHostedVariantFake().as(null);
  const onOpen = vi.fn();
  render(<CopyBrowserDraft draft={firstFlightVariant} locallySafe signedIn client={client} onOpen={onOpen} />);
  await userEvent.click(screen.getByRole("button", { name: "Copy to my account" }));
  expect(within(await screen.findByRole("alert")).getByRole("link", { name: "Sign in in a new tab" })).toBeTruthy();
  expect(onOpen).not.toHaveBeenCalled();
});

it("sends revision-aware requests and rejects malformed acknowledgements", async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ ok: true, data: exampleOwnedDraft }))
    .mockResolvedValueOnce(Response.json({ ok: false, error: { code: "REVISION_CONFLICT", message: "Stale" } }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ok: true, data: { wrong: true } }));
  const client = createHostedVariantClient(fetcher);
  expect(await client.updateDraft(id, { title: "New title", expectedRevision: 1 })).toMatchObject({ ok: true });
  expect(fetcher).toHaveBeenNthCalledWith(1, `/api/drafts/${id}`, expect.objectContaining({
    method: "PATCH", body: JSON.stringify({ title: "New title", expectedRevision: 1 }), credentials: "same-origin",
  }));
  expect(await client.publishDraft(id, { expectedRevision: 1 })).toMatchObject({ ok: false, error: { code: "REVISION_CONFLICT" } });
  expect(fetcher).toHaveBeenNthCalledWith(2, `/api/drafts/${id}/publish`, expect.objectContaining({ method: "POST", body: '{"expectedRevision":1}' }));
  expect(await client.readDraft(id)).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
});
